// Invitations to work for IBazzzar (Operations, Finance, Support), sent by the Admin.
//
// Staff see customers' details and move money, so this is stricter than joining a store (services/invitations.js):
//   • only someone who can manage staff (the Admin) sends them, and the Admin role can never be offered;
//   • the link works for 3 days, once, for the invited email only, and stops working if its sender is no longer the Admin;
//   • the link alone never opens the console. Accepting gives the account its roles and ends every session it has; the
//     person then signs in with their password and the code emailed to them, like every staff sign-in. So a leaked link
//     is useless without the invited inbox.
import { DomainError, staffRoles } from '../../../../packages/shared/src/index.js';
import { audit, notify } from '../lib/audit.js';
import { queueEmail } from '../lib/email.js';
import { randomToken, sha256 } from '../lib/security.js';
import { CAPABILITY_LABELS, EDITABLE_ROLES, permissionMatrix } from './permissions.js';

export const STAFF_INVITE_DAYS = 3;
const RESEND_AFTER_MS = 60_000;
const MAX_SENDS = 10;
const MAX_PENDING = 25;

const names = (roles) => roles.map((r) => staffRoles[r].label).join(' and ');
const open = () => ({ status: 'PENDING', expiresAt: { gt: new Date() } });
const ordered = (roles) => EDITABLE_ROLES.filter((r) => roles.includes(r));

export const staffInvitationView = (r) => ({ id: r.id, email: r.email, roles: r.roles, sentAt: r.sentAt, sends: r.sends, expiresAt: r.expiresAt });

export const pendingStaff = async (db) => (await db.staffInvitation.findMany({ where: open(), orderBy: { createdAt: 'desc' } })).map(staffInvitationView);

/** Sends a new link (an earlier one stops working) and gives the invitation its full time again. */
async function sendLink(tx, inv, { inviter, resend = false }) {
  const token = randomToken();
  const now = new Date();
  const sent = await tx.staffInvitation.update({
    where: { id: inv.id },
    data: { tokenHash: sha256(token), sentAt: now, sends: { increment: 1 }, expiresAt: new Date(now.getTime() + STAFF_INVITE_DAYS * 86_400_000) },
  });
  await queueEmail(tx, {
    to: inv.email, kind: 'staff.invitation',
    subject: `${inviter.name} invited you to the IBazzzar team${resend ? ' (new link)' : ''}`,
    heading: 'Join the IBazzzar team',
    body: `${inviter.name} invited you to work at IBazzzar as ${names(inv.roles)}. The link works for ${STAFF_INVITE_DAYS} days, only for ${inv.email}${resend ? ', and replaces any earlier link' : ''}. Don’t forward it. After accepting, you sign in with your password and a code we email you. If you weren’t expecting this, ignore it.`,
    cta: { label: 'See the invitation', link: `/join/staff/${token}` },
  });
  return sent;
}

