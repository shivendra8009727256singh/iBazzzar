// Flash deals: the rules every deal must follow, whoever creates it.
//
// Two kinds (see Promotion in schema.prisma):
// - SELLER deals: a seller discounts their own products and funds the whole discount. Live as soon as the rules pass;
//   IBazzzar staff can stop one (with a reason the seller sees).
// - EVENTS: IBazzzar organises a sale and pays an agreed share of the discount, within a budget. Sellers ask to join
//   with their products (they see the split first); staff approve each product.
//
// The rules protect shoppers (honest discounts) and sellers (nothing joins a deal without their say):
// - a product is in at most one deal at a time (overlapping times are refused);
// - the discount is measured from the lowest selling price of the last N days, so a price raised just before the deal
//   is refused rather than shown as a bigger discount;
// - while a product is in a live or scheduled deal, its price and MRP can't go up;
// - only live, in-stock products of an approved store take part.
import { DomainError, dealSplit, money } from '../../../../packages/shared/src/index.js';
import { toPaise } from '../lib/db.js';
import { getSetting } from './settings.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** Where a deal stands right now. */
export function dealState(p, now = new Date()) {
  if (p.stoppedAt) return 'STOPPED';
  if (!p.active) return 'PAUSED';
  if (p.endsAt <= now) return 'ENDED';
  if (p.startsAt > now) return 'SCHEDULED';
  if (p.budgetPaise != null && toPaise(p.committedPaise) >= toPaise(p.budgetPaise)) return 'BUDGET_USED';
  return 'LIVE';
}

/** A deal that can still affect prices: switched on, not stopped, not yet ended. */
export const openDealWhere = (now = new Date()) => ({ active: true, stoppedAt: null, endsAt: { gt: now } });

const dateText = (d) => new Date(d).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** Checks a deal's discount and times. kind: SELLER or EVENT. */
export async function checkDealTerms(db, { kind, discountBps, startsAt, endsAt, now = new Date(), editing = false }) {
  const rules = await getSetting(db, 'deals');
  const start = new Date(startsAt); const end = new Date(endsAt);
  const min = kind === 'SELLER' ? rules.sellerMinDiscountBps : 100;
  if (discountBps < min) throw new DomainError(`Deals need at least ${min / 100}% off`, 400, { discountBps: `At least ${min / 100}% off` });
  if (discountBps > rules.maxDiscountBps) throw new DomainError(`Deals can be at most ${rules.maxDiscountBps / 100}% off`, 400, { discountBps: `At most ${rules.maxDiscountBps / 100}% off` });
  if (!(end > start)) throw new DomainError('The deal must end after it starts', 400, { endsAt: 'End must be after start' });
  if (end - start < HOUR) throw new DomainError('A deal must run for at least 1 hour', 400, { endsAt: 'At least 1 hour after the start' });
  if (!editing && start < new Date(now.getTime() - 5 * 60_000)) throw new DomainError('The start time has already passed', 400, { startsAt: 'Choose a time from now on' });
  if (start > new Date(now.getTime() + rules.maxStartAheadDays * DAY)) throw new DomainError(`Deals can be scheduled up to ${rules.maxStartAheadDays} days ahead`, 400, { startsAt: `Within ${rules.maxStartAheadDays} days` });
  const maxDays = kind === 'SELLER' ? rules.sellerMaxDays : 31;
  if (end - start > maxDays * DAY) throw new DomainError(`A deal can run for at most ${maxDays} days`, 400, { endsAt: `At most ${maxDays} days after the start` });
  return rules;
}

/** The lowest selling price each listing had during the last `days` days (its current price included). */
export async function lowestRecentPrices(db, listingIds, days, now = new Date()) {
  if (!listingIds.length) return new Map();
  const rows = await db.$queryRaw`
    SELECT l.id, LEAST(l."pricePaise", COALESCE((
      SELECT MIN(h."pricePaise") FROM listing_price_history h
       WHERE h."listingId" = l.id AND h."changedAt" >= ${new Date(now.getTime() - days * DAY)}
    ), l."pricePaise"), COALESCE((
      -- The price in force at the start of the window counts too.
      SELECT h."pricePaise" FROM listing_price_history h
       WHERE h."listingId" = l.id AND h."changedAt" < ${new Date(now.getTime() - days * DAY)} ORDER BY h."changedAt" DESC LIMIT 1
    ), l."pricePaise"))::bigint AS lowest
    FROM seller_listings l WHERE l.id = ANY(${listingIds}::uuid[])`;
  return new Map(rows.map((r) => [r.id, Number(r.lowest)]));
}

/**
 * Checks that products can take part in a deal running startsAt–endsAt at discountBps. Every problem is collected, so
 * the seller sees them all at once (fields.listings: [{ listingId, name, message }]). Returns the listings.
 */
