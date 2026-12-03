// Nobody reaches another account's records by guessing or reusing an id: customer → customer, business → business,
// seller → seller, and across the three. Every attempt must be refused (403/404) and change nothing.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, address, key } from './setup/context.js';

let ctx;
const A = {};
const B = {};
const refused = (res) => [403, 404].includes(res.status);

beforeAll(async () => {
  ctx = await createContext();
  // Two customers, two businesses, two seller stores.
  A.customer = await ctx.register();
  B.customer = await ctx.register();
  A.biz = await ctx.register('business');
  B.biz = await ctx.register('business');
  await ctx.approveAll();
  A.seller = await ctx.register();
  B.seller = await ctx.register();
  const storeA = await ctx.prisma.sellerStore.findUnique({ where: { slug: 'the-everyday-collective' } });
  const storeB = await ctx.prisma.sellerStore.findUnique({ where: { slug: 'objects-and-spaces' } });
  await ctx.prisma.sellerMember.create({ data: { storeId: storeA.id, userId: A.seller.user.id, role: 'OWNER' } });
  await ctx.prisma.sellerMember.create({ data: { storeId: storeB.id, userId: B.seller.user.id, role: 'OWNER' } });

  // A's customer order (cash on delivery), packed and shipped by A's store so it has an invoice and a shipment.
  const listing = await ctx.listing('notebook-work-set');
  A.listingId = listing.id;
  const order = await A.customer.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId: listing.id, quantity: listing.moq }], address, paymentMethod: 'COD' });
  expect(order.status).toBe(201);
  A.orderId = order.body.order.id;
  const parcel = await ctx.prisma.sellerOrder.findFirst({ where: { orderId: A.orderId } });
  A.parcelId = parcel.id;
  expect((await A.seller.agent.post(`/api/seller/orders/${A.parcelId}/pack`).send({})).status).toBe(200);
  const shipped = await A.seller.agent.post(`/api/seller/orders/${A.parcelId}/ship`).send({ mode: 'SANDBOX' });
  expect(shipped.status).toBe(200);
  A.shipmentId = shipped.body.order.shipments[0].id;

  // A's saved address and support ticket.
  const addr = await A.customer.agent.post('/api/account/addresses').send({ ...address, label: 'Home' });
  A.addressId = addr.body.address?.id ?? (await ctx.prisma.address.findFirst({ where: { userId: A.customer.user.id } })).id;
  const ticket = await A.customer.agent.post('/api/support/tickets').send({ subject: 'Where is my parcel?', message: 'It has not arrived yet, please check.', category: 'ORDER' });
  A.ticketId = ticket.body.ticket?.id ?? (await ctx.prisma.supportTicket.findFirst({ where: { userId: A.customer.user.id } }))?.id;

  // A's business: request → quote from A's store → purchase order; plus a branch address and a department.
  const product = await ctx.prisma.catalogProduct.findUnique({ where: { slug: 'notebook-work-set' } });
  await A.biz.agent.patch('/api/business/settings').send({ approvalThresholdPaise: 100_000_000 });
  const rfq = await A.biz.agent.post('/api/business/rfqs').send({ title: 'Office notebooks', deliveryPincode: '411002', notes: 'A5 ruled, GST invoice please', items: [{ catalogProductId: product.id, description: 'Notebook work set', quantity: 50 }] });
  expect(rfq.status).toBe(201);
  A.rfqId = rfq.body.rfq.id;
  const rfqItemId = (await A.biz.agent.get(`/api/business/rfqs/${A.rfqId}`)).body.rfq.items[0].id;
  const quote = await A.seller.agent.post(`/api/seller/rfqs/${A.rfqId}/quotes`).send({ items: [{ rfqItemId, listingId: listing.id, quantity: 50, unitPaise: 50000 }], terms: 'Five days', validUntil: new Date(Date.now() + 7 * 86_400_000).toISOString(), deliveryDays: 5, shippingPaise: 0 });
  expect(quote.status).toBe(201);
  A.quotationId = quote.body.quotationId;
  const accepted = await A.biz.agent.post(`/api/business/quotes/${A.quotationId}/accept`).send({});
  expect(accepted.status).toBe(200);
  A.poId = accepted.body.purchaseOrder.id;
  const dept = await A.biz.agent.post('/api/business/departments').send({ name: 'Admin office', monthlyBudgetPaise: 1_000_000 });
  A.departmentId = dept.body.department?.id ?? (await ctx.prisma.orgDepartment.findFirst())?.id;
  const baddr = await A.biz.agent.post('/api/business/addresses').send({ ...address, label: 'Head office' });
  A.bizAddressId = baddr.body.address?.id ?? (await ctx.prisma.address.findFirst({ where: { organizationId: { not: null } } }))?.id;
  for (const k of ['addressId', 'ticketId', 'departmentId', 'bizAddressId']) expect(A[k], k).toBeTruthy();
}, 120_000);
afterAll(async () => { await ctx?.close(); });

