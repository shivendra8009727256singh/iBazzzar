// Seller-run flash deals and IBazzzar sale events, end to end and to the paisa:
// - a seller's own deal: the seller funds the whole discount;
// - an IBazzzar event: the discount is split as agreed, IBazzzar's share is paid to the seller on top and comes out of
//   the event budget, which is never overspent (not even by two shoppers at the same moment);
// - cancellations and returns give back exactly what was booked; the nightly check finds any difference;
// - the honesty rules: one deal per product, no price rise just before or during a deal, sellers must agree to join.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, address, key } from './setup/context.js';
import { runDueJobs } from '../apps/api/src/services/jobs.js';
import { builtInRole } from '../apps/api/src/services/store-roles.js';

let ctx;
let admin;
let seller; // owner of "Deal Goods"
let other; // a second seller
let staffMember; // seller staff (not owner)
let A; let B; let C; // listings of `seller`: ₹1,000 each, MRP ₹1,500
let X; // listing of `other`
const PRICE = 100000;
const iso = (ms) => new Date(Date.now() + ms).toISOString();
const HOUR = 3_600_000;
const n = (v) => Number(v);

async function product(owner, sku, { price = PRICE, stock = 50 } = {}) {
  const sharp = (await import('sharp')).default;
  const png = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#b52' } }).png().toBuffer();
  const up = await owner.agent.raw.post('/api/seller/media').set('Origin', ctx.config.origin).set('Content-Type', 'image/png').send(png);
  const res = await owner.agent.post('/api/seller/products').send({ name: `Deal test ${sku}`, brand: 'Lumen', category: 'Home & Living', description: 'A sturdy product used to test flash deals end to end.', images: [up.body.media.url], sku, pricePaise: price, mrpPaise: 150000, stock, moq: 1 });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const listing = await ctx.prisma.sellerListing.update({ where: { id: res.body.listingId }, data: { status: 'APPROVED' }, include: { variant: true } });
  await ctx.prisma.catalogProduct.update({ where: { id: listing.variant.catalogProductId }, data: { status: 'APPROVED' } });
  return listing.id;
}
const quote = async (items, extra = {}) => {
  const res = await ctx.agent().post('/api/cart/quote').send({ items, ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.quote;
};
const createDeal = (who, body) => who.agent.post('/api/seller/deals').send({ name: 'Weekend deal', description: 'Test', discountBps: 2000, startsAt: iso(-60_000), endsAt: iso(48 * HOUR), ...body });
async function buy(listingId, quantity, extra = {}) {
  const buyer = await ctx.register();
  const res = await buyer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId, quantity }], address, paymentMethod: 'ONLINE', ...extra });
  if (res.status === 201) await buyer.agent.post(`/api/orders/${res.body.order.id}/demo-payment`).send({});
  return { buyer, res };
}
async function deliver(owner, orderId) {
  const parcel = (await ctx.prisma.sellerOrder.findFirst({ where: { orderId } })).id;
  await owner.agent.post(`/api/seller/orders/${parcel}/pack`).send({});
  const shipped = await owner.agent.post(`/api/seller/orders/${parcel}/ship`).send({ mode: 'SANDBOX' });
  const shipment = shipped.body.order.shipments[0].id;
  for (const status of ['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED']) await owner.agent.post(`/api/seller/shipments/${shipment}/events`).send({ status, location: 'Pune' });
  return parcel;
}
const ledger = async (sellerOrderId) => (await ctx.prisma.settlementEntry.findMany({ where: { sellerOrderId }, orderBy: { createdAt: 'asc' } })).map((e) => ({ kind: e.kind, amount: n(e.amountPaise), note: e.note }));
const committed = async (id) => n((await ctx.prisma.promotion.findUnique({ where: { id } })).committedPaise);

beforeAll(async () => {
  ctx = await createContext({ demo: false });
  admin = await ctx.admin();
  seller = await ctx.register('seller', { storeName: 'Deal Goods' });
  other = await ctx.register('seller', { storeName: 'Other Goods' });
  await ctx.approveAll();
  A = await product(seller, 'DA'); B = await product(seller, 'DB'); C = await product(seller, 'DC');
  X = await product(other, 'DX');
  // A staff member of the seller's store (not the owner).
  staffMember = await ctx.register();
  const store = await ctx.prisma.sellerStore.findFirst({ where: { name: 'Deal Goods' } });
  // A packer: their role doesn't include deals.
  const packer = await builtInRole(ctx.prisma, store.id, 'ORDERS');
  await ctx.prisma.sellerMember.create({ data: { storeId: store.id, userId: staffMember.user.id, role: 'STAFF', storeRoleId: packer.id } });
});
afterAll(async () => { await ctx?.close(); });

