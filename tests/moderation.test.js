// Moderation, end to end: a seller's new product and another seller's offer wait in the Admin's queue; approve,
// request changes and reject each do what they say; the seller sees the note, fixes it and it comes back for review;
// a decision can't be made twice; bulk actions; and the storefront only ever shows what was approved.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext } from './setup/context.js';

let ctx;
let admin;
let sellerA;
let sellerB;
const upload = async (agent) => {
  const sharp = (await import('sharp')).default;
  const png = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#2b6' } }).png().toBuffer();
  const res = await agent.raw.post('/api/seller/media').set('Origin', ctx.config.origin).set('Content-Type', 'image/png').send(png);
  expect(res.status).toBe(201);
  return res.body.media.url;
};
const product = async (seller, name, sku) => {
  const res = await seller.agent.post('/api/seller/products').send({ name, brand: 'Lumen', category: 'Home & Living', description: `${name}: solid brass with a linen shade and warm light.`, images: [await upload(seller.agent)], sku, pricePaise: 118000, mrpPaise: 150000, stock: 10 });
  expect(res.status).toBe(201);
  return res.body;
};
const queue = async () => (await admin.agent.get('/api/admin/moderation')).body;
const decide = (kind, id, decision, note) => admin.agent.post(`/api/admin/moderation/${kind}/${id}`).send({ decision, ...(note ? { note } : {}) });
const onSite = async (productId) => {
  const p = await ctx.prisma.catalogProduct.findUnique({ where: { id: productId } });
  return (await ctx.agent().get(`/api/products/${p.slug}`)).status === 200;
};
const notes = async (seller) => (await ctx.prisma.notification.findMany({ where: { userId: seller.user.id }, orderBy: { createdAt: 'asc' } })).map((n) => `${n.title}: ${n.body}`);

beforeAll(async () => {
  ctx = await createContext({ demo: false });
  sellerA = await ctx.register('seller', { storeName: 'Alpha Goods' });
  sellerB = await ctx.register('seller', { storeName: 'Beta Supplies' });
  await ctx.approveAll();
  admin = await ctx.admin();
});
afterAll(async () => { await ctx?.close(); });

