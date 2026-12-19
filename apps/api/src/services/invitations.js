// Team invitations: business teams (buyer/approver) and seller store team members.
//
// Nobody is added to a team without saying yes. An owner invites an email address; the answer is the same whether or
// not that address has an IBazzzar account (so the form can't be used to discover who is registered). The email holds a
// secret join link (/join/<token>, 7 days, one use; only its sha256 is stored). Opening it:
//   • someone new creates their account right there (the link proves they own the address, so it counts as confirmed)
//     and joins in one step;
//   • someone with an account signs in, then joins;
//   • an account with a different email can't use it, so a forwarded link doesn't let a stranger in.
// The invitation also waits in the person's account (My account → invitations), from an account whose email matches
// and has been confirmed.
import { DomainError, money, orgRoles, storePermissions } from '../../../../packages/shared/src/index.js';
import { audit, notify } from '../lib/audit.js';
import { queueEmail } from '../lib/email.js';
import { randomToken, sha256 } from '../lib/security.js';
import { builtInRole } from './store-roles.js';
import { assertMayManage, limitsOf } from './org-limits.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The store role an invitation gives. Store invitations name a role of that store by id; older ones say STAFF, which
 * meant what a Manager can do. A role deleted since falls back to nothing (the owner can't delete a role while an
 * invitation is waiting for it, so this is only a safety net).
 */
async function invitedStoreRole(tx, inv) {
  if (UUID.test(inv.role)) {
    const role = await tx.storeRole.findUnique({ where: { id: inv.role } });
    return role?.storeId === inv.storeId ? role : null;
  }
  return builtInRole(tx, inv.storeId, 'MANAGER');
}

/** Readable role names for invitations (store invitations hold a role id). */
async function roleNames(db, rows) {
  const ids = [...new Set(rows.filter((r) => r.storeId && UUID.test(r.role)).map((r) => r.role))];
  const roles = ids.length ? await db.storeRole.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(roles.map((r) => [r.id, r.name]));
  return (r) => (r.storeId ? (UUID.test(r.role) ? names.get(r.role) ?? 'Team member' : 'Manager') : r.role.charAt(0) + r.role.slice(1).toLowerCase());
}

export const INVITE_DAYS = 7;
/** A link can be sent again after a minute, up to this many times in all. */
export const RESEND_AFTER_MS = 60_000;
export const MAX_SENDS = 10;
/** Pending invitations one team may have at a time (keeps the form from being used to send mail in bulk). */
export const MAX_PENDING = 25;

const kindOf = (inv) => (inv.organizationId ? 'business' : 'store');

