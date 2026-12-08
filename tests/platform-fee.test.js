// IBazzzar's platform fee: a per-order fee set in Admin → Settings → Platform fee (₹15 by default).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, address, key } from './setup/context.js';
import { gstSplit, SERVICE_GST_BPS } from '../packages/shared/src/index.js';
import { DEFAULTS } from '../apps/api/src/services/settings.js';

let ctx;
let admin;
let lamp;
let headphones;

const setFees = (patch) => admin.agent.put('/api/admin/settings/fees').send(patch);
const quote = (items, extra = {}) => ctx.agent().post('/api/cart/quote').send({ items, state: 'Maharashtra', pincode: '411002', ...extra });
async function paidOrder(buyer, items) {
  const res = await buyer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items, address, paymentMethod: 'ONLINE' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect((await buyer.agent.post(`/api/orders/${res.body.order.id}/demo-payment`).send({})).status).toBe(200);
  return res.body.order;
}
const refunded = async (orderId) => (await ctx.prisma.refund.findMany({ where: { orderId } })).reduce((s, r) => s + Number(r.amountPaise), 0);

beforeAll(async () => {
  ctx = await createContext({ platformFeePaise: 1500 });
  admin = await ctx.admin();
  lamp = await ctx.listing('arc-desk-lamp');
  headphones = await ctx.listing('aura-wireless-headphones');
  await ctx.prisma.inventoryBalance.updateMany({ where: { listingId: { in: [lamp.id, headphones.id] } }, data: { onHand: 500 } });
});
afterAll(async () => { await ctx?.close(); });