describe('Moderation', () => {
  it('a new product waits in the queue, off the site, until approved; then it is live and the seller is told', async () => {
    const p = await product(sellerA, 'Brass table lamp', 'LAMP-1');
    expect(await onSite(p.productId)).toBe(false);
    const q = await queue();
    expect(q.products.map((x) => x.id)).toEqual([p.productId]);
    expect(q.products[0].listings[0]).toMatchObject({ seller: 'Alpha Goods', sku: 'LAMP-1', pricePaise: 118000, mrpPaise: 150000 });
    expect((await decide('product', p.productId, 'APPROVED')).status).toBe(200);
    expect(await onSite(p.productId)).toBe(true);
    expect((await queue()).products).toHaveLength(0);
    expect(await notes(sellerA)).toContain('Product approved: Brass table lamp is now live.');
    // Deciding it again (a second reviewer, a double click) is refused.
    expect((await decide('product', p.productId, 'REJECTED', 'Too late')).status).toBe(409);
    expect(await onSite(p.productId)).toBe(true);
  });

  it('changes requested: the note reaches the seller, the product leaves the queue, and fixing it sends it back', async () => {
    const p = await product(sellerA, 'Copper desk lamp', 'LAMP-2');
    expect((await decide('product', p.productId, 'CHANGES_REQUESTED')).status).toBe(400); // a note is required
    expect((await decide('product', p.productId, 'CHANGES_REQUESTED', 'Use a photo of the lamp on a plain background')).status).toBe(200);
    expect((await queue()).products).toHaveLength(0); // waiting for the seller, not the Admin
    expect(await onSite(p.productId)).toBe(false);
    expect(await notes(sellerA)).toContain('Changes requested: Copper desk lamp: Use a photo of the lamp on a plain background');
    // The seller sees the note on the listing and on the edit form.
    const mine = (await sellerA.agent.get('/api/seller/products')).body.listings.find((l) => l.id === p.listingId);
    expect(mine).toMatchObject({ status: 'CHANGES_REQUESTED', productStatus: 'CHANGES_REQUESTED', moderationNote: 'Use a photo of the lamp on a plain background', ownsProduct: true });
    const form = (await sellerA.agent.get(`/api/seller/products/${p.productId}`)).body.product;
    expect(form).toMatchObject({ name: 'Copper desk lamp', status: 'CHANGES_REQUESTED', moderationNote: 'Use a photo of the lamp on a plain background' });
    expect(form.images).toHaveLength(1);
    // Another store can't read or edit it.
    expect((await sellerB.agent.get(`/api/seller/products/${p.productId}`)).status).toBe(404);
    expect((await sellerB.agent.patch(`/api/seller/products/${p.productId}`).send({ name: 'Hijacked lamp' })).status).toBe(404);
    // The seller fixes the photo: product and offer are back in the queue, the old note is gone.
    const fixed = await sellerA.agent.patch(`/api/seller/products/${p.productId}`).send({ images: [await upload(sellerA.agent)] });
    expect(fixed.body).toEqual({ ok: true, status: 'PENDING' });
    const q = await queue();
    expect(q.products.map((x) => x.id)).toEqual([p.productId]);
    const listing = await ctx.prisma.sellerListing.findUnique({ where: { id: p.listingId } });
    expect(listing).toMatchObject({ status: 'PENDING', moderationNote: null });
    expect((await decide('product', p.productId, 'APPROVED')).status).toBe(200);
    expect(await onSite(p.productId)).toBe(true);
    expect((await ctx.prisma.sellerListing.findUnique({ where: { id: p.listingId } })).status).toBe('APPROVED');
  });

  it('changes requested on the price only: fixing the price resubmits the product', async () => {
    const p = await product(sellerA, 'Iron floor lamp', 'LAMP-3');
    expect((await decide('product', p.productId, 'CHANGES_REQUESTED', 'The MRP looks inflated')).status).toBe(200);
    expect((await sellerA.agent.patch(`/api/seller/listings/${p.listingId}`).send({ mrpPaise: 125000 })).status).toBe(200);
    const q = await queue();
    expect(q.products.map((x) => x.id)).toEqual([p.productId]);
    expect(q.products[0].listings[0].mrpPaise).toBe(125000);
  });

  it('rejected: final, off the site, the seller is told why and cannot edit it back into the queue', async () => {
    const p = await product(sellerA, 'Plastic lamp copy', 'LAMP-4');
    expect((await decide('product', p.productId, 'REJECTED', 'Photos are copied from another brand')).status).toBe(200);
    expect(await onSite(p.productId)).toBe(false);
    expect(await notes(sellerA)).toContain('Product rejected: Plastic lamp copy: Photos are copied from another brand');
    expect((await ctx.prisma.sellerListing.findUnique({ where: { id: p.listingId } })).status).toBe('REJECTED');
    const edit = await sellerA.agent.patch(`/api/seller/products/${p.productId}`).send({ name: 'Plastic lamp, honest' });
    expect(edit.status).toBe(409);
    expect((await queue()).products.map((x) => x.id)).not.toContain(p.productId);
    expect((await decide('product', p.productId, 'APPROVED')).status).toBe(409);
  });

  it('an offer on an existing product: queued, approved onto the product page; changes requested and fixed come back', async () => {
    const live = await ctx.prisma.catalogProduct.findFirst({ where: { name: 'Brass table lamp' }, include: { variants: true } });
    const offer = await sellerB.agent.post('/api/seller/offers').send({ variantId: live.variants[0].id, sku: 'B-LAMP', pricePaise: 115000, mrpPaise: 150000, stock: 4 });
    expect(offer.status).toBe(201);
    expect(offer.body.status).toBe('PENDING');
    const q = await queue();
    expect(q.offers.map((o) => o.id)).toEqual([offer.body.listingId]);
    expect(q.offers[0]).toMatchObject({ seller: 'Beta Supplies', sku: 'B-LAMP', pricePaise: 115000, stock: 4 });
    // Not on the product page yet.
    const sellersOnPage = async () => (await ctx.agent().get(`/api/products/${live.slug}`)).body.offers;
    expect(JSON.stringify(await sellersOnPage())).not.toContain('Beta Supplies');

    expect((await decide('listing', offer.body.listingId, 'CHANGES_REQUESTED', 'Price is below cost; please confirm')).status).toBe(200);
    expect((await queue()).offers).toHaveLength(0);
    expect(await notes(sellerB)).toContain('Offer needs attention: Brass table lamp (Standard): Price is below cost; please confirm');
    // The seller fixes the price: the offer is back in the queue without the old note.
    expect((await sellerB.agent.patch(`/api/seller/listings/${offer.body.listingId}`).send({ pricePaise: 117000 })).status).toBe(200);
    expect((await queue()).offers.map((o) => o.id)).toEqual([offer.body.listingId]);
    expect((await ctx.prisma.sellerListing.findUnique({ where: { id: offer.body.listingId } })).moderationNote).toBeNull();
    expect((await decide('listing', offer.body.listingId, 'APPROVED')).status).toBe(200);
    expect(JSON.stringify(await sellersOnPage())).toContain('Beta Supplies');
    expect((await decide('listing', offer.body.listingId, 'APPROVED')).status).toBe(409);
  });

  it('an offer on a product still in review cannot be approved ahead of it', async () => {
    const p = await product(sellerA, 'Glass pendant lamp', 'LAMP-5');
    expect((await decide('listing', p.listingId, 'APPROVED')).status).toBe(409);
    expect(await onSite(p.productId)).toBe(false);
    expect((await decide('product', p.productId, 'REJECTED', 'Duplicate of an existing product')).status).toBe(200);
  });

  it('bulk: approve several, a reason is required to send back or reject, and already-decided ones are skipped', async () => {
    const a = await product(sellerB, 'Bulk lamp one', 'BULK-1');
    const b = await product(sellerB, 'Bulk lamp two', 'BULK-2');
    const c = await product(sellerB, 'Bulk lamp three', 'BULK-3');
    expect((await admin.agent.post('/api/admin/moderation/bulk').send({ kind: 'product', ids: [a.productId, b.productId], action: 'reject' })).status).toBe(400);
    const approved = await admin.agent.post('/api/admin/moderation/bulk').send({ kind: 'product', ids: [a.productId, b.productId], action: 'approve' });
    expect(approved.body).toMatchObject({ done: 2, skipped: [] });
    const again = await admin.agent.post('/api/admin/moderation/bulk').send({ kind: 'product', ids: [a.productId, c.productId], action: 'changes', reason: 'Add the bulb wattage' });
    expect(again.body.done).toBe(1);
    expect(again.body.skipped).toEqual([{ id: a.productId, reason: 'This product was already approved' }]);
    expect(await onSite(a.productId)).toBe(true);
    expect(await onSite(b.productId)).toBe(true);
    expect((await ctx.prisma.catalogProduct.findUnique({ where: { id: c.productId } })).status).toBe('CHANGES_REQUESTED');
  });

  it('only staff with the catalogue permission can moderate', async () => {
    const p = await product(sellerA, 'Permission lamp', 'LAMP-6');
    expect((await sellerA.agent.get('/api/admin/moderation')).status).toBe(403);
    expect((await sellerA.agent.post(`/api/admin/moderation/product/${p.productId}`).send({ decision: 'APPROVED' })).status).toBe(403);
    const support = await ctx.staff('SUPPORT');
    expect((await support.agent.post(`/api/admin/moderation/product/${p.productId}`).send({ decision: 'APPROVED' })).status).toBe(403);
    expect(await onSite(p.productId)).toBe(false);
    // Every decision is in the audit log.
    const actions = (await ctx.prisma.auditLog.findMany({ where: { action: { startsWith: 'moderation.' } } })).map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['moderation.product.approved', 'moderation.product.changes_requested', 'moderation.product.rejected', 'moderation.listing.approved', 'moderation.listing.changes_requested']));
  });
});