/** Locks the team so two invitations for the same address can't race, and returns its display name. */
async function lockTeam(tx, { organizationId, storeId }) {
  if (organizationId) {
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
    const org = await tx.organization.findUnique({ where: { id: organizationId }, select: { legalName: true, tradeName: true } });
    return org.tradeName || org.legalName;
  }
  await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${storeId}::uuid FOR UPDATE`;
  return (await tx.sellerStore.findUnique({ where: { id: storeId }, select: { name: true } })).name;
}

/**
 * Invites `email` to a team. Returns the pending invitation (an existing one for the same address is reused).
 * `role` is BUYER/APPROVER for a business, or the id of one of the store's roles for a store (`roleName` for the email).
 */
export async function invite(tx, { organizationId = null, storeId = null, email, role, roleName = null, limits = {}, inviter, inviterRole = 'OWNER' }) {
  const teamName = await lockTeam(tx, { organizationId, storeId });
  const address = email.trim().toLowerCase();
  if (address === inviter.email.toLowerCase()) throw new DomainError('You are already on this team', 409, { email: 'That’s your own email' });

  const existingUser = await tx.user.findUnique({ where: { email: address }, select: { id: true } });
  if (existingUser) {
    const member = organizationId
      ? await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId: existingUser.id } } })
      : await tx.sellerMember.findUnique({ where: { storeId_userId: { storeId, userId: existingUser.id } } });
    // Only reveals membership of the inviter's own team, which they can already see.
    if (member) throw new DomainError('This person is already on your team', 409, { email: 'Already on your team' });
  }

  const team = organizationId ? { organizationId } : { storeId };
  const now = new Date();
  const pending = await tx.teamInvitation.findFirst({ where: { ...team, email: address, status: 'PENDING', expiresAt: { gt: now } } });
  if (pending) {
    // Inviting the same address again sends a fresh link (and the role chosen now), unless one just went out.
    if (organizationId) assertMayManage(inviterRole, pending.role);
    const updated = pending.role !== role || Object.keys(limits).length ? await tx.teamInvitation.update({ where: { id: pending.id }, data: { role, ...limits } }) : pending;
    if (pending.sentAt && now - pending.sentAt < RESEND_AFTER_MS) return updated;
    // The same cap as "Send again", so inviting the address over and over can't be used to flood its inbox.
    if (pending.sends >= MAX_SENDS) throw new DomainError('This invitation has been sent many times. Withdraw it and check the email address.', 429);
    return sendLink(tx, updated, { teamName, roleName, inviter, existingUserId: existingUser?.id, resend: true });
  }
  if (await tx.teamInvitation.count({ where: { ...team, status: 'PENDING', expiresAt: { gt: now } } }) >= MAX_PENDING) {
    throw new DomainError(`You have ${MAX_PENDING} invitations waiting. Withdraw some before sending more.`, 429);
  }

  const invitation = await tx.teamInvitation.create({
    data: { ...team, ...limits, email: address, role, invitedBy: inviter.id, expiresAt: new Date(now.getTime() + INVITE_DAYS * 86_400_000), sends: 0 },
  });
  const sent = await sendLink(tx, invitation, { teamName, roleName, inviter, existingUserId: existingUser?.id });
  await audit(tx, { actorId: inviter.id, action: `${kindOf(invitation)}.invitation-sent`, entityType: organizationId ? 'organization' : 'store', entityId: organizationId ?? storeId, metadata: { invitationId: invitation.id, role }, organizationId, storeId });
  return sent;
}

/**
 * Emails a new join link for an invitation (any earlier link stops working) and gives it a full INVITE_DAYS again.
 * Returns the updated invitation.
 */
async function sendLink(tx, inv, { teamName, roleName, inviter, existingUserId, resend = false }) {
  const token = randomToken();
  const now = new Date();
  const updated = await tx.teamInvitation.update({
    where: { id: inv.id },
    data: { tokenHash: sha256(token), sentAt: now, sends: { increment: 1 }, expiresAt: new Date(now.getTime() + INVITE_DAYS * 86_400_000) },
  });
  const what = inv.organizationId ? `the ${teamName} business account as ${orgRoles[inv.role]?.name ?? inv.role.toLowerCase()}` : `${teamName} as ${roleName ?? 'a team member'}`;
  if (existingUserId) await notify(tx, existingUserId, { title: 'Team invitation', body: `${inviter.name} invited you to join ${what}.`, link: '/account#invitations' });
  await queueEmail(tx, {
    to: inv.email, kind: 'team.invitation',
    subject: `${inviter.name} invited you to join ${teamName} on IBazzzar${resend ? ' (new link)' : ''}`,
    heading: `Join ${teamName} on IBazzzar`,
    body: `${inviter.name} invited you to join ${what}. Open the link below to join. If you’re new to IBazzzar, you’ll create your account there in a minute; if you already have one, just sign in. The link works for ${INVITE_DAYS} days, only for ${inv.email}${resend ? ', and replaces any earlier link' : ''}. If you weren’t expecting this, you can ignore it.`,
    cta: { label: `Join ${teamName}`, link: `/join/${token}` },
  });
  return updated;
}

/** The team's owner sends the link again (a new link; the old one stops working). */
export async function resend(tx, { id, organizationId = null, storeId = null, actor, actorRole = 'OWNER' }) {
  await tx.$queryRaw`SELECT id FROM team_invitations WHERE id = ${id}::uuid FOR UPDATE`;
  const inv = await tx.teamInvitation.findUnique({ where: { id } });
  const mine = inv && (organizationId ? inv.organizationId === organizationId : inv.storeId === storeId);
  if (!mine) throw new DomainError('Invitation not found', 404);
  if (inv.status !== 'PENDING') throw new DomainError('This invitation has already been answered or withdrawn', 409);
  if (organizationId) assertMayManage(actorRole, inv.role);
  if (inv.sentAt && Date.now() - inv.sentAt.getTime() < RESEND_AFTER_MS) throw new DomainError('The invitation was sent a moment ago. Please wait a minute before sending it again.', 429);
  if (inv.sends >= MAX_SENDS) throw new DomainError('This invitation has been sent many times. Withdraw it and check the email address.', 429);
  const teamName = await lockTeam(tx, { organizationId: inv.organizationId, storeId: inv.storeId });
  const roleName = inv.storeId ? (await roleNames(tx, [inv]))(inv) : null;
  const existingUser = await tx.user.findUnique({ where: { email: inv.email }, select: { id: true } });
  const sent = await sendLink(tx, inv, { teamName, roleName, inviter: actor, existingUserId: existingUser?.id, resend: true });
  await audit(tx, { actorId: actor.id, action: `${kindOf(inv)}.invitation-resent`, entityType: inv.organizationId ? 'organization' : 'store', entityId: inv.organizationId ?? inv.storeId, metadata: { invitationId: id }, organizationId: inv.organizationId, storeId: inv.storeId });
  return { ...sent, roleName };
}

/** Pending invitations of one team, for its owner (with `roleName`). */
export async function pendingForTeam(db, { organizationId = null, storeId = null }) {
  const rows = await db.teamInvitation.findMany({
    where: { ...(organizationId ? { organizationId } : { storeId }), status: 'PENDING', expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  const name = await roleNames(db, rows);
  return rows.map((r) => ({ ...r, roleName: name(r) }));
}

/** Pending invitations addressed to this user, with the team's name and who sent them. */
export async function pendingForUser(db, user) {
  const rows = await db.teamInvitation.findMany({
    where: { email: user.email.toLowerCase(), status: 'PENDING', expiresAt: { gt: new Date() } },
    include: { organization: { select: { legalName: true, tradeName: true, status: true } }, store: { select: { name: true, status: true } } },
    orderBy: { createdAt: 'desc' },
  });
  const inviters = await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.invitedBy))] } }, select: { id: true, name: true } });
  const names = new Map(inviters.map((u) => [u.id, u.name]));
  const roleName = await roleNames(db, rows);
  return rows.map((r) => ({
    id: r.id, kind: kindOf(r), role: r.storeId ? roleName(r) : r.role, expiresAt: r.expiresAt, createdAt: r.createdAt,
    team: r.organization ? r.organization.tradeName || r.organization.legalName : r.store?.name,
    invitedBy: names.get(r.invitedBy) ?? 'A team owner',
  }));
}

/** Locks an invitation addressed to this user, or answers "not found" (also for someone else's invitation). */
async function lockOwn(tx, id, user) {
  await tx.$queryRaw`SELECT id FROM team_invitations WHERE id = ${id}::uuid FOR UPDATE`;
  const inv = await tx.teamInvitation.findUnique({ where: { id } });
  if (!inv || inv.email !== user.email.toLowerCase()) throw new DomainError('Invitation not found', 404);
  if (inv.status !== 'PENDING') throw new DomainError('This invitation has already been answered or withdrawn', 409);
  if (inv.expiresAt <= new Date()) throw new DomainError('This invitation has expired. Ask the owner to send a new one.', 410);
  return inv;
}

export async function accept(tx, { id, user }) {
  const inv = await lockOwn(tx, id, user);
  if (!user.emailVerifiedAt) throw new DomainError('Confirm your email address first, then accept the invitation.', 403);
  return joinTeam(tx, inv, user);
}

/** Adds the person to the team with the invitation's role and marks the invitation accepted. */
async function joinTeam(tx, inv, user) {
  if (inv.organizationId) {
    const existing = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: inv.organizationId, userId: user.id } } });
    if (!existing) await tx.organizationMember.create({ data: { organizationId: inv.organizationId, userId: user.id, role: inv.role, addedBy: inv.invitedBy, orderLimitPaise: inv.orderLimitPaise, monthlyLimitPaise: inv.monthlyLimitPaise } });
  } else {
    const existing = await tx.sellerMember.findUnique({ where: { storeId_userId: { storeId: inv.storeId, userId: user.id } } });
    if (!existing) {
      const role = await invitedStoreRole(tx, inv);
      if (!role) throw new DomainError('The role in this invitation no longer exists. Ask the owner to send a new invitation.', 410);
      await tx.sellerMember.create({ data: { storeId: inv.storeId, userId: user.id, role: 'STAFF', storeRoleId: role.id, addedBy: inv.invitedBy } });
    }
  }
  const done = await tx.teamInvitation.update({ where: { id: inv.id }, data: { status: 'ACCEPTED', acceptedBy: user.id, respondedAt: new Date(), tokenHash: null } });
  await audit(tx, { actorId: user.id, action: `${kindOf(inv)}.invitation-accepted`, entityType: inv.organizationId ? 'organization' : 'store', entityId: inv.organizationId ?? inv.storeId, metadata: { invitationId: inv.id, role: inv.role }, organizationId: inv.organizationId, storeId: inv.storeId });
  await notify(tx, inv.invitedBy, { title: 'Invitation accepted', body: `${user.name} joined your team.`, link: inv.organizationId ? '/business/team' : '/seller/team' });
  return done;
}

// ───────────── The join link ─────────────

const BUSINESS_ROLE_CAN = {
  BUYER: ['Ask sellers for quotations', 'Accept quotations and raise purchase orders', 'Place approved orders', 'See the company’s orders'],
  APPROVER: ['Ask sellers for quotations', 'Accept quotations and raise purchase orders', 'Approve purchase orders above the company’s limit', 'Place approved orders', 'See the company’s orders'],
  FINANCE: ['See the company’s orders', 'See dues, statements and spending', 'Get reminders before payments are due'],
  ADMIN: ['Ask sellers for quotations and place orders', 'Approve other people’s purchase orders', 'Manage the team, departments and addresses', 'See the company’s orders, dues and spending'],
};
/** The limits an invitation comes with, for the join page. */
function limitLines(inv) {
  if (inv.role === 'FINANCE') return [];
  const { orderLimitPaise, monthlyLimitPaise } = limitsOf(inv);
  return [orderLimitPaise !== null ? `Spend up to ${money(orderLimitPaise)} per order without approval` : null, monthlyLimitPaise !== null ? `Spend up to ${money(monthlyLimitPaise)} a month without approval` : null].filter(Boolean);
}

/** The invitation behind a join link, locked for the rest of the transaction, or a 404 that reveals nothing. */
async function lockByToken(tx, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) throw new DomainError('This invitation link isn’t valid. Ask for a new one.', 404);
  const found = await tx.teamInvitation.findUnique({ where: { tokenHash: sha256(token) }, select: { id: true } });
  if (!found) throw new DomainError('This invitation link isn’t valid. It may have been replaced by a newer one; ask for a new one.', 404);
  await tx.$queryRaw`SELECT id FROM team_invitations WHERE id = ${found.id}::uuid FOR UPDATE`;
  return tx.teamInvitation.findUnique({ where: { id: found.id } });
}

function assertOpen(inv) {
  if (inv.status === 'ACCEPTED') throw new DomainError('This invitation has already been used to join.', 409, { state: 'ACCEPTED' });
  if (inv.status !== 'PENDING') throw new DomainError('This invitation was withdrawn or turned down. Ask the owner for a new one if you need it.', 410, { state: inv.status });
  if (inv.expiresAt <= new Date()) throw new DomainError('This invitation has expired. Ask the owner to send it again.', 410, { state: 'EXPIRED' });
}

/**
 * What the join page shows: the team, the role and what it allows, who invited, for which email, and what the visitor
 * can do next (join now, sign in, or create an account). `viewer` is the signed-in user, if any.
 */
export async function linkView(db, token, viewer) {
  const inv = await lockByToken(db, token);
  const state = inv.status !== 'PENDING' ? inv.status : inv.expiresAt <= new Date() ? 'EXPIRED' : 'PENDING';
  const [team, inviter, account] = await Promise.all([
    inv.organizationId
      ? db.organization.findUnique({ where: { id: inv.organizationId }, select: { legalName: true, tradeName: true } }).then((o) => o.tradeName || o.legalName)
      : db.sellerStore.findUnique({ where: { id: inv.storeId }, select: { name: true } }).then((st) => st.name),
    db.user.findUnique({ where: { id: inv.invitedBy }, select: { name: true } }),
    db.user.findUnique({ where: { email: inv.email }, select: { id: true } }),
  ]);
  let role; let can;
  if (inv.organizationId) {
    role = inv.role.charAt(0) + inv.role.slice(1).toLowerCase();
    can = [...(BUSINESS_ROLE_CAN[inv.role] ?? []), ...limitLines(inv)];
  } else {
    const r = await invitedStoreRole(db, inv);
    role = r?.name ?? 'Team member';
    can = storePermissions.filter((p) => r?.permissions.includes(p.key)).map((p) => p.label);
  }
  return {
    state, kind: kindOf(inv), team, role, can, invitedBy: inviter?.name ?? 'The owner', email: inv.email, expiresAt: inv.expiresAt,
    hasAccount: !!account,
    signedInAs: viewer ? { email: viewer.email, matches: viewer.email.toLowerCase() === inv.email } : null,
    alreadyMember: viewer ? viewer.email.toLowerCase() === inv.email && (inv.organizationId ? viewer.orgMemberships?.some((m) => m.organizationId === inv.organizationId) : viewer.sellerMemberships?.some((m) => m.storeId === inv.storeId)) : false,
  };
}

/** A signed-in person joins with the link. The link was sent to their address, so it also confirms their email. */
export async function acceptByToken(tx, { token, user }) {
  const inv = await lockByToken(tx, token);
  assertOpen(inv);
  if (inv.email !== user.email.toLowerCase()) {
    throw new DomainError(`This invitation is for ${inv.email}. Sign out and sign in with that account to join.`, 403, { state: 'OTHER_ACCOUNT' });
  }
  if (!user.emailVerifiedAt) await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
  const done = await joinTeam(tx, inv, user);
  return { invitation: done, kind: kindOf(inv), organizationId: inv.organizationId, storeId: inv.storeId };
}

/**
 * Someone new creates their account from the link and joins in one step. The email is the invitation's; it counts as
 * confirmed because the link reached it. `passwordHash` is computed by the caller (outside the transaction).
 */
export async function joinWithNewAccount(tx, { token, input, passwordHash, ip }) {
  const inv = await lockByToken(tx, token);
  assertOpen(inv);
  if (await tx.user.findUnique({ where: { email: inv.email } })) {
    throw new DomainError(`${inv.email} already has an IBazzzar account. Sign in to join.`, 409, { state: 'HAS_ACCOUNT' });
  }
  if (await tx.user.findUnique({ where: { phone: input.phone } })) {
    throw new DomainError('This mobile number is already linked to another account', 409, { phone: 'This mobile number is already registered' });
  }
  const now = new Date();
  const user = await tx.user.create({
    data: { name: input.name, email: inv.email, phone: input.phone, passwordHash, marketingOptIn: input.marketingOptIn, termsAcceptedAt: now, emailVerifiedAt: now },
  });
  await audit(tx, { actorId: user.id, action: 'user.registered.invitation', entityType: 'user', entityId: user.id, ip, metadata: { invitationId: inv.id } });
  await joinTeam(tx, inv, user);
  return { user, kind: kindOf(inv), organizationId: inv.organizationId, storeId: inv.storeId };
}

/** The person turns the invitation down from the link. The owner is told. */
export async function declineByToken(tx, { token }) {
  const inv = await lockByToken(tx, token);
  assertOpen(inv);
  await tx.teamInvitation.update({ where: { id: inv.id }, data: { status: 'DECLINED', respondedAt: new Date(), tokenHash: null } });
  await audit(tx, { action: `${kindOf(inv)}.invitation-declined`, entityType: inv.organizationId ? 'organization' : 'store', entityId: inv.organizationId ?? inv.storeId, metadata: { invitationId: inv.id, viaLink: true }, organizationId: inv.organizationId, storeId: inv.storeId });
  await notify(tx, inv.invitedBy, { title: 'Invitation declined', body: `${inv.email} turned down your invitation.`, link: inv.organizationId ? '/business/team' : '/seller/team' });
}

export async function decline(tx, { id, user }) {
  const inv = await lockOwn(tx, id, user);
  const done = await tx.teamInvitation.update({ where: { id }, data: { status: 'DECLINED', respondedAt: new Date(), tokenHash: null } });
  await audit(tx, { actorId: user.id, action: `${kindOf(inv)}.invitation-declined`, entityType: inv.organizationId ? 'organization' : 'store', entityId: inv.organizationId ?? inv.storeId, metadata: { invitationId: id }, organizationId: inv.organizationId, storeId: inv.storeId });
  return done;
}

/** The team's owner withdraws a pending invitation. */
export async function revoke(tx, { id, organizationId = null, storeId = null, actorId, actorRole = 'OWNER' }) {
  const inv = await tx.teamInvitation.findUnique({ where: { id } });
  const mine = inv && (organizationId ? inv.organizationId === organizationId : inv.storeId === storeId);
  if (!mine) throw new DomainError('Invitation not found', 404);
  if (inv.status !== 'PENDING') throw new DomainError('This invitation has already been answered', 409);
  if (organizationId) assertMayManage(actorRole, inv.role);
  await tx.teamInvitation.update({ where: { id }, data: { status: 'REVOKED', respondedAt: new Date(), tokenHash: null } });
  await audit(tx, { actorId, action: `${kindOf(inv)}.invitation-revoked`, entityType: organizationId ? 'organization' : 'store', entityId: organizationId ?? storeId, metadata: { invitationId: id }, organizationId, storeId });
}

/** The public shape of an invitation for the team owner's list. */
export const invitationView = (r) => ({ id: r.id, email: r.email, role: r.storeId ? r.roleName ?? r.role : r.role, roleId: r.storeId && UUID.test(r.role) ? r.role : null, sentAt: r.sentAt ?? r.createdAt, sends: r.sends, expiresAt: r.expiresAt });
