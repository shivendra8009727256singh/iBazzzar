// Orders a business account placed belong to the company, not to the person who clicked "Place order".
//
// While that person is on the team they handle the order themselves; teammates see it on the company's order list without
// its address. Once they have left, been removed or are paused, they lose it, and the owner and Admins take over.
import { DomainError } from '../../../../packages/shared/src/index.js';

const MANAGERS = ['OWNER', 'ADMIN'];
const activeMember = (db, organizationId, userId) => db.organizationMember.findFirst({ where: { organizationId, userId, pausedAt: null }, select: { role: true } });

/** Orders this person may list as their own: personal ones, and those placed for companies they still work in. */
export const ownOrdersWhere = (user) => ({ userId: user.id, OR: [{ organizationId: null }, { organizationId: { in: (user.orgMemberships ?? []).map((m) => m.organizationId) } }] });

/** Answers "not found" unless this person may open, pay, cancel or return the order. */
export async function assertCanHandleOrder(db, order, userId) {
  const refuse = () => new DomainError('Order not found', 404);
  if (!order) throw refuse();
  if (!order.organizationId) {
    if (order.userId !== userId) throw refuse();
    return;
  }
  const me = await activeMember(db, order.organizationId, userId);
  if (!me) throw refuse();
  if (order.userId === userId) return;
  if (!MANAGERS.includes(me.role) || await activeMember(db, order.organizationId, order.userId)) throw refuse();
}

/** For a list of one company's orders or purchase orders: which the person may open (the same rule as above). */
export async function handles(db, organizationId, { userId, role }) {
  const active = new Set((await db.organizationMember.findMany({ where: { organizationId, pausedAt: null }, select: { userId: true } })).map((m) => m.userId));
  return (placedBy) => placedBy === userId || (MANAGERS.includes(role) && !active.has(placedBy));
}
