// Team invitations: business teams (buyer/approver) and seller store staff.
//
// Nobody is added to a team without saying yes. An owner invites an email address; the answer is the same whether or
// not that address has an IBazzzar account (so the form can't be used to discover who is registered). The person sees
// the invitation in their account and joins only by accepting it, from an account whose email matches and has been
// confirmed — so registering someone else's address doesn't let a stranger take their place.
import { DomainError } from '../../../../packages/shared/src/index.js';
import { audit, notify } from '../lib/audit.js';
import { queueEmail } from '../lib/email.js';
import { builtInRole } from './store-roles.js';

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

export const INVITE_DAYS = 14;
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
export async function invite(tx, { organizationId = null, storeId = null, email, role, roleName = null, inviter }) {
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
    if (pending.role !== role) return tx.teamInvitation.update({ where: { id: pending.id }, data: { role } });
    return pending;
  }
  if (await tx.teamInvitation.count({ where: { ...team, status: 'PENDING', expiresAt: { gt: now } } }) >= MAX_PENDING) {
    throw new DomainError(`You have ${MAX_PENDING} invitations waiting. Withdraw some before sending more.`, 429);
  }

  const invitation = await tx.teamInvitation.create({
    data: { ...team, email: address, role, invitedBy: inviter.id, expiresAt: new Date(now.getTime() + INVITE_DAYS * 86_400_000) },
  });
  const what = organizationId ? `the ${teamName} business account as ${role.toLowerCase()}` : `${teamName} as ${roleName ? `${roleName} (store team)` : 'store staff'}`;
  if (existingUser) await notify(tx, existingUser.id, { title: 'Team invitation', body: `${inviter.name} invited you to join ${what}.`, link: '/account#invitations' });
  await queueEmail(tx, {
    to: address, kind: 'team.invitation',
    subject: `${inviter.name} invited you to join ${teamName} on IBazzzar`,
    heading: `Join ${teamName} on IBazzzar`,
    body: `${inviter.name} invited you to join ${what}. Sign in (or create an account with this email address), confirm your email, and accept the invitation from your account. It expires in ${INVITE_DAYS} days. If you weren’t expecting this, you can ignore it.`,
    cta: { label: 'See the invitation', link: '/account#invitations' },
  });
  await audit(tx, { actorId: inviter.id, action: `${kindOf(invitation)}.invitation-sent`, entityType: organizationId ? 'organization' : 'store', entityId: organizationId ?? storeId, metadata: { invitationId: invitation.id, role } });
  return invitation;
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
  if (inv.organizationId) {
    const existing = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: inv.organizationId, userId: user.id } } });
    if (!existing) await tx.organizationMember.create({ data: { organizationId: inv.organizationId, userId: user.id, role: inv.role, addedBy: inv.invitedBy } });
  } else {
    const existing = await tx.sellerMember.findUnique({ where: { storeId_userId: { storeId: inv.storeId, userId: user.id } } });
    if (!existing) {
      const role = await invitedStoreRole(tx, inv);
      if (!role) throw new DomainError('The role in this invitation no longer exists. Ask the owner to send a new invitation.', 410);
      await tx.sellerMember.create({ data: { storeId: inv.storeId, userId: user.id, role: 'STAFF', storeRoleId: role.id, addedBy: inv.invitedBy } });
    }
  }
  const done = await tx.teamInvitation.update({ where: { id }, data: { status: 'ACCEPTED', acceptedBy: user.id, respondedAt: new Date() } });
  await audit(tx, { actorId: user.id, action: `${kindOf(inv)}.invitation-accepted`, entityType: inv.organizationId ? 'organization' : 'store', entityId: inv.organizationId ?? inv.storeId, metadata: { invitationId: id, role: inv.role } });
  await notify(tx, inv.invitedBy, { title: 'Invitation accepted', body: `${user.name} joined your team.`, link: inv.organizationId ? '/business/team' : '/seller/team' });
  return done;
}

export async function decline(tx, { id, user }) {
  const inv = await lockOwn(tx, id, user);
  const done = await tx.teamInvitation.update({ where: { id }, data: { status: 'DECLINED', respondedAt: new Date() } });
  await audit(tx, { actorId: user.id, action: `${kindOf(inv)}.invitation-declined`, entityType: inv.organizationId ? 'organization' : 'store', entityId: inv.organizationId ?? inv.storeId, metadata: { invitationId: id } });
  return done;
}

/** The team's owner withdraws a pending invitation. */
export async function revoke(tx, { id, organizationId = null, storeId = null, actorId }) {
  const inv = await tx.teamInvitation.findUnique({ where: { id } });
  const mine = inv && (organizationId ? inv.organizationId === organizationId : inv.storeId === storeId);
  if (!mine) throw new DomainError('Invitation not found', 404);
  if (inv.status !== 'PENDING') throw new DomainError('This invitation has already been answered', 409);
  await tx.teamInvitation.update({ where: { id }, data: { status: 'REVOKED', respondedAt: new Date() } });
  await audit(tx, { actorId, action: `${kindOf(inv)}.invitation-revoked`, entityType: organizationId ? 'organization' : 'store', entityId: organizationId ?? storeId, metadata: { invitationId: id } });
}

/** The public shape of an invitation for the team owner's list. */
export const invitationView = (r) => ({ id: r.id, email: r.email, role: r.storeId ? r.roleName ?? r.role : r.role, roleId: r.storeId && UUID.test(r.role) ? r.role : null, sentAt: r.createdAt, expiresAt: r.expiresAt });