describe('customer → another customer', () => {
  it('cannot read or act on another customer’s order, invoice, address or support request', async () => {
    const b = B.customer.agent;
    expect(refused(await b.get(`/api/orders/${A.orderId}`))).toBe(true);
    expect(refused(await b.get(`/api/orders/${A.orderId}/invoices/${A.parcelId}`))).toBe(true);
    expect(refused(await b.post(`/api/orders/${A.orderId}/cancel`).send({}))).toBe(true);
    expect(refused(await b.post(`/api/orders/${A.orderId}/returns`).send({ parcelId: A.parcelId, reason: 'Not what I ordered at all' }))).toBe(true);
    expect(refused(await b.post(`/api/orders/${A.orderId}/demo-payment`).send({}))).toBe(true);
    expect(refused(await b.patch(`/api/account/addresses/${A.addressId}`).send({ ...address, label: 'Mine now' }))).toBe(true);
    expect(refused(await b.delete(`/api/account/addresses/${A.addressId}`))).toBe(true);
    expect(refused(await b.post(`/api/support/tickets/${A.ticketId}/messages`).send({ message: 'Hello from someone else' }))).toBe(true);
    expect((await b.get('/api/support/tickets')).body.tickets.some((t) => t.id === A.ticketId)).toBe(false);
    // Nothing changed.
    expect((await ctx.prisma.order.findUnique({ where: { id: A.orderId } })).status).not.toBe('CANCELLED');
    expect((await ctx.prisma.address.findUnique({ where: { id: A.addressId } })).label).toBe('Home');
  });
});

describe('business → another business', () => {
  it('cannot see or act on another company’s requests, quotes, purchase orders, addresses or departments', async () => {
    const b = B.biz.agent;
    expect(refused(await b.get(`/api/business/rfqs/${A.rfqId}`))).toBe(true);
    expect(refused(await b.get(`/api/business/rfqs/${A.rfqId}/draft`))).toBe(true);
    expect(refused(await b.post(`/api/business/rfqs/${A.rfqId}/cancel`).send({}))).toBe(true);
    expect(refused(await b.post(`/api/business/quotes/${A.quotationId}/reject`).send({}))).toBe(true);
    expect(refused(await b.post(`/api/business/quotes/${A.quotationId}/accept`).send({}))).toBe(true);
    expect(refused(await b.get(`/api/business/purchase-orders/${A.poId}`))).toBe(true);
    expect(refused(await b.get(`/api/business/purchase-orders/${A.poId}/draft`))).toBe(true);
    expect(refused(await b.post(`/api/business/purchase-orders/${A.poId}/checkout`).send({ paymentMethod: 'BANK_TRANSFER', address: { ...address } }))).toBe(true);
    expect(refused(await b.patch(`/api/business/addresses/${A.bizAddressId}`).send({ label: 'Taken' }))).toBe(true);
    expect(refused(await b.delete(`/api/business/addresses/${A.bizAddressId}`))).toBe(true);
    expect(refused(await b.patch(`/api/business/departments/${A.departmentId}`).send({ name: 'Taken', monthlyBudgetPaise: 0 }))).toBe(true);
    expect(refused(await b.delete(`/api/business/departments/${A.departmentId}`))).toBe(true);
    // A's own department can't be borrowed for B's orders either.
    expect(refused(await b.post(`/api/business/purchase-orders/${A.poId}/checkout`).send({ paymentMethod: 'BANK_TRANSFER', address, departmentId: A.departmentId }))).toBe(true);
    expect((await b.get('/api/business/rfqs')).body.rfqs.some((r) => r.id === A.rfqId)).toBe(false);
    expect((await ctx.prisma.rfq.findUnique({ where: { id: A.rfqId } })).status).not.toBe('CANCELLED');
  });
});