describe('Platform fee', () => {
  it('is ₹15 by default', () => {
    expect(DEFAULTS.fees).toMatchObject({ platformFeeEnabled: true, platformFeePaise: 1500, chargeBusinessOrders: false, refundOnFullCancellation: true });
  });

  it('is added once per order (not per seller), with its GST, and shown with its explanation', async () => {
    const one = (await quote([{ listingId: lamp.id, quantity: 1 }])).body.quote;
    const two = (await quote([{ listingId: lamp.id, quantity: 1 }, { listingId: headphones.id, quantity: 1 }])).body.quote;
    for (const q of [one, two]) {
      expect(q.platformFeePaise).toBe(1500);
      expect(q.totalPaise).toBe(q.subtotalPaise - q.discountPaise + q.shippingPaise + 1500);
      expect(q.platformFee).toMatchObject({ paise: 1500, refundedOnCancellation: true });
      expect(q.platformFee.note.length).toBeGreaterThan(10);
    }
    await setFees({ platformFeeEnabled: false });
    const without = (await quote([{ listingId: lamp.id, quantity: 1 }])).body.quote;
    await setFees({ platformFeeEnabled: true });
    expect(without.platformFeePaise).toBe(0);
    expect(one.taxPaise - without.taxPaise).toBe(gstSplit(1500, SERVICE_GST_BPS, false).taxPaise);
  });

  it('is kept on the order; changing it later affects only new orders', async () => {
    const buyer = await ctx.register();
    const order = await paidOrder(buyer, [{ listingId: lamp.id, quantity: 1 }]);
    expect(order.platformFeePaise).toBe(1500);
    expect((await setFees({ platformFeePaise: 2500 })).status).toBe(200);
    expect((await quote([{ listingId: lamp.id, quantity: 1 }])).body.quote.platformFeePaise).toBe(2500);
    const view = (await buyer.agent.get(`/api/orders/${order.id}`)).body.order;
    expect(view).toMatchObject({ platformFeePaise: 1500, totalPaise: order.totalPaise });
    await setFees({ platformFeePaise: 1500 });
  });

  it('a shopper whose page shows the old fee is asked to review the new total', async () => {
    const buyer = await ctx.register();
    const shown = (await quote([{ listingId: lamp.id, quantity: 1 }])).body.quote;
    await setFees({ platformFeePaise: 2000 });
    const res = await buyer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId: lamp.id, quantity: 1 }], address, paymentMethod: 'ONLINE', expectedTotalPaise: shown.totalPaise });
    await setFees({ platformFeePaise: 1500 });
    expect(res.status).toBe(409);
  });

  it('business orders are charged only if finance chooses so', async () => {
    const items = [{ listingId: lamp.id, quantity: Math.max(lamp.moq, 1) }];
    expect((await quote(items, { mode: 'BUSINESS' })).body.quote.platformFeePaise).toBe(0);
    await setFees({ chargeBusinessOrders: true });
    expect((await quote(items, { mode: 'BUSINESS' })).body.quote.platformFeePaise).toBe(1500);
    await setFees({ chargeBusinessOrders: false });
  });

  it('is refunded when the whole paid order is cancelled, and not when finance turns that off', async () => {
    const buyer = await ctx.register();
    const order = await paidOrder(buyer, [{ listingId: lamp.id, quantity: 1 }, { listingId: headphones.id, quantity: 1 }]);
    expect((await buyer.agent.post(`/api/orders/${order.id}/cancel`).send({})).status).toBe(200);
    expect(await refunded(order.id)).toBe(order.totalPaise);
    const reasons = (await ctx.prisma.refund.findMany({ where: { orderId: order.id } })).map((r) => r.reason);
    expect(reasons.filter((r) => r.includes('platform fee'))).toHaveLength(1);

    await setFees({ refundOnFullCancellation: false });
    const second = await paidOrder(buyer, [{ listingId: lamp.id, quantity: 1 }]);
    await buyer.agent.post(`/api/orders/${second.id}/cancel`).send({});
    await setFees({ refundOnFullCancellation: true });
    expect(await refunded(second.id)).toBe(second.totalPaise - 1500);
  });

  it('a parcel cancelled while the rest goes ahead keeps the fee; cancelling the last parcel refunds it', async () => {
    const buyer = await ctx.register();
    const order = await paidOrder(buyer, [{ listingId: lamp.id, quantity: 1 }, { listingId: headphones.id, quantity: 1 }]);
    const [first, second] = order.parcels;
    const cancel = (p) => admin.agent.post(`/api/admin/orders/${order.id}/parcels/${p.id}/cancel`).send({ reason: 'Seller cannot fulfil this parcel' });
    expect((await cancel(first)).status).toBe(200);
    expect(await refunded(order.id)).toBe(first.totalPaise);
    expect((await cancel(second)).status).toBe(200);
    expect(await refunded(order.id)).toBe(first.totalPaise + second.totalPaise + 1500);
  });

  it('when the last two parcels are cancelled at the same moment, the fee is refunded exactly once', async () => {
    for (let round = 0; round < 3; round++) {
      const buyer = await ctx.register();
      const order = await paidOrder(buyer, [{ listingId: lamp.id, quantity: 1 }, { listingId: headphones.id, quantity: 1 }]);
      const results = await Promise.all(order.parcels.map((p) => admin.agent.post(`/api/admin/orders/${order.id}/parcels/${p.id}/cancel`).send({ reason: 'Both sellers cancelled together' })));
      expect(results.map((r) => r.status), JSON.stringify(results.map((r) => r.body))).toEqual([200, 200]);
      expect(await refunded(order.id)).toBe(order.totalPaise);
    }
  });

  it('is never part of a seller’s earnings, and finance sees it as IBazzzar revenue', async () => {
    const before = (await admin.agent.get('/api/admin/finance')).body.platformFees;
    const buyer = await ctx.register();
    const order = await paidOrder(buyer, [{ listingId: lamp.id, quantity: 1 }]);
    await ctx.prisma.order.update({ where: { id: order.id }, data: { demo: false } }); // count it as a real order
    const after = (await admin.agent.get('/api/admin/finance')).body.platformFees;
    expect(after.earnedPaise - before.earnedPaise).toBe(1500);
    expect(after.orders - before.orders).toBe(1);
    const sellerTotal = order.parcels.reduce((s, p) => s + p.totalPaise, 0);
    expect(order.totalPaise - sellerTotal).toBe(1500);
  });

  it('only finance can change it, within limits', async () => {
    const shopper = await ctx.register();
    expect([401, 403]).toContain((await shopper.agent.put('/api/admin/settings/fees').send({ platformFeePaise: 0 })).status);
    expect((await setFees({ platformFeePaise: 100_001 })).status).toBe(400);
    expect((await setFees({ platformFeePaise: -1 })).status).toBe(400);
    expect((await setFees({ platformFeeNote: 'short' })).status).toBe(400);
    const saved = await setFees({ platformFeePaise: 1500, platformFeeNote: 'Helps us run secure payments and support.' });
    expect(saved.body.fees).toMatchObject({ platformFeePaise: 1500, platformFeeNote: 'Helps us run secure payments and support.' });
    const audit = await ctx.prisma.auditLog.findFirst({ where: { action: 'settings.fees-updated' }, orderBy: { createdAt: 'desc' } });
    expect(audit).toBeTruthy();
  });
});
