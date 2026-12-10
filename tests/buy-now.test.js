// "Buy now" from a product page orders only that item and leaves the cart as it is; checking out from the cart
// orders the cart and takes the ordered items out of it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, address, key } from './setup/context.js';

let ctx;
let A; let B; let C;
beforeAll(async () => {
  ctx = await createContext();
  for (const slug of ['aura-wireless-headphones', 'arc-desk-lamp', 'everyday-canvas-tote']) {
    const l = await ctx.listing(slug);
    await ctx.prisma.sellerListing.update({ where: { id: l.id }, data: { moq: 1, bulkPackUnits: 1, codAllowed: true } });
    await ctx.prisma.sellerStore.update({ where: { id: l.storeId }, data: { codEnabled: true } });
    await ctx.prisma.inventoryBalance.updateMany({ where: { listingId: l.id }, data: { onHand: 100, reserved: 0 } });
  }
  [A, B, C] = await Promise.all(['aura-wireless-headphones', 'arc-desk-lamp', 'everyday-canvas-tote'].map((s) => ctx.listing(s)));
});
afterAll(async () => { await ctx?.close(); });

const cartOf = async (agent) => (await agent.get('/api/cart')).body.cart.items.filter((i) => !i.savedForLater).map((i) => [i.listingId, i.quantity]).sort();

describe('Buy now', () => {
  it('orders only the product being bought; the cart keeps its items (even the same product)', async () => {
    const buyer = await ctx.register();
    for (const [l, q] of [[A, 1], [B, 2]]) expect((await buyer.agent.put('/api/cart/items').send({ listingId: l.id, quantity: q })).status).toBe(200);
    const before = await cartOf(buyer.agent);

    const res = await buyer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId: A.id, quantity: 1 }], address, paymentMethod: 'COD', buyNow: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const items = await ctx.prisma.orderItem.findMany({ where: { orderId: res.body.order.id } });
    expect(items.map((i) => [i.listingId, i.quantity])).toEqual([[A.id, 1]]);
    expect(await cartOf(buyer.agent)).toEqual(before); // A is still in the cart too

    // A product that isn't in the cart at all.
    const other = await buyer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId: C.id, quantity: 3 }], address, paymentMethod: 'COD', buyNow: true });
    expect(other.status).toBe(201);
    expect(await cartOf(buyer.agent)).toEqual(before);
  });

  it('checking out from the cart orders the cart and empties it of what was ordered', async () => {
    const buyer = await ctx.register();
    for (const [l, q] of [[A, 1], [B, 2]]) await buyer.agent.put('/api/cart/items').send({ listingId: l.id, quantity: q });
    const res = await buyer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId: A.id, quantity: 1 }, { listingId: B.id, quantity: 2 }], address, paymentMethod: 'COD' });
    expect(res.status).toBe(201);
    expect(await cartOf(buyer.agent)).toEqual([]);
  });
});