export async function checkDealProducts(db, { listingIds, storeId, startsAt, endsAt, discountBps, excludePromotionId = null, now = new Date() }) {
  const ids = [...new Set(listingIds)];
  if (!ids.length) throw new DomainError('Choose at least one product', 400, { listingIds: 'Choose at least one product' });
  const rules = await getSetting(db, 'deals');
  const rows = await db.sellerListing.findMany({
    where: { id: { in: ids } },
    include: { store: { select: { id: true, status: true } }, inventory: true, variant: { select: { label: true, product: { select: { name: true, status: true } } } } },
  });
  const lowest = await lowestRecentPrices(db, ids, rules.priceLookbackDays, now);
  const clashes = await db.promotionItem.findMany({
    where: {
      listingId: { in: ids }, status: { in: ['PENDING', 'APPROVED'] },
      promotion: { ...openDealWhere(now), startsAt: { lt: new Date(endsAt) }, endsAt: { gt: new Date(startsAt) }, ...(excludePromotionId ? { id: { not: excludePromotionId } } : {}) },
    },
    include: { promotion: { select: { name: true, startsAt: true, endsAt: true } } },
  });
  const problems = [];
  for (const id of ids) {
    const l = rows.find((r) => r.id === id);
    const name = l ? `${l.variant.product.name}${l.variant.label && l.variant.label !== 'Standard' ? ` (${l.variant.label})` : ''}` : 'This product';
    const fail = (message) => problems.push({ listingId: id, name, message });
    if (!l || (storeId && l.storeId !== storeId)) { fail('Not one of your products'); continue; }
    if (l.status !== 'APPROVED' || l.store.status !== 'APPROVED' || l.variant.product.status !== 'APPROVED') { fail('Only live products can be in a deal'); continue; }
    const stock = l.inventory.reduce((s, b) => s + b.onHand - b.reserved, 0);
    if (stock < rules.minStock) { fail('Out of stock. Add stock before putting it in a deal.'); continue; }
    const clash = clashes.find((c) => c.listingId === id);
    if (clash) { fail(`Already in “${clash.promotion.name}” (${dateText(clash.promotion.startsAt)} – ${dateText(clash.promotion.endsAt)}). A product can be in one deal at a time.`); continue; }
    const price = toPaise(l.pricePaise);
    const low = lowest.get(id) ?? price;
    if (price > low) { fail(`Its price was ${money(low)} in the last ${rules.priceLookbackDays} days. Deals are measured from the lowest recent price, so lower the price back to ${money(low)} first.`); continue; }
    if (dealSplit(price, discountBps).dealPricePaise < 100) fail('The deal price would be below ₹1');
  }
  if (problems.length) {
    const first = problems[0];
    throw new DomainError(problems.length === 1 ? `${first.name}: ${first.message}` : `${problems.length} products can’t be in this deal. ${first.name}: ${first.message}`, 409, { listings: problems });
  }
  return rows;
}

/**
 * Refuses a higher price or MRP while the product is in a live or scheduled deal (lowering is always fine), so a deal's
 * discount and its "% off MRP" stay honest for its whole run.
 */
export async function assertNoRiseDuringDeal(db, listing, { pricePaise, mrpPaise }, now = new Date()) {
  const rising = (pricePaise != null && pricePaise > toPaise(listing.pricePaise)) || (mrpPaise != null && mrpPaise > toPaise(listing.mrpPaise));
  if (!rising) return;
  const item = await db.promotionItem.findFirst({
    where: { listingId: listing.id, status: { in: ['PENDING', 'APPROVED'] }, promotion: openDealWhere(now) },
    include: { promotion: { select: { name: true, endsAt: true } } },
  });
  if (item) {
    throw new DomainError(`This product is in “${item.promotion.name}” until ${dateText(item.promotion.endsAt)}. Its price and MRP can’t go up until then; lowering them is fine.`, 409, { pricePaise: 'Can’t go up during a deal' });
  }
}

/**
 * What IBazzzar has spent on an event, worked out from the orders themselves: the share on units that are still sold
 * (not cancelled, not returned). The nightly check compares it with the running total kept at checkout.
 */
export async function supportFromOrders(db, promotionId) {
  const [row] = await db.$queryRaw`
    SELECT COALESCE(SUM(
      oi."dealSupportPaise" / oi.quantity * (oi.quantity - COALESCE((
        SELECT SUM(ri.quantity) FROM return_items ri JOIN returns r ON r.id = ri."returnId"
         WHERE ri."orderItemId" = oi.id AND r.status IN ('RECEIVED', 'REFUNDED')), 0))
    ), 0)::bigint AS spent,
    COALESCE(SUM(oi."dealDiscountPaise"), 0)::bigint AS discount,
    COUNT(DISTINCT oi."orderId")::int AS orders, COALESCE(SUM(oi.quantity), 0)::int AS units
    FROM order_items oi JOIN seller_orders so ON so.id = oi."sellerOrderId" JOIN orders o ON o.id = oi."orderId"
    WHERE oi."promotionId" = ${promotionId}::uuid AND so.status <> 'CANCELLED' AND o.status <> 'CANCELLED'`;
  return { spentPaise: Number(row.spent), discountPaise: Number(row.discount), orders: row.orders, units: row.units };
}