/** One invitation change at a time, so two for the same address can't both be created. */
const lockAll = (tx) => tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('staff-invitations'))::text AS ok`;

export async function inviteStaff(tx, { email, roles, inviter }) {
  await lockAll(tx);
  const wanted = ordered(roles);
  const existing = await tx.user.findUnique({ where: { email }, include: { roles: true } });
  if (existing?.roles.length) throw new DomainError('This person is already on the staff. Change their roles from the staff list.', 409, { email: 'Already on the staff' });
  if (existing && existing.status !== 'ACTIVE') throw new DomainError('This account is suspended. Restore it before inviting them.', 409, { email: 'Suspended account' });
  const pending = await tx.staffInvitation.findFirst({ where: { email, ...open() } });
  if (pending) throw new DomainError('This person already has an invitation waiting. Send it again, or withdraw it to offer other roles.', 409, { email: 'Already invited' });
  if (await tx.staffInvitation.count({ where: open() }) >= MAX_PENDING) throw new DomainError(`There are ${MAX_PENDING} invitations waiting. Withdraw some first.`, 429);
  const inv = await tx.staffInvitation.create({ data: { email, roles: wanted, invitedBy: inviter.id, sends: 0, expiresAt: new Date(Date.now() + STAFF_INVITE_DAYS * 86_400_000) } });
  await audit(tx, { actorId: inviter.id, action: 'staff.invitation-sent', entityType: 'staff_invitation', entityId: inv.id, metadata: { email, roles: wanted } });
  return sendLink(tx, inv, { inviter });
}

async function lockById(tx, id) {
  await tx.$queryRaw`SELECT id FROM staff_invitations WHERE id = ${id}::uuid FOR UPDATE`;
  const inv = await tx.staffInvitation.findUnique({ where: { id } });
  if (!inv) throw new DomainError('Invitation not found', 404);
  if (inv.status !== 'PENDING') throw new DomainError('This invitation has already been answered or withdrawn', 409);
  return inv;
}

export async function resendStaff(tx, { id, inviter }) {
  const inv = await lockById(tx, id);
  if (Date.now() - inv.sentAt.getTime() < RESEND_AFTER_MS) throw new DomainError('The invitation was sent a moment ago. Please wait a minute before sending it again.', 429);
  if (inv.sends >= MAX_SENDS) throw new DomainError('This invitation has been sent many times. Withdraw it and check the email address.', 429);
  const sent = await sendLink(tx, inv, { inviter, resend: true });
  await audit(tx, { actorId: inviter.id, action: 'staff.invitation-resent', entityType: 'staff_invitation', entityId: id, metadata: { email: inv.email } });
  return sent;
}

export async function withdrawStaff(tx, { id, actorId }) {
  const inv = await lockById(tx, id);
  await tx.staffInvitation.update({ where: { id }, data: { status: 'REVOKED', respondedAt: new Date(), tokenHash: null } });
  await audit(tx, { actorId, action: 'staff.invitation-revoked', entityType: 'staff_invitation', entityId: id, metadata: { email: inv.email } });
}

// ───────────── The link ─────────────

/** The waiting invitation behind a link, locked, or an error that says only what its holder needs to know. */
async function lockByToken(tx, token) {
  const gone = () => new DomainError('This invitation link isn’t valid. It may have been used, replaced or withdrawn. Ask the person who invited you for a new one.', 404);
  if (!/^[a-f0-9]{64}$/.test(token)) throw gone();
  const found = await tx.staffInvitation.findUnique({ where: { tokenHash: sha256(token) }, select: { id: true } });
  if (!found) throw gone();
  await tx.$queryRaw`SELECT id FROM staff_invitations WHERE id = ${found.id}::uuid FOR UPDATE`;
  const inv = await tx.staffInvitation.findUnique({ where: { id: found.id } });
  // Read again under the lock: someone may have used or replaced the link meanwhile.
  if (inv.status !== 'PENDING' || inv.tokenHash !== sha256(token)) throw gone();
  if (inv.expiresAt <= new Date()) throw new DomainError('This invitation has expired. Ask the person who invited you to send it again.', 410);
  // An invitation is only as good as its sender: it ends when they stop being the Admin.
  const sender = await tx.user.findUnique({ where: { id: inv.invitedBy }, include: { roles: true } });
  if (sender?.status !== 'ACTIVE' || !sender.roles.some((r) => r.role === 'ADMIN')) throw gone();
  return { inv, sender };
}

/** What the page shows before anyone accepts. */
export async function staffLinkView(tx, token, viewer) {
  const { inv, sender } = await lockByToken(tx, token);
  const [matrix, account] = await Promise.all([permissionMatrix(tx), tx.user.findUnique({ where: { email: inv.email }, select: { id: true } })]);
  const can = [...new Set(inv.roles.flatMap((r) => matrix[r] ?? []))];
  return {
    roles: inv.roles.map((r) => ({ id: r, name: staffRoles[r].label, description: staffRoles[r].description })),
    can: Object.keys(CAPABILITY_LABELS).filter((c) => can.includes(c)).map((c) => CAPABILITY_LABELS[c]),
    invitedBy: sender.name, email: inv.email, expiresAt: inv.expiresAt, hasAccount: !!account,
    signedInAs: viewer ? { email: viewer.email, matches: viewer.email.toLowerCase() === inv.email } : null,
  };
}

/** Gives the account its roles. Every session ends: staff work starts with a staff sign-in (password, then emailed code). */
async function join(tx, inv, user) {
  await tx.userRole.createMany({ data: inv.roles.map((role) => ({ userId: user.id, role, grantedBy: inv.invitedBy })) });
  await tx.session.deleteMany({ where: { userId: user.id } });
  await tx.staffInvitation.update({ where: { id: inv.id }, data: { status: 'ACCEPTED', acceptedBy: user.id, respondedAt: new Date(), tokenHash: null } });
  await audit(tx, { actorId: user.id, action: 'staff.invitation-accepted', entityType: 'user', entityId: user.id, metadata: { invitationId: inv.id, roles: inv.roles, invitedBy: inv.invitedBy } });
  await notify(tx, inv.invitedBy, { title: 'Staff invitation accepted', body: `${user.name} (${inv.email}) joined as ${names(inv.roles)}.`, link: '/admin/staff' });
}

/** Someone with an account, signed in to it. */
export async function acceptStaff(tx, { token, user }) {
  const { inv } = await lockByToken(tx, token);
  if (user.email.toLowerCase() !== inv.email) throw new DomainError(`This invitation is for ${inv.email}. Sign out and sign in with that account to accept.`, 403, { state: 'OTHER_ACCOUNT' });
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
  const fresh = await tx.user.findUnique({ where: { id: user.id }, include: { roles: true } });
  if (fresh.status !== 'ACTIVE') throw new DomainError('This account is suspended.', 403);
  if (fresh.roles.length) throw new DomainError('You’re already on the IBazzzar staff.', 409);
  if (!fresh.emailVerifiedAt) await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
  await join(tx, inv, fresh);
}

/** Someone new: the account is created for the invited email. They're not signed in by this. */
export async function joinStaffWithNewAccount(tx, { token, input, passwordHash, ip }) {
  const { inv } = await lockByToken(tx, token);
  if (await tx.user.findUnique({ where: { email: inv.email } })) throw new DomainError(`${inv.email} already has an IBazzzar account. Sign in to accept.`, 409, { state: 'HAS_ACCOUNT' });
  if (await tx.user.findUnique({ where: { phone: input.phone } })) throw new DomainError('This mobile number is already linked to another account', 409, { phone: 'This mobile number is already registered' });
  const now = new Date();
  const user = await tx.user.create({ data: { name: input.name, email: inv.email, phone: input.phone, passwordHash, marketingOptIn: false, termsAcceptedAt: now, emailVerifiedAt: now } });
  await audit(tx, { actorId: user.id, action: 'user.registered.staff-invitation', entityType: 'user', entityId: user.id, ip, metadata: { invitationId: inv.id } });
  await join(tx, inv, user);
}

export async function declineStaff(tx, { token }) {
  const { inv } = await lockByToken(tx, token);
  await tx.staffInvitation.update({ where: { id: inv.id }, data: { status: 'DECLINED', respondedAt: new Date(), tokenHash: null } });
  await audit(tx, { action: 'staff.invitation-declined', entityType: 'staff_invitation', entityId: inv.id, metadata: { email: inv.email } });
  await notify(tx, inv.invitedBy, { title: 'Staff invitation declined', body: `${inv.email} turned down the invitation.`, link: '/admin/staff' });
}
