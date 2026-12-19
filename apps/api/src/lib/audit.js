import { staffWith } from '../services/permissions.js';
/** Appends an audit entry. Pass the transaction client so the entry commits or rolls back with the change it records. */
export function audit(db, { actorId = null, action, entityType, entityId, metadata = {}, ip = null }) {
  return db.auditLog.create({ data: { actorId, action, entityType, entityId: String(entityId), metadata, ip } });
}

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
    where: { storeId, OR: [{ role: 'OWNER' }, ...(permission ? [{ pausedAt: null, storeRole: { permissions: { has: permission } } }] : [])] },
    select: { userId: true },
  });
  for (const { userId } of members) await notify(db, userId, message);
}

/** Notifies owners and approvers of a business account. */
export async function notifyOrgApprovers(db, organizationId, message, { except } = {}) {
  const people = await db.organizationMember.findMany({ where: { organizationId, role: { in: ['OWNER', 'APPROVER'] }, pausedAt: null }, select: { userId: true } });
  for (const { userId } of people) if (userId !== except) await notify(db, userId, message);
}