describe('A seller’s own deal', () => {
  let deal;
  it('only roles allowed to run deals can create one; it goes live at its start time', async () => {
    expect((await createDeal(staffMember, { listingIds: [A] })).status).toBe(403);
    const res = await createDeal(seller, { listingIds: [A] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    deal = res.body.deal;
    expect(deal.state).toBe('LIVE');
    const q = await quote([{ listingId: A, quantity: 2 }]);
    expect(q.lines[0]).toMatchObject({ unitPaise: 80000, priceSource: 'DEAL', promotionId: deal.id, couponEligible: true });
  });

  it('the seller funds the whole discount: earnings and commission are on the deal price', async () => {
    const { res } = await buy(A, 2);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const item = await ctx.prisma.orderItem.findFirst({ where: { orderId: res.body.order.id } });
    expect([n(item.unitPaise), n(item.dealDiscountPaise), n(item.dealSupportPaise), item.promotionId]).toEqual([80000, 40000, 0, deal.id]);
    const parcel = await deliver(seller, res.body.order.id);
    const entries = await ledger(parcel);
    expect(entries.filter((e) => e.kind === 'SALE').map((e) => e.amount)).toEqual([160000]);
    expect(entries.find((e) => e.kind === 'COMMISSION').amount).toBe(-16000); // 10% of ₹1,600
  });

  it('refuses unfair or impossible deals, with every reason', async () => {
    expect((await createDeal(seller, { listingIds: [B], discountBps: 500 })).status).toBe(400); // under 10%
    expect((await createDeal(seller, { listingIds: [B], startsAt: iso(HOUR), endsAt: iso(9 * 24 * HOUR) })).status).toBe(400); // over 7 days
    expect((await createDeal(seller, { listingIds: [B], startsAt: iso(-3 * HOUR), endsAt: iso(HOUR) })).status).toBe(400); // started in the past
    expect((await createDeal(seller, { listingIds: [X] })).status).toBe(409); // someone else's product
    const clash = await createDeal(seller, { listingIds: [A, B] }); // A is already in a deal
    expect(clash.status).toBe(409);
    expect(clash.body.fields.listings.map((l) => l.listingId)).toEqual([A]);
    expect(clash.body.error).toMatch(/one deal at a time/);
  });

  it('a price raised in the last 30 days can’t be “discounted”; lowering it back makes the deal possible', async () => {
    expect((await seller.agent.patch(`/api/seller/listings/${B}`).send({ pricePaise: 130000 })).status).toBe(200);
    const res = await createDeal(seller, { listingIds: [B] });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/₹1,000/);
    expect((await seller.agent.patch(`/api/seller/listings/${B}`).send({ pricePaise: PRICE })).status).toBe(200);
    const ok = await createDeal(seller, { listingIds: [B], startsAt: iso(2 * HOUR), endsAt: iso(5 * HOUR), name: 'Later deal' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.deal.state).toBe('SCHEDULED');
    expect((await quote([{ listingId: B, quantity: 1 }])).lines[0].unitPaise).toBe(PRICE); // not started yet
  });

  it('during a deal the price and MRP can’t go up (lowering is fine)', async () => {
    const up = await seller.agent.patch(`/api/seller/listings/${A}`).send({ pricePaise: 110000 });
    expect(up.status).toBe(409);
    expect(up.body.error).toMatch(/can’t go up/);
    expect((await seller.agent.patch(`/api/seller/listings/${A}`).send({ mrpPaise: 160000 })).status).toBe(409);
    expect((await admin.agent.patch(`/api/admin/listings/${A}`).send({ pricePaise: 120000, reason: 'Testing a rise during a deal' })).status).toBe(409);
    expect((await seller.agent.patch(`/api/seller/listings/${A}`).send({ pricePaise: 99000 })).status).toBe(200);
    expect((await seller.agent.patch(`/api/seller/listings/${A}`).send({ pricePaise: PRICE })).status).toBe(409); // back up = a rise
  });

  it('the seller can end it early; staff can stop one with a reason the seller sees', async () => {
    const list = (await seller.agent.get('/api/seller/deals')).body;
    const later = list.deals.find((d) => d.name === 'Later deal');
    expect((await seller.agent.post(`/api/seller/deals/${later.id}/end`).send({})).body.removed).toBe(true);
    expect((await admin.agent.post(`/api/admin/promotions/${deal.id}/stop`).send({ reason: 'Misleading product title during the deal.' })).status).toBe(200);
    expect((await quote([{ listingId: A, quantity: 1 }])).lines[0]).toMatchObject({ unitPaise: 99000, priceSource: 'LIST' });
    const store = await ctx.prisma.sellerStore.findFirst({ where: { name: 'Deal Goods' } });
    const owner = await ctx.prisma.sellerMember.findFirst({ where: { storeId: store.id, role: 'OWNER' } });
    expect(await ctx.prisma.notification.findFirst({ where: { userId: owner.userId, body: { contains: 'Misleading' } } })).toBeTruthy();
    // Staff can't change a seller's own terms.
    expect((await admin.agent.patch(`/api/admin/promotions/${deal.id}`).send({ discountBps: 5000 })).status).toBe(409);
  });
});

describe('An IBazzzar sale event with a shared discount', () => {
  let event;
  it('staff create it with IBazzzar’s share and a budget; sellers ask to join; nothing changes until approved', async () => {
    expect((await admin.agent.post('/api/admin/promotions').send({ name: 'Festive Sale', description: 'IBazzzar festive sale', discountBps: 4000, startsAt: iso(-60_000), endsAt: iso(48 * HOUR), platformShareBps: 4000 })).status).toBe(400); // budget needed
    const res = await admin.agent.post('/api/admin/promotions').send({ name: 'Festive Sale', description: 'IBazzzar festive sale', discountBps: 4000, startsAt: iso(-60_000), endsAt: iso(48 * HOUR), platformShareBps: 4000, budgetPaise: 48000, allowCoupons: false });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    event = res.body.promotion;
    const offered = (await seller.agent.get('/api/seller/deals')).body.events.find((e) => e.id === event.id);
    expect(offered).toMatchObject({ sellerShareBps: 6000, platformShareBps: 4000, discountBps: 4000 });

    expect((await seller.agent.post(`/api/seller/events/${event.id}/join`).send({ listingIds: [C] })).status).toBe(201);
    expect((await quote([{ listingId: C, quantity: 1 }])).lines[0].unitPaise).toBe(PRICE); // pending
    // Terms are fixed once a seller has asked to join.
    expect((await admin.agent.patch(`/api/admin/promotions/${event.id}`).send({ platformShareBps: 1000 })).status).toBe(409);
    expect((await admin.agent.post(`/api/admin/promotions/${event.id}/items/${C}`).send({ decision: 'APPROVED' })).status).toBe(200);
    expect((await quote([{ listingId: C, quantity: 1 }])).lines[0]).toMatchObject({ unitPaise: 60000, promotionId: event.id, couponEligible: false });
  });

  it('₹1,000 at 40% off, split 60:40: the shopper pays ₹600, the seller is paid ₹760 less 10% commission', async () => {
    const { res } = await buy(C, 2);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await committed(event.id)).toBe(32000); // ₹160 × 2 of the ₹480 budget
    const item = await ctx.prisma.orderItem.findFirst({ where: { orderId: res.body.order.id } });
    expect([n(item.unitPaise), n(item.totalPaise), n(item.dealDiscountPaise), n(item.dealSupportPaise)]).toEqual([60000, 120000, 80000, 32000]);
    const parcel = await deliver(seller, res.body.order.id);
    const entries = await ledger(parcel);
    expect(entries.filter((e) => e.kind === 'SALE').map((e) => e.amount)).toEqual([120000, 32000]);
    expect(entries.find((e) => e.note?.startsWith('IBazzzar sale support'))).toBeTruthy();
    expect(entries.find((e) => e.kind === 'COMMISSION').amount).toBe(-15200); // 10% of ₹1,520
    const net = entries.reduce((s, e) => s + e.amount, 0) - entries.filter((e) => e.kind === 'SHIPPING_FEE').reduce((s, e) => s + e.amount, 0);
    expect(net).toBe(136800); // ₹684 per unit, as agreed

    // Return one unit, then the other: exactly what was booked comes back, and the budget is free again.
    const order = await ctx.prisma.order.findUnique({ where: { id: res.body.order.id }, include: { items: true } });
    const buyer = await ctx.prisma.user.findUnique({ where: { id: order.userId } });
    const agent = await ctx.login(buyer.email);
    for (const step of [1, 2]) {
      const r = await agent.agent.post(`/api/orders/${order.id}/returns`).send({ parcelId: parcel, reason: 'Did not match the description.', items: [{ orderItemId: order.items[0].id, quantity: 1 }] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      await seller.agent.post(`/api/seller/returns/${r.body.return.id}/decision`).send({ decision: 'APPROVED' });
      expect((await seller.agent.post(`/api/seller/returns/${r.body.return.id}/receive`).send({ restock: true })).status).toBe(200);
      expect(await committed(event.id)).toBe(32000 - 16000 * step);
    }
    const after = await ledger(parcel);
    const goods = after.filter((e) => e.kind !== 'SHIPPING_FEE').reduce((s, e) => s + e.amount, 0);
    expect(goods).toBe(0); // sale, support and commission all reversed, not a paisa left over
  });

  it('never spends past the budget, even when two shoppers check out at the same moment', async () => {
    // Budget ₹480; ₹0 committed now. Each order of 2 units needs ₹320, so only one of two can have the sale price.
    const [one, two] = await Promise.all([buy(C, 2), buy(C, 2)]);
    const statuses = [one.res.status, two.res.status].sort();
    expect(statuses).toEqual([201, 409]);
    expect(await committed(event.id)).toBe(32000);
    // Each seller sees only their own sales in a shared sale.
    const mineNow = (await seller.agent.get('/api/seller/deals')).body.events.find((e) => e.id === event.id);
    const theirs = (await other.agent.get('/api/seller/deals')).body.events.find((e) => e.id === event.id);
    expect(mineNow.sales.orders).toBeGreaterThan(0);
    expect(theirs.sales).toMatchObject({ orders: 0, units: 0, salesPaise: 0 });
    // ₹160 left: one unit still fits, two don't — the quote shows the real price for what doesn't fit.
    expect((await quote([{ listingId: C, quantity: 1 }])).lines[0].unitPaise).toBe(60000);
    expect((await quote([{ listingId: C, quantity: 2 }])).lines[0]).toMatchObject({ unitPaise: PRICE, priceSource: 'LIST', promotionId: null });
    // When what's left can't cover even one unit, no page shows the sale price (only a price the cart can give).
    await ctx.prisma.promotion.update({ where: { id: event.id }, data: { committedPaise: 48000 - 15999 } });
    const slug = (await ctx.prisma.sellerListing.findUnique({ where: { id: C }, include: { variant: { include: { product: true } } } })).variant.product.slug;
    const page = (await ctx.agent().get(`/api/products/${slug}`)).body;
    expect(page.offer.pricePaise).toBe(PRICE);
    expect(page.offer.promotion).toBeNull();
    expect((await ctx.agent().get('/api/deals')).body.live.some((p) => p.listingId === C)).toBe(false);
    expect((await ctx.agent().get('/api/products?deals=true')).body.products.some((p) => p.catalogProductId === page.offer.catalogProductId)).toBe(false);
    await ctx.prisma.promotion.update({ where: { id: event.id }, data: { committedPaise: 32000 } });
    // The database itself refuses going over the budget.
    await expect(ctx.prisma.promotion.update({ where: { id: event.id }, data: { committedPaise: 48001 } })).rejects.toThrow();
  });

  it('cancelling gives IBazzzar’s share back to the budget', async () => {
    const placed = await ctx.prisma.orderItem.findFirst({ where: { promotionId: event.id, sellerOrder: { status: { not: 'CANCELLED' } }, order: { status: 'CONFIRMED' } }, include: { order: true } });
    const buyer = await ctx.prisma.user.findUnique({ where: { id: placed.order.userId } });
    const agent = await ctx.login(buyer.email);
    expect((await agent.agent.post(`/api/orders/${placed.orderId}/cancel`).send({ reason: 'Changed my mind' })).status).toBe(200);
    expect(await committed(event.id)).toBe(0);
  });

  it('coupons don’t apply to sale items in an event that doesn’t allow them', async () => {
    await ctx.prisma.coupon.create({ data: { code: 'EVENTTEST', description: '10% off', kind: 'PERCENT', value: 10, minOrderPaise: 0, mode: 'ANY', startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 86_400_000), active: true, public: false, perUserLimit: 5 } });
    const onlySale = await ctx.agent().post('/api/cart/quote').send({ items: [{ listingId: C, quantity: 1 }], couponCode: 'EVENTTEST' });
    expect(onlySale.status).toBe(409);
    expect(onlySale.body.error).toMatch(/can’t be used on sale items/);
    const mixed = await quote([{ listingId: C, quantity: 1 }, { listingId: B, quantity: 1 }], { couponCode: 'EVENTTEST' });
    expect(mixed.discountPaise).toBe(10000); // 10% of B only
    expect(mixed.lines.find((l) => l.listingId === C).discountPaise).toBe(0);
  });

  it('the event report matches the orders; the nightly check reports any difference', async () => {
    const report = (await admin.agent.get(`/api/admin/promotions/${event.id}`)).body;
    expect(report.money).toMatchObject({ committedPaise: 0, fromOrdersPaise: 0, matches: true, budgetLeftPaise: 48000 });
    expect((await runDueJobs({ prisma: ctx.prisma, mailer: ctx.mailer, force: ['deal-funding-check'] })).ran['deal-funding-check'].mismatches).toEqual([]);
    await ctx.prisma.promotion.update({ where: { id: event.id }, data: { committedPaise: 100 } });
    const check = (await runDueJobs({ prisma: ctx.prisma, mailer: ctx.mailer, force: ['deal-funding-check'] })).ran['deal-funding-check'];
    expect(check.mismatches).toEqual([{ id: event.id, name: 'Festive Sale', committedPaise: 100, fromOrdersPaise: 0 }]);
    expect(await ctx.prisma.notification.findFirst({ where: { title: 'Sale funding needs a look' } })).toBeTruthy();
    await ctx.prisma.promotion.update({ where: { id: event.id }, data: { committedPaise: 0 } });
  });

  it('the budget can’t be cut below what is committed; the end can only come earlier once sellers joined', async () => {
    expect((await admin.agent.patch(`/api/admin/promotions/${event.id}`).send({ endsAt: iso(72 * HOUR) })).status).toBe(409);
    expect((await admin.agent.patch(`/api/admin/promotions/${event.id}`).send({ budgetPaise: 96000 })).status).toBe(200);
  });
});

describe('The Deals page', () => {
  it('a live IBazzzar event takes the banner; otherwise the best deals, one per seller', async () => {
    const page = (await ctx.agent().get('/api/deals')).body;
    expect(page.banner.kind).toBe('EVENT');
    expect(page.banner.event.name).toBe('Festive Sale');
    expect(page.live.some((p) => p.listingId === C)).toBe(true);
    for (const p of page.live) expect(p.score).toBeGreaterThan(0);
    // Every product keeps the rating shape cards read ({ average, count } or null) — the home page renders these too.
    const review = await ctx.prisma.orderItem.findFirst({ where: { listingId: C } });
    await ctx.prisma.review.create({ data: { catalogProductId: review.catalogProductId, orderItemId: review.id, userId: (await ctx.prisma.order.findUnique({ where: { id: review.orderId } })).userId, rating: 4, title: 'Good', body: 'Works well and arrived on time.', authorName: 'Asha', status: 'PUBLISHED' } });
    const again = (await ctx.agent().get('/api/deals')).body;
    for (const p of [...again.live, ...again.deals.flatMap((d) => d.products)]) {
      if (p.rating !== null && p.rating !== undefined) expect(p.rating).toEqual({ average: expect.any(Number), count: expect.any(Number) });
    }
    expect(again.live.find((p) => p.listingId === C)?.rating).toEqual({ average: 4, count: 1 });

    await ctx.prisma.promotion.updateMany({ where: { kind: 'EVENT' }, data: { active: false } });
    for (const [who, listing] of [[seller, B], [other, X]]) {
      // B's earlier "Later deal" was removed, so it's free again.
      expect((await createDeal(who, { listingIds: [listing], name: `Slide ${listing.slice(0, 4)}` })).status).toBe(201);
    }
    await ctx.prisma.inventoryBalance.updateMany({ where: { listingId: { in: [B, X] } }, data: { onHand: 50 } });
    const slides = (await ctx.agent().get('/api/deals')).body.banner;
    expect(slides.kind).toBe('SLIDES');
    expect(new Set(slides.slides.map((s) => s.product.sellerId)).size).toBe(slides.slides.length); // one per seller
    expect(slides.slides.length).toBe(2);
  });

  it('“Notify me” tells the shopper when an upcoming deal starts', async () => {
    // X is in a live deal for the next 48 hours; a later slot is free.
    expect((await createDeal(other, { listingIds: [X], startsAt: iso(24 * HOUR), endsAt: iso(30 * HOUR), name: 'Overlapping deal' })).status).toBe(409);
    const later = await createDeal(other, { listingIds: [X], startsAt: iso(5 * 24 * HOUR), endsAt: iso(6 * 24 * HOUR), name: 'Coming soon deal' });
    expect(later.status, JSON.stringify(later.body)).toBe(201);
    const shopper = await ctx.register();
    expect((await shopper.agent.post(`/api/deals/${later.body.deal.id}/remind`).send({ on: true })).status).toBe(200);
    expect((await shopper.agent.get('/api/deals/reminders')).body.promotionIds).toEqual([later.body.deal.id]);
    await ctx.prisma.promotion.update({ where: { id: later.body.deal.id }, data: { startsAt: new Date(Date.now() - 1000) } });
    await runDueJobs({ prisma: ctx.prisma, mailer: ctx.mailer, force: ['deal-reminders'] });
    expect(await ctx.prisma.notification.findFirst({ where: { userId: shopper.user.id, title: 'Coming soon deal has started' } })).toBeTruthy();
    await runDueJobs({ prisma: ctx.prisma, mailer: ctx.mailer, force: ['deal-reminders'] });
    expect(await ctx.prisma.notification.count({ where: { userId: shopper.user.id, title: 'Coming soon deal has started' } })).toBe(1);
  });
});

describe('Returns refund exactly, and never more than was paid', () => {
  it('a line returned in parts refunds its exact total, not a paisa less', async () => {
    const { res } = await buy(A, 2);
    expect(res.status).toBe(201);
    const parcel = await deliver(seller, res.body.order.id);
    const order = await ctx.prisma.order.findUnique({ where: { id: res.body.order.id }, include: { items: true } });
    // An odd line total (as a coupon share can make it): ₹1,979.99 for 2 units.
    await ctx.prisma.orderItem.update({ where: { id: order.items[0].id }, data: { totalPaise: 197999 } });
    const buyer = await ctx.login((await ctx.prisma.user.findUnique({ where: { id: order.userId } })).email);
    const refunds = [];
    for (let k = 0; k < 2; k++) {
      const r = await buyer.agent.post(`/api/orders/${order.id}/returns`).send({ parcelId: parcel, reason: 'Did not match the description.', items: [{ orderItemId: order.items[0].id, quantity: 1 }] });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      refunds.push(r.body.return.refundPaise);
    }
    expect(refunds).toEqual([98999, 99000]);
    expect(refunds[0] + refunds[1]).toBe(197999);
  });

  it('after a staff refund, a return refunds only what is still owed for the parcel', async () => {
    const { res } = await buy(A, 1);
    const parcel = await deliver(seller, res.body.order.id);
    const so = await ctx.prisma.sellerOrder.findUnique({ where: { id: parcel } });
    expect((await admin.agent.post(`/api/admin/orders/${res.body.order.id}/refund`).send({ parcelId: parcel, amountPaise: 50000, reason: 'Goodwill for a late delivery' })).status).toBe(201);
    const order = await ctx.prisma.order.findUnique({ where: { id: res.body.order.id }, include: { items: true } });
    const buyer = await ctx.login((await ctx.prisma.user.findUnique({ where: { id: order.userId } })).email);
    const r = await buyer.agent.post(`/api/orders/${order.id}/returns`).send({ parcelId: parcel, reason: 'Did not match the description.' });
    await seller.agent.post(`/api/seller/returns/${r.body.return.id}/decision`).send({ decision: 'APPROVED' });
    expect((await seller.agent.post(`/api/seller/returns/${r.body.return.id}/receive`).send({ restock: true })).status).toBe(200);
    const total = (await ctx.prisma.refund.aggregate({ where: { orderId: order.id }, _sum: { amountPaise: true } }))._sum.amountPaise;
    expect(n(total)).toBe(n(so.totalPaise)); // ₹500 goodwill + the rest, never more than the parcel
    // The seller is left with nothing for goods they took back and refunded in full.
    const goods = (await ledger(parcel)).filter((e) => e.kind !== 'SHIPPING_FEE').reduce((t, e) => t + e.amount, 0);
    expect(goods).toBe(0); // the goodwill and the return together take back exactly the sale, not more
  });
});
