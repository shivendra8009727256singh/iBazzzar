import { AsyncLocalStorage } from 'node:async_hooks';
import { staffWith } from '../services/permissions.js';

// The team ({ storeId } or { organizationId }) the current request works in. requireSeller and requireBusiness set it,
// so every entry made by a store or business route lands in that team's activity log without the route saying so.
const team = new AsyncLocalStorage();
export const inTeam = (scope, fn) => team.run(scope, fn);

/**
 * Appends an audit entry. Pass the transaction client so the entry commits or rolls back with the change it records.
 * Pass storeId/organizationId only for team actions outside the team's own routes (joining from a link, a wholesale
 * checkout); never for something IBazzzar's staff did.
 */
export function audit(db, { actorId = null, action, entityType, entityId, metadata = {}, ip = null, storeId, organizationId }) {
  const scope = storeId || organizationId ? { storeId, organizationId } : team.getStore();
  return db.auditLog.create({ data: { actorId, action, entityType, entityId: String(entityId), metadata, ip, storeId: scope?.storeId ?? null, organizationId: scope?.organizationId ?? null } });
}

const plain = (v) => {
  if (v === undefined || v === null || v === '') return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'bigint' || typeof v.toNumber === 'function') return Number(v);
  return v;
};
const cut = (v) => (typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)}…` : v);

/**
 * What changed, for the activity log: [{ field, from, to }] for the fields present in `after` whose value differs.
 * Money is in paise; long texts are cut. Never pass secrets (a full bank account number, a password).
 */
export function changed(before, after) {
  return Object.keys(after).filter((field) => after[field] !== undefined)
    .map((field) => ({ field, from: plain(before[field]), to: plain(after[field]) }))
    .filter((c) => JSON.stringify(c.from) !== JSON.stringify(c.to))
    .map((c) => ({ field: c.field, from: cut(c.from), to: cut(c.to) }));
}

/** An address on one line. */
export const addressLine = (a) => (a ? [a.name, a.line1, a.line2, a.city, a.state, a.pincode, a.phone].filter(Boolean).join(', ') : null);

/** In-app notification. */
export function notify(db, userId, { title, body, link = null }) {
  if (!userId) return null;
  return db.notification.create({ data: { userId, title, body, link } });
}

/**
 * Notifies every owner of a seller store and, when `permission` is given, the team members whose role includes it (a new
 * order reaches the packers, a quotation request the people who answer buyers). IBazzzar's own store has no seller
 * owners: its notices go to the staff who run it (the store.manage capability), linking into the console instead.
 */
export async function notifyStoreOwners(db, storeId, message, { permission } = {}) {
  const store = await db.sellerStore.findUnique({ where: { id: storeId }, select: { platformStore: true } });
  if (store?.platformStore) {
    const link = message.link?.startsWith('/seller') ? '/admin/store' + message.link.slice('/seller'.length) : message.link;
    for (const userId of await staffWith(db, 'store.manage')) await notify(db, userId, { ...message, link });
    return;
  }
  const members = await db.sellerMember.findMany({
    // Paused members aren't told about the store's work until they are resumed.
    where: { storeId, OR: [{ role: 'OWNER' }, { coOwner: true, pausedAt: null }, ...(permission ? [{ pausedAt: null, storeRole: { permissions: { has: permission } } }] : [])] },
    select: { userId: true },
  });
  for (const { userId } of members) await notify(db, userId, message);
}

/**
 * Who should hear about something this person did for a company: they themselves while they're on the team, otherwise the
 * owner and Admins. Without a company it is always the person.
 */
export async function contactsFor(db, userId, organizationId) {
  if (!organizationId) return [userId];
  if (await db.organizationMember.findFirst({ where: { organizationId, userId, pausedAt: null }, select: { userId: true } })) return [userId];
  return (await db.organizationMember.findMany({ where: { organizationId, role: { in: ['OWNER', 'ADMIN'] }, pausedAt: null }, select: { userId: true } })).map((m) => m.userId);
}

/** notify() for news about a company's buying (see contactsFor). */
export async function notifyBuyer(db, { userId, organizationId }, message) {
  for (const id of await contactsFor(db, userId, organizationId)) await notify(db, id, message);
}

/** Notifies the people of a business account who can approve a purchase of `totalPaise` (any size when left out). */
export async function notifyOrgApprovers(db, organizationId, message, { except, totalPaise = 0 } = {}) {
  const people = await db.organizationMember.findMany({
    where: { organizationId, role: { in: ['OWNER', 'ADMIN', 'APPROVER'] }, pausedAt: null, OR: [{ orderLimitPaise: null }, { orderLimitPaise: { gte: totalPaise } }] },
    select: { userId: true },
  });
  for (const { userId } of people) if (userId !== except) await notify(db, userId, message);
}