describe('seller → another seller', () => {
  it('cannot see or act on another store’s parcels, invoices, shipments, listings, quotes or purchase orders', async () => {
    const b = B.seller.agent;
    expect(refused(await b.get(`/api/seller/orders/${A.parcelId}`))).toBe(true);
    expect(refused(await b.get(`/api/seller/orders/${A.parcelId}/invoice`))).toBe(true);
    expect(refused(await b.post(`/api/seller/orders/${A.parcelId}/cancel`).send({ reason: 'Not mine to cancel' }))).toBe(true);
    expect(refused(await b.post(`/api/seller/shipments/${A.shipmentId}/events`).send({ status: 'IN_TRANSIT', location: 'Elsewhere' }))).toBe(true);
    expect(refused(await b.patch(`/api/seller/listings/${A.listingId}`).send({ pricePaise: 100 }))).toBe(true);
    expect(refused(await b.post(`/api/seller/listings/${A.listingId}/stock`).send({ delta: -5, reason: 'ADJUSTMENT' }))).toBe(true);
    expect(refused(await b.get(`/api/seller/listings/${A.listingId}/movements`))).toBe(true);
    expect(refused(await b.get(`/api/seller/purchase-orders/${A.poId}`))).toBe(true);
    expect(refused(await b.post(`/api/seller/purchase-orders/${A.poId}/confirm`).send({}))).toBe(true);
    expect(refused(await b.post(`/api/seller/rfqs/${A.rfqId}/messages`).send({ body: 'Pick me instead' }))).toBe(true);
    expect((await ctx.prisma.sellerListing.findUnique({ where: { id: A.listingId } })).pricePaise).not.toBe(100n);
  });
});

describe('across kinds of account', () => {
  it('customers and businesses can’t use seller actions; sellers can’t see buyers’ orders or company records', async () => {
    for (const who of [A.customer, B.biz]) {
      expect(refused(await who.agent.get(`/api/seller/orders/${A.parcelId}`))).toBe(true);
      expect(refused(await who.agent.patch(`/api/seller/listings/${A.listingId}`).send({ pricePaise: 100 }))).toBe(true);
    }
    // The selling store sees its parcel, but not the customer's whole order record or the buyer's company documents.
    expect(refused(await A.seller.agent.get(`/api/orders/${A.orderId}`))).toBe(true);
    expect(refused(await A.seller.agent.get(`/api/business/rfqs/${A.rfqId}`))).toBe(true);
    expect(refused(await A.seller.agent.get(`/api/business/purchase-orders/${A.poId}`))).toBe(true);
    expect(refused(await A.customer.agent.get(`/api/business/purchase-orders/${A.poId}`))).toBe(true);
  });
});

describe('account hardening', () => {
  it('staff sessions last 12 hours like the Admin’s; shoppers keep 7 days', async () => {
    const staff = await ctx.register();
    await ctx.prisma.user.update({ where: { id: staff.user.id }, data: { roles: { create: { role: 'FINANCE' } } } });
    const agent = ctx.agent();
    expect((await agent.post('/api/auth/login').send({ email: staff.email, password: 'Correct horse battery 9' })).status).toBe(200);
    const [staffSession] = await ctx.prisma.session.findMany({ where: { userId: staff.user.id }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(staffSession.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(12 * 3_600_000 + 60_000);
    const shopper = await ctx.agent().post('/api/auth/login').send({ email: A.customer.email, password: 'Correct horse battery 9' });
    expect(shopper.status).toBe(200);
    const [shopperSession] = await ctx.prisma.session.findMany({ where: { userId: A.customer.user.id }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(shopperSession.expiresAt.getTime() - Date.now()).toBeGreaterThan(6 * 86_400_000);
  });

  it('a business still awaiting verification cannot add people to its team', async () => {
    const fresh = await ctx.register('business');
    const res = await fresh.agent.post('/api/business/members').send({ email: B.customer.email, role: 'BUYER' });
    expect(res.status).toBe(403);
    expect(await ctx.prisma.organizationMember.count({ where: { userId: B.customer.user.id } })).toBe(0);
  });
});
