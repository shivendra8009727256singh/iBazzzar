// IBazzzar's own store, run from the admin console: setup, settings that can all be changed later, products that go live
// without moderation, orders fulfilled from the console with the company's invoice, no commission or payouts, a profit
// report — and the walls between it and ordinary sellers.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import sharp from 'sharp';
import { createContext, address, key } from './setup/context.js';

const GSTIN = '27AABCU9603R1ZN'; // Maharashtra (valid check digit)
const pickup = { line1: 'Plot 7, MIDC Bhosari', city: 'Pune', state: 'Maharashtra', pincode: '411026' };
const setupBody = {
  name: 'Instamart Sell', description: 'Everyday essentials sold and shipped by IBazzzar itself.', legalName: 'Opas Bizz Private Limited',
  businessType: 'PRIVATE_LIMITED', gstRegistered: false, contactPhone: '9876501234', pickupAddress: pickup, warehouseName: 'Opas bizz',
  primaryCategory: 'Home & Living', codEnabled: true, handlingDays: 1, open: true,
};

let ctx;
let admin;
let listingId;
let productSlug;
beforeAll(async () => {
  ctx = await createContext({ demo: false });
  admin = await ctx.admin();
});
afterAll(async () => { await ctx?.close(); });

const store = () => ctx.prisma.sellerStore.findUnique({ where: { platformStore: true }, include: { warehouses: true } });
async function photo(agent) {
  const png = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#c49a3c' } }).png().toBuffer();
  const res = await agent.raw.post('/api/admin/store/media').set('Origin', ctx.config.origin).set('Content-Type', 'image/png').send(png);
  expect(res.status).toBe(201);
  return res.body.media.url;
}

describe('setting up the store', () => {
  it('needs the store permission; the Admin sets it up once, with no GSTIN yet', async () => {
    const ops = await ctx.staff('OPERATIONS');
    expect((await ops.agent.get('/api/admin/own-store')).status).toBe(403);
    expect((await ops.agent.post('/api/admin/own-store/setup').send(setupBody)).status).toBe(403);
    const before = await admin.agent.get('/api/admin/own-store');
    expect(before.body.store).toBeNull();
    expect(before.body.categories).toContain('Home & Living');
    // Store routes answer "set it up first" until then.
    expect((await admin.agent.get('/api/admin/store/products')).body.fields).toEqual({ store: 'not-set-up' });

    const res = await admin.agent.post('/api/admin/own-store/setup').send(setupBody);
    expect(res.status).toBe(201);
    const s = await store();
    expect(s).toMatchObject({ name: 'Instamart Sell', status: 'APPROVED', platformStore: true, commissionBps: 0, gstRegistered: false, gstin: null });
    expect(s.warehouses).toEqual([expect.objectContaining({ name: 'Opas bizz', isDefault: true })]);
    expect((await admin.agent.post('/api/admin/own-store/setup').send(setupBody)).status).toBe(409);
  });

  it('every detail can be changed later: name, warehouse, legal name, GSTIN, address — checked as a whole', async () => {
    const changed = await admin.agent.patch('/api/admin/own-store').send({ name: 'Instamart Sell Plus', warehouseName: 'Opas bizz — Bhosari', legalName: 'Opas Bizz Pvt Ltd', gstRegistered: true, gstin: GSTIN });
    expect(changed.status).toBe(200);
    expect(changed.body.store).toMatchObject({ name: 'Instamart Sell Plus', warehouseName: 'Opas bizz — Bhosari', legalName: 'Opas Bizz Pvt Ltd', gstRegistered: true, gstin: GSTIN, pan: 'AABCU9603R' });
    // A GSTIN needs "registered"; a wrong GSTIN is refused; nothing half-saves.
    expect((await admin.agent.patch('/api/admin/own-store').send({ gstin: '27AAAAA0000A1Z0' })).status).toBe(400);
    expect((await admin.agent.patch('/api/admin/own-store').send({ gstRegistered: false })).body.store).toMatchObject({ gstRegistered: false, gstin: null, pan: null });
    expect((await admin.agent.patch('/api/admin/own-store').send({ name: 'Instamart Sell', gstRegistered: true, gstin: GSTIN })).status).toBe(200);
    expect((await admin.agent.get('/api/admin/own-store')).body.store).toMatchObject({ name: 'Instamart Sell', gstin: GSTIN, warehouseName: 'Opas bizz — Bhosari' });
    expect(await ctx.prisma.auditLog.count({ where: { action: 'own-store.updated' } })).toBeGreaterThanOrEqual(3);
  });

  it('another store can’t take the same GSTIN', async () => {
    const other = await ctx.register('seller', { seller: { gstRegistered: true, gstin: '29AAACE1234F1Z2', pan: 'AAACE1234F' } });
    await ctx.approveAll();
    expect(other.user.stores).toHaveLength(1);
    expect((await admin.agent.patch('/api/admin/own-store').send({ gstin: '29AAACE1234F1Z2', pickupAddress: { ...pickup, state: 'Karnataka', city: 'Bengaluru', pincode: '560001' } })).status).toBe(409);
  });
});

