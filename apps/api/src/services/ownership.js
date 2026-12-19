// Handing a store or a business account to a new owner.
//
//   1. The owner picks someone already on the team and enters their password; a 6-digit code goes to the owner's email.
//   2. The owner enters the code. The other person is told and has 3 days.
//   3. They accept with their own password. Only then does the team change hands, in one step.
//
// So neither an open browser nor a stolen password alone can give a store away, and nobody becomes an owner unasked. The
// previous owner stays on the team (Manager of the store, Admin of the business account) and can leave. A store's bank
// account has to be verified again and no payout can be made for 48 hours, time for the previous owner to object.
// Handing over changes who runs the account, not the registered business behind it (legal name, GSTIN, PAN).
import { randomInt, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../../../../packages/shared/src/index.js';
import { audit, notify } from '../lib/audit.js';
import { notifyCustomer } from '../lib/email.js';
import { sha256 } from '../lib/security.js';
import { builtInRole } from './store-roles.js';
import { staffWith } from './permissions.js';

export const CODE_MINUTES = 10;
export const ACCEPT_DAYS = 3;
export const PAYOUT_HOLD_HOURS = 48;
const MAX_ATTEMPTS = 5;
const OPEN = ['CODE_SENT', 'WAITING'];

const hashOf = (id, code) => sha256(`ownership:${id}:${code}`);
const isStore = (team) => Boolean(team.storeId);
const teamOf = (t) => (t.storeId ? { storeId: t.storeId } : { organizationId: t.organizationId });
const entityOf = (team) => ({ entityType: isStore(team) ? 'store' : 'organization', entityId: team.storeId ?? team.organizationId });
const hub = (team) => (isStore(team) ? '/seller/team' : '/business/team');
export const payoutHoldEnd = () => new Date(Date.now() + PAYOUT_HOLD_HOURS * 3_600_000);

/** Locks the team, so two changes of its owner can't overlap. Returns its name and whether it is approved. */
async function lockTeam(tx, team) {
  if (isStore(team)) {
    await tx.$queryRaw`SELECT id FROM seller_stores WHERE id = ${team.storeId}::uuid FOR UPDATE`;
    const s = await tx.sellerStore.findUnique({ where: { id: team.storeId }, select: { name: true, status: true } });
    return { name: s.name, approved: s.status === 'APPROVED' };
  }
  await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${team.organizationId}::uuid FOR UPDATE`;
  const o = await tx.organization.findUnique({ where: { id: team.organizationId }, select: { legalName: true, tradeName: true, status: true } });
  return { name: o.tradeName || o.legalName, approved: o.status === 'APPROVED' };
}
const memberOf = (tx, team, userId) => (isStore(team)
  ? tx.sellerMember.findUnique({ where: { storeId_userId: { storeId: team.storeId, userId } }, include: { user: true } })
  : tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: team.organizationId, userId } }, include: { user: true } }));

/** Someone who can become the owner: on the team, not paused, with an active account and a confirmed email. */
async function candidate(tx, team, userId) {
  const m = await memberOf(tx, team, userId);
  if (!m || m.role === 'OWNER') throw new DomainError('Choose someone who is already on the team', 404);
  if (m.pausedAt) throw new DomainError('This person is paused. Resume them first.', 409);
  if (m.user.status !== 'ACTIVE' || !m.user.emailVerifiedAt) throw new DomainError('This person has to confirm their email address before they can become the owner.', 409);
  return m;
}
async function assertOwner(tx, team, userId, message = 'Only the owner can hand over the account') {
  if ((await memberOf(tx, team, userId))?.role !== 'OWNER') throw new DomainError(message, 403);
}

/** Step 1. Returns the transfer and the code to email; only its hash is stored. An earlier unfinished one is cancelled. */
export async function start(tx, { team, owner, toUserId }) {
  const info = await lockTeam(tx, team);
  await assertOwner(tx, team, owner.id);
  if (!info.approved) throw new DomainError('The account has to be approved before it can be handed over', 409);
  const to = await candidate(tx, team, toUserId);
  const recent = await tx.ownershipTransfer.findFirst({ where: { ...team, status: 'COMPLETED', completedAt: { gt: new Date(Date.now() - PAYOUT_HOLD_HOURS * 3_600_000) } } });
  if (recent) throw new DomainError(`The owner changed less than ${PAYOUT_HOLD_HOURS} hours ago. Please wait before handing over again.`, 409);
  await tx.ownershipTransfer.updateMany({ where: { ...team, status: { in: OPEN } }, data: { status: 'CANCELLED', codeHash: null } });
  const { id } = await tx.ownershipTransfer.create({ data: { ...team, fromUserId: owner.id, toUserId, expiresAt: new Date(Date.now() + CODE_MINUTES * 60_000) } });
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  await tx.ownershipTransfer.update({ where: { id }, data: { codeHash: hashOf(id, code) } });
  await audit(tx, { actorId: owner.id, action: 'ownership.started', ...entityOf(team), metadata: { userId: toUserId } });
  return { id, code, teamName: info.name, toName: to.user.name };
}

async function lockTransfer(tx, where) {
  const found = await tx.ownershipTransfer.findFirst({ where, select: { id: true, storeId: true, organizationId: true } });
  if (!found) throw new DomainError('This handover no longer exists', 404);
  // Always the team first, then the transfer, so concurrent steps can't deadlock.
  const info = await lockTeam(tx, teamOf(found));
  await tx.$queryRaw`SELECT id FROM ownership_transfers WHERE id = ${found.id}::uuid FOR UPDATE`;
  return { t: await tx.ownershipTransfer.findUnique({ where: { id: found.id } }), info };
}

/**
 * Step 2. Wrong codes are counted, so this returns `{ wrong }` instead of throwing (a throw would undo the count).
 * After 5 the handover is cancelled.
 */
export async function confirm(tx, { team, owner, id, code }) {
  const { t, info } = await lockTransfer(tx, { id, ...team, fromUserId: owner.id });
  await assertOwner(tx, team, owner.id);
  if (t.status !== 'CODE_SENT' || !t.codeHash) throw new DomainError('This handover was already confirmed or cancelled', 409);
  if (t.expiresAt <= new Date()) throw new DomainError('The code has expired. Start again.', 410);
  if (!timingSafeEqual(Buffer.from(hashOf(id, code)), Buffer.from(t.codeHash))) {
    const left = MAX_ATTEMPTS - t.codeAttempts - 1;
    await tx.ownershipTransfer.update({ where: { id }, data: { codeAttempts: { increment: 1 }, ...(left <= 0 ? { status: 'CANCELLED', codeHash: null } : {}) } });
    return { wrong: true, left };
  }
  const to = await candidate(tx, team, t.toUserId);
  await tx.ownershipTransfer.update({ where: { id }, data: { status: 'WAITING', codeHash: null, expiresAt: new Date(Date.now() + ACCEPT_DAYS * 86_400_000) } });
  await audit(tx, { actorId: owner.id, action: 'ownership.offered', ...entityOf(team), metadata: { userId: t.toUserId } });
  await notifyCustomer(tx, t.toUserId, { kind: 'ownership.offered', title: `${owner.name} wants to make you the owner of ${info.name}`, body: `Accept or decline in My account within ${ACCEPT_DAYS} days. Nothing changes until you accept.`, link: '/account' });
  await notifyCustomer(tx, owner.id, { kind: 'ownership.offered', title: `You’re handing over ${info.name}`, body: `${to.user.name} (${to.user.email}) has ${ACCEPT_DAYS} days to accept. Until then you are the owner and can cancel. If you didn’t do this, cancel it now and change your password.`, link: hub(team) });
  return { ok: true };
}

/** The owner takes it back before it is accepted. */
export async function cancel(tx, { team, owner, id }) {
  const { t } = await lockTransfer(tx, { id, ...team });
  if (!OPEN.includes(t.status)) throw new DomainError('This handover is already finished', 409);
  await tx.ownershipTransfer.update({ where: { id }, data: { status: 'CANCELLED', codeHash: null } });
  await audit(tx, { actorId: owner.id, action: 'ownership.cancelled', ...entityOf(team), metadata: { userId: t.toUserId } });
  if (t.status === 'WAITING') await notify(tx, t.toUserId, { title: 'Handover cancelled', body: `${owner.name} cancelled handing over the account.`, link: '/account' });
}

/** Changing the password stops a handover in progress: it may have been started by whoever knew the old one. */
export async function cancelAllFrom(tx, userId) {
  const rows = await tx.ownershipTransfer.findMany({ where: { fromUserId: userId, status: { in: OPEN } } });
  for (const t of rows) {
    const { count } = await tx.ownershipTransfer.updateMany({ where: { id: t.id, status: { in: OPEN } }, data: { status: 'CANCELLED', codeHash: null } });
    if (!count) continue;
    await audit(tx, { actorId: userId, action: 'ownership.cancelled', ...entityOf(teamOf(t)), metadata: { userId: t.toUserId, reason: 'The owner changed their password' }, ...teamOf(t) });
    if (t.status === 'WAITING') await notify(tx, t.toUserId, { title: 'Handover cancelled', body: 'The owner changed their password, which cancels it. They can start again.', link: '/account' });
  }
}

async function offeredTo(tx, { id, user }) {
  const { t, info } = await lockTransfer(tx, { id, toUserId: user.id });
  if (t.status !== 'WAITING') throw new DomainError('This handover is no longer open', 409);
  if (t.expiresAt <= new Date()) throw new DomainError('This handover has expired. Ask the owner to start again.', 410);
  return { t, info, team: teamOf(t) };
}

/** Step 3: the team changes hands. */
export async function accept(tx, { id, user }) {
  const { t, info, team } = await offeredTo(tx, { id, user });
  // Both may have changed since: the sender must still be the owner, and the receiver still on the team.
  await assertOwner(tx, team, t.fromUserId, 'The person who offered this is no longer the owner.');
  if (!info.approved) throw new DomainError('This account isn’t active at the moment, so it can’t change hands.', 409);
  await candidate(tx, team, user.id);
  const from = await tx.user.findUnique({ where: { id: t.fromUserId }, select: { name: true, email: true, status: true } });
  // Someone IBazzzar has suspended can't move their store out of reach with an offer made before that.
  if (from.status !== 'ACTIVE') throw new DomainError('The owner’s account isn’t active, so this can’t be completed. Contact IBazzzar support.', 409);
  if (isStore(team)) {
    const key = (userId) => ({ storeId_userId: { storeId: team.storeId, userId } });
    const manager = await builtInRole(tx, team.storeId, 'MANAGER');
    await tx.sellerMember.update({ where: key(t.fromUserId), data: { role: 'STAFF', storeRoleId: manager.id } });
    await tx.sellerMember.update({ where: key(user.id), data: { role: 'OWNER', storeRoleId: null, coOwner: false } });
    await tx.sellerStore.update({ where: { id: team.storeId }, data: { payoutHoldUntil: payoutHoldEnd() } });
    await tx.sellerPayoutAccount.updateMany({ where: { storeId: team.storeId }, data: { verified: false } });
  } else {
    const key = (userId) => ({ organizationId_userId: { organizationId: team.organizationId, userId } });
    await tx.organizationMember.update({ where: key(t.fromUserId), data: { role: 'ADMIN' } });
    await tx.organizationMember.update({ where: key(user.id), data: { role: 'OWNER', orderLimitPaise: null, monthlyLimitPaise: null } });
  }
  await tx.ownershipTransfer.update({ where: { id }, data: { status: 'COMPLETED', completedAt: new Date() } });
  await audit(tx, { actorId: user.id, action: 'ownership.transferred', ...entityOf(team), metadata: { from: t.fromUserId, to: user.id, transferId: id }, ...team });
  await notifyCustomer(tx, t.fromUserId, {
    kind: 'ownership.transferred', title: `${user.name} now owns ${info.name}`,
    body: `You are ${isStore(team) ? 'a Manager of the store' : 'an Admin of the account'} and can leave it when you like. ${isStore(team) ? `Payouts are paused for ${PAYOUT_HOLD_HOURS} hours. ` : ''}If you didn’t agree to this, contact IBazzzar support at once.`, link: '/support',
  });
  await notifyCustomer(tx, user.id, {
    kind: 'ownership.transferred', title: `You now own ${info.name}`,
    body: isStore(team)
      ? `Check the payout bank account in Store settings: it is still the one the previous owner entered, and it has to be verified again. Payouts start again after ${PAYOUT_HOLD_HOURS} hours.`
      : 'You manage the team, the approval limit and the activity log.',
    link: isStore(team) ? '/seller/settings' : '/business/team',
  });
  for (const staffId of await staffWith(tx, 'approvals.manage')) {
    await notify(tx, staffId, { title: 'Owner changed', body: `${info.name}: from ${from.name} (${from.email}) to ${user.name} (${user.email}).`, link: isStore(team) ? `/admin/sellers?open=${team.storeId}` : `/admin/organizations?open=${team.organizationId}` });
  }
  return team;
}

export async function decline(tx, { id, user }) {
  const { t, info, team } = await offeredTo(tx, { id, user });
  await tx.ownershipTransfer.update({ where: { id }, data: { status: 'DECLINED' } });
  await audit(tx, { actorId: user.id, action: 'ownership.declined', ...entityOf(team), ...team });
  await notify(tx, t.fromUserId, { title: 'Handover declined', body: `${user.name} doesn’t want to become the owner of ${info.name}.`, link: hub(team) });
}

/** The team's open handover, for its owner. */
export async function current(db, team) {
  const t = await db.ownershipTransfer.findFirst({ where: { ...team, status: { in: OPEN }, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } });
  if (!t) return null;
  const to = await db.user.findUnique({ where: { id: t.toUserId }, select: { name: true, email: true } });
  return { id: t.id, status: t.status, expiresAt: t.expiresAt, to };
}

/** Handovers waiting for this person's answer. */
export async function offers(db, userId) {
  const rows = await db.ownershipTransfer.findMany({
    where: { toUserId: userId, status: 'WAITING', expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' },
    include: { store: { select: { name: true } }, organization: { select: { legalName: true, tradeName: true } } },
  });
  const from = new Map((await db.user.findMany({ where: { id: { in: rows.map((r) => r.fromUserId) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return rows.map((r) => ({ id: r.id, kind: r.storeId ? 'store' : 'business', team: r.store?.name ?? (r.organization.tradeName || r.organization.legalName), from: from.get(r.fromUserId) ?? 'The owner', expiresAt: r.expiresAt }));
}
