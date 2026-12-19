// What each member of a business account may spend: an optional limit per order and per calendar month (India time).
// No limit (null) is the default, and the owner never has one.
//   • A quotation accepted above a limit becomes a purchase order that waits for approval, whatever its size. Once someone
//     approves it, it can be ordered.
//   • A wholesale cart order has no approval step, so one above a limit is refused.
//   • The per-order limit is also the most an approver or admin may approve.
// The month counts the person's orders that aren't cancelled plus purchase orders already approved for them but not
// ordered yet, so splitting a purchase or placing two at once doesn't get around it.
import { DomainError, money } from '../../../../packages/shared/src/index.js';
import { toPaise } from '../lib/db.js';
import { monthWindow } from './b2b-finance.js';

const paise = (v) => (v == null ? null : toPaise(v));
export const limitsOf = (m) => ({ orderLimitPaise: paise(m.orderLimitPaise), monthlyLimitPaise: paise(m.monthlyLimitPaise) });

/** What each of these members has committed this month: Map userId → paise. */
export async function committedThisMonth(db, organizationId, userIds) {
  const { from, to } = monthWindow(null);
  const createdAt = { gte: from, lt: to };
  const [orders, pos] = await Promise.all([
    db.order.groupBy({ by: ['userId'], where: { organizationId, userId: { in: userIds }, status: { not: 'CANCELLED' }, createdAt }, _sum: { totalPaise: true } }),
    db.purchaseOrder.groupBy({ by: ['requestedBy'], where: { organizationId, requestedBy: { in: userIds }, status: { in: ['APPROVED', 'CONFIRMED_BY_SELLER'] }, order: null, createdAt }, _sum: { totalPaise: true } }),
  ]);
  const out = new Map(userIds.map((id) => [id, 0]));
  for (const r of orders) out.set(r.userId, out.get(r.userId) + toPaise(r._sum.totalPaise ?? 0));
  for (const r of pos) out.set(r.requestedBy, out.get(r.requestedBy) + toPaise(r._sum.totalPaise ?? 0));
  return out;
}

/**
 * Why `totalPaise` is above the member's limits, as a sentence part, or null when it fits. Locks the member for the rest
 * of the transaction, so two purchases at the same moment are counted one after the other.
 */
export async function overLimit(tx, { organizationId, userId, totalPaise }) {
  await tx.$queryRaw`SELECT 1 AS ok FROM organization_members WHERE "organizationId" = ${organizationId}::uuid AND "userId" = ${userId}::uuid FOR UPDATE`;
  const m = await tx.organizationMember.findUnique({ where: { organizationId_userId: { organizationId, userId } } });
  if (!m || m.pausedAt) throw new DomainError('You no longer have access to this business account. Reload the page to continue.', 403);
  if (m.role === 'OWNER') return null;
  const { orderLimitPaise, monthlyLimitPaise } = limitsOf(m);
  if (orderLimitPaise !== null && totalPaise > orderLimitPaise) return `above the limit of ${money(orderLimitPaise)} per order`;
  if (monthlyLimitPaise !== null) {
    const used = (await committedThisMonth(tx, organizationId, [userId])).get(userId);
    if (used + totalPaise > monthlyLimitPaise) return `above the limit of ${money(monthlyLimitPaise)} per month (${money(used)} already used)`;
  }
  return null;
}

/** True when this person may approve a purchase order of this size. */
export const mayApprove = (member, totalPaise) => member.role === 'OWNER' || member.orderLimitPaise == null || totalPaise <= toPaise(member.orderLimitPaise);

/**
 * Who may manage whom: the owner anyone else; an Admin only Approvers, Buyers and Finance. So an Admin can't make
 * another Admin, act on the owner or a fellow Admin, or change their own limits.
 */
export function assertMayManage(actorRole, ...roles) {
  if (actorRole !== 'OWNER' && roles.some((r) => r === 'OWNER' || r === 'ADMIN')) throw new DomainError('Only the owner can add or change an Admin', 403);
}