describe('products and orders', () => {
  it('a product goes live at once, with its cost, and the site shows it as sold by IBazzzar', async () => {
    const url = await photo(admin.agent);
    const res = await admin.agent.post('/api/admin/store/products').send({ name: 'Steel water bottle', brand: 'Instamart Basics', category: 'Home & Living', description: 'A one-litre insulated steel bottle that keeps water cold for a day.', images: [url], sku: 'IMS-BOTTLE-1', pricePaise: 59900, mrpPaise: 79900, costPaise: 32000, stock: 50 });
    expect(res.status).toBe(201);
    listingId = res.body.listingId;
    const listing = await ctx.prisma.sellerListing.findUnique({ where: { id: listingId }, include: { variant: { include: { product: true } } } });
    expect(listing.status).toBe('APPROVED');
    expect(listing.variant.product.status).toBe('APPROVED');
    expect(Number(listing.costPaise)).toBe(32000);
    productSlug = listing.variant.product.slug;
    const page = await ctx.agent().get(`/api/products/${productSlug}`);
    expect(page.status).toBe(200);
    const offer = JSON.stringify(page.body);
    expect(offer).toContain('"sellerName":"Instamart Sell"');
    expect(offer).toContain('"sellerOfficial":true');
    // Nothing waits in the moderation queue.
    expect((await admin.agent.get('/api/admin/moderation')).body.products.some((p) => p.name === 'Steel water bottle')).toBe(false);
  });

  it('an order is fulfilled from the console with the company’s invoice; no commission or payout is booked', async () => {
    const buyer = await ctx.register();
    const res = await buyer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId, quantity: 3 }], address, paymentMethod: 'COD' });
    expect(res.status).toBe(201);
    const item = await ctx.prisma.orderItem.findFirst({ where: { orderId: res.body.order.id } });
    expect(Number(item.unitCostPaise)).toBe(32000);
    // The staff who run the store hear about it, with a link into the console.
    const notices = await ctx.prisma.notification.findMany({ where: { userId: admin.user.id, link: { startsWith: '/admin/store' } } });
    expect(notices.length).toBeGreaterThanOrEqual(1);

    const parcels = (await admin.agent.get('/api/admin/store/orders')).body.orders;
    expect(parcels).toHaveLength(1);
    const parcelId = parcels[0].id;
    expect((await admin.agent.post(`/api/admin/store/orders/${parcelId}/pack`).send({})).status).toBe(200);
    const shipped = await admin.agent.post(`/api/admin/store/orders/${parcelId}/ship`).send({ mode: 'SANDBOX' });
    expect(shipped.status).toBe(200);
    for (const status of ['PICKED_UP', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      expect((await admin.agent.post(`/api/admin/store/shipments/${shipped.body.order.shipments[0].id}/events`).send({ status, location: 'Pune' })).status).toBe(200);
    }
    const invoice = (await admin.agent.get(`/api/admin/store/orders/${parcelId}/invoice`)).body.invoice;
    expect(JSON.stringify(invoice)).toContain('Opas Bizz Pvt Ltd');
    expect(JSON.stringify(invoice)).toContain(GSTIN);
    const s = await store();
    expect(await ctx.prisma.settlementEntry.count({ where: { storeId: s.id } })).toBe(0);
    // The finance screen has nothing to pay out to it.
    expect((await admin.agent.post('/api/admin/finance/payouts').send({ storeId: s.id, amountPaise: 100, providerRef: 'UTR-OWN-1' })).status).toBeGreaterThanOrEqual(400);
  });

  it('the profit report shows sales, GST, cost and profit', async () => {
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const res = await admin.agent.get(`/api/admin/own-store/profit?from=${today}&to=${today}`);
    expect(res.status).toBe(200);
    const s = res.body.summary;
    expect(s).toMatchObject({ orders: 1, units: 3, salesPaise: 3 * 59900, costPaise: 3 * 32000, linesMissingCost: 0 });
    expect(s.netSalesPaise + s.gstPaise).toBe(s.salesPaise);
    expect(s.grossProfitPaise).toBe(s.netSalesPaise - 3 * 32000);
    expect(res.body.products[0]).toMatchObject({ name: 'Steel water bottle', units: 3, missingCost: false });
    expect((await admin.agent.get('/api/admin/own-store/profit?from=2026-01-01&to=2028-12-31')).status).toBe(400);
  });

  it('closing the store takes its products off sale; reopening brings them back', async () => {
    expect((await admin.agent.patch('/api/admin/own-store').send({ open: false })).body.store.open).toBe(false);
    const closed = await ctx.agent().get(`/api/products/${productSlug}`);
    expect(JSON.stringify(closed.body)).not.toContain('"sellable":true');
    expect((await admin.agent.patch('/api/admin/own-store').send({ open: true })).body.store.open).toBe(true);
  });
});

describe('walls', () => {
  it('seller-only routes don’t exist on the own store, and ordinary sellers can’t touch it', async () => {
    expect((await admin.agent.put('/api/admin/store/payout-account').send({})).status).toBe(404);
    expect((await admin.agent.get('/api/admin/store/settlements')).status).toBe(404);
    expect((await admin.agent.get('/api/admin/store/staff')).status).toBe(404);
    const seller = await ctx.register('seller');
    await ctx.approveAll();
    expect((await seller.agent.patch(`/api/seller/listings/${listingId}`).send({ pricePaise: 100 })).status).toBe(404);
    expect((await seller.agent.get('/api/seller/products')).body.listings.some((l) => l.id === listingId)).toBe(false);
    const customer = await ctx.register();
    expect((await customer.agent.get('/api/admin/store/products')).status).toBe(403);
    expect((await ctx.agent().get('/api/admin/store/products')).status).toBe(401);
  });

  it('the Admin can let Operations run the store', async () => {
    const ops = await ctx.staff('OPERATIONS');
    expect((await ops.agent.get('/api/admin/store/products')).status).toBe(403);
    const matrix = (await admin.agent.get('/api/admin/permissions')).body.matrix;
    expect((await admin.agent.put('/api/admin/permissions').send({ ...matrix, OPERATIONS: [...matrix.OPERATIONS, 'store.manage'] })).status).toBe(200);
    expect((await ops.agent.get('/api/admin/store/products')).status).toBe(200);
    expect((await ops.agent.get('/api/admin/own-store/profit')).status).toBe(200);
  });
});

describe('turning an existing store into the own store', () => {
  it('an approved seller store keeps its products and becomes the own store with no commission', async () => {
    const other = await createContext();
    try {
      const boss = await other.admin();
      const target = await other.prisma.sellerStore.findUnique({ where: { slug: 'objects-and-spaces' } });
      const listed = await other.prisma.sellerListing.count({ where: { storeId: target.id } });
      const res = await boss.agent.post('/api/admin/own-store/setup').send({ existingStoreId: target.id });
      expect(res.status).toBe(201);
      const after = await other.prisma.sellerStore.findUnique({ where: { id: target.id } });
      expect(after).toMatchObject({ platformStore: true, commissionBps: 0 });
      expect(await other.prisma.sellerListing.count({ where: { storeId: target.id } })).toBe(listed);
      expect((await boss.agent.get('/api/admin/store/products')).body.listings.length).toBe(listed);
    } finally {
      await other.close();
    }
  });
});

describe('the own store is not handled like an ordinary seller', () => {
  it('can’t be suspended, rejected or given commission from the sellers list; it is marked there', async () => {
    const s = await store();
    expect((await admin.agent.patch(`/api/admin/sellers/${s.id}`).send({ commissionBps: 1000 })).status).toBe(409);
    expect((await admin.agent.patch(`/api/admin/sellers/${s.id}`).send({ status: 'SUSPENDED', note: 'Testing a suspension' })).status).toBe(409);
    const bulk = await admin.agent.post('/api/admin/sellers/bulk').send({ ids: [s.id], action: 'suspend', reason: 'Bulk suspension test' });
    expect(bulk.body.done).toBe(0);
    expect(await store()).toMatchObject({ status: 'APPROVED', commissionBps: 0 });
    const listed = (await admin.agent.get(`/api/admin/sellers?q=${encodeURIComponent(s.name)}`)).body.sellers.find((x) => x.id === s.id);
    expect(listed.platformStore).toBe(true);
  });

  it('when closed, the overview still shows the store’s numbers (not an application under review)', async () => {
    await admin.agent.patch('/api/admin/own-store').send({ open: false });
    const overview = await admin.agent.get('/api/admin/store/overview');
    expect(overview.status).toBe(200);
    expect(overview.body.pending).toBeUndefined();
    expect(overview.body.metrics).toBeTruthy();
    expect(overview.body.metrics.payablePaise).toBeNull();
    await admin.agent.patch('/api/admin/own-store').send({ open: true });
  });
});
