// What happens to someone's work when they leave, are removed or are paused: they lose the company's orders and news, the
// invitations they sent stop working, and the owner can carry on with what they left behind.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, address, nextPhone } from './setup/context.js';
import { builtInRole } from '../apps/api/src/services/store-roles.js';

const PASSWORD = 'Correct horse battery 9';
let ctx; let owner; let orgId; let seller; let listing; let product;
beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('business');
  await ctx.approveAll();
  orgId = owner.user.organizations[0].id;
  seller = await ctx.register();
  const store = await ctx.prisma.sellerStore.findUnique({ where: { slug: 'the-everyday-collective' } });
  await ctx.prisma.sellerMember.create({ data: { storeId: store.id, userId: seller.user.id, role: 'OWNER' } });
  listing = await ctx.listing('notebook-work-set');
  product = await ctx.prisma.catalogProduct.findUnique({ where: { slug: 'notebook-work-set' } });
  await ctx.prisma.inventoryBalance.updateMany({ where: { listingId: listing.id }, data: { onHand: 100_000 } });
});
afterAll(async () => { await ctx?.close(); });

const member = async (role) => {
  const p = await ctx.register();
  await ctx.prisma.organizationMember.create({ data: { organizationId: orgId, userId: p.user.id, role } });
  return p;
};
const key = () => `off-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const order = async (who, extra = {}) => {
  const r = await who.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ mode: 'BUSINESS', items: [{ listingId: listing.id, quantity: listing.moq }], address, paymentMethod: 'BANK_TRANSFER', ...extra });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.order.id;
};
const removeMember = (p) => owner.agent.delete(`/api/business/members/${p.user.id}`);
const notices = (p, title) => ctx.prisma.notification.count({ where: { userId: p.user.id, title } });

describe('a company’s orders after the buyer is gone', () => {
  it('a removed or paused buyer can’t open, cancel or list them; their personal orders stay theirs', async () => {
    for (const how of ['remove', 'pause']) {
      const buyer = await member('BUYER');
      const id = await order(buyer);
      const personal = await order(buyer, { mode: 'RETAIL', items: [{ listingId: listing.id, quantity: 1 }], paymentMethod: 'COD' });
      expect((await buyer.agent.get(`/api/orders/${id}`)).status).toBe(200);
      const done = how === 'remove' ? await removeMember(buyer) : await owner.agent.post(`/api/business/members/${buyer.user.id}/pause`).send({});
      expect(done.status).toBe(200);
      expect((await buyer.agent.get(`/api/orders/${id}`)).status, how).toBe(404);
      expect((await buyer.agent.post(`/api/orders/${id}/cancel`).send({})).status, how).toBe(404);
      expect((await buyer.agent.post(`/api/orders/${id}/returns`).send({ parcelId: id, reason: 'Trying to return it anyway' })).status, how).toBe(404);
      expect((await buyer.agent.get('/api/orders')).body.orders.map((o) => o.id), how).toEqual([personal]);
      expect((await buyer.agent.get(`/api/orders/${personal}`)).status).toBe(200);
      expect((await ctx.prisma.order.findUnique({ where: { id } })).status).not.toBe('CANCELLED');
    }
  });

  it('the owner and Admins take them over, but not orders of people still on the team', async () => {
    const buyer = await member('BUYER'); const staying = await member('BUYER'); const adminMate = await member('ADMIN'); const approver = await member('APPROVER');
    const left = await order(buyer); const second = await order(buyer); const current = await order(staying);
    expect((await owner.agent.get(`/api/orders/${left}`)).status).toBe(404);
    await removeMember(buyer);
    expect((await owner.agent.get(`/api/orders/${left}`)).status).toBe(200);
    expect((await adminMate.agent.get(`/api/orders/${left}`)).status).toBe(200);
    expect((await approver.agent.get(`/api/orders/${left}`)).status).toBe(404);
    for (const who of [owner, adminMate]) expect((await who.agent.get(`/api/orders/${current}`)).status).toBe(404);
    const rows = (await owner.agent.get('/api/business/orders')).body.orders;
    expect(rows.find((o) => o.id === left)).toMatchObject({ canOpen: true, mine: false });
    expect(rows.find((o) => o.id === left).address).toBeTruthy();
    expect(rows.find((o) => o.id === current)).toMatchObject({ canOpen: false, address: null });
    const cancelled = await owner.agent.post(`/api/orders/${left}/cancel`).send({ reason: 'Buyer left the company' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await adminMate.agent.post(`/api/orders/${second}/cancel`).send({})).status).toBe(200);
    // Another company's owner still sees nothing.
    const other = await ctx.register('business'); await ctx.approveAll();
    expect((await other.agent.get(`/api/orders/${left}`)).status).toBe(404);
  });
});

describe('news about the company’s buying', () => {
  it('quotation and order news goes to the owner once the buyer is gone, not to the former buyer', async () => {
    const buyer = await member('BUYER');
    const rfq = (await buyer.agent.post('/api/business/rfqs').send({ title: 'Confidential project', deliveryPincode: '411002', notes: 'Ruled, A5. Need GST invoice.', items: [{ catalogProductId: product.id, description: 'Notebook work set', quantity: 10 }] })).body.rfq;
    const item = (await owner.agent.get(`/api/business/rfqs/${rfq.id}`)).body.rfq.items[0].id;
    const quote = () => seller.agent.post(`/api/seller/rfqs/${rfq.id}/quotes`).send({ items: [{ rfqItemId: item, listingId: listing.id, quantity: 10, unitPaise: 10_000 }], terms: 'Delivery in 5 days', validUntil: new Date(Date.now() + 7 * 86_400_000).toISOString(), deliveryDays: 5, shippingPaise: 0, paymentTerms: 'PREPAID' });
    expect((await quote()).status).toBe(201);
    expect(await notices(buyer, 'Quotation received')).toBe(1);
    const id = await order(buyer);
    await removeMember(buyer);
    const before = await ctx.prisma.notification.count({ where: { userId: buyer.user.id } });
    const mails = await ctx.prisma.emailOutbox.count({ where: { userId: buyer.user.id } });
    const ownerBefore = await notices(owner, 'Revised quotation received');
    expect((await quote()).status).toBe(201);
    await seller.agent.post(`/api/seller/rfqs/${rfq.id}/messages`).send({ body: 'Any thoughts on our price?' });
    await owner.agent.post(`/api/orders/${id}/cancel`).send({});
    expect(await ctx.prisma.notification.count({ where: { userId: buyer.user.id } })).toBe(before);
    expect(await ctx.prisma.emailOutbox.count({ where: { userId: buyer.user.id } })).toBe(mails);
    expect(await notices(owner, 'Revised quotation received')).toBe(ownerBefore + 1);
    expect(await notices(owner, 'Seller replied')).toBeGreaterThan(0);
  });
});

describe('invitations sent by someone who can no longer manage the team', () => {
  const linkFor = async (email) => (await ctx.prisma.emailOutbox.findFirst({ where: { to: email, kind: 'team.invitation' }, orderBy: { createdAt: 'desc' } })).text.match(/join\/([a-f0-9]{64})/)[1];
  const join = (token) => ctx.agent().post(`/api/invitations/${token}/join`).send({ name: 'Back Door', phone: nextPhone(), password: PASSWORD, acceptTerms: true });

  it('stop working when a business Admin is removed, leaves or is no longer Admin', async () => {
    const ways = { removed: (p) => removeMember(p), left: (p) => p.agent.post('/api/business/leave').send({}), demoted: (p) => owner.agent.patch(`/api/business/members/${p.user.id}`).send({ role: 'BUYER' }) };
    for (const [way, act] of Object.entries(ways)) {
      const adminMate = await member('ADMIN');
      const email = `backdoor-${way}@example.test`;
      expect((await adminMate.agent.post('/api/business/members').send({ email, role: 'APPROVER' })).status).toBe(201);
      expect((await act(adminMate)).status, way).toBe(200);
      expect((await join(await linkFor(email))).status, way).toBe(404);
    }
    // The owner's own invitations are untouched.
    await owner.agent.post('/api/business/members').send({ email: 'proper@example.test', role: 'BUYER' });
    expect((await join(await linkFor('proper@example.test'))).status).toBe(201);
  });

  it('the same for a store’s co-owner', async () => {
    const s = await ctx.register('seller', { storeName: 'Offboarding Store' });
    await ctx.approveAll();
    const storeId = s.user.stores[0].id;
    const role = await builtInRole(ctx.prisma, storeId, 'ORDERS');
    for (const way of ['removed', 'ended']) {
      const co = await ctx.register();
      await ctx.prisma.sellerMember.create({ data: { storeId, userId: co.user.id, role: 'STAFF', storeRoleId: role.id, coOwner: true } });
      const email = `store-backdoor-${way}@example.test`;
      expect((await co.agent.post('/api/seller/staff').send({ email })).status).toBe(201);
      const path = `/api/seller/staff/${co.user.id}${way === 'ended' ? '/co-owner' : ''}`;
      expect((await s.agent.delete(path)).status).toBe(200);
      expect((await join(await linkFor(email))).status, way).toBe(404);
    }
  });
});

describe('opening invitation links', () => {
  it('doesn’t use up the sign-in limit of everyone at that address', async () => {
    const fresh = await createContext();
    try {
      const person = await fresh.register();
      for (let i = 0; i < 35; i++) await fresh.agent().get(`/api/invitations/${'a'.repeat(64)}`);
      expect((await fresh.agent().post('/api/auth/login').send({ email: person.email, password: PASSWORD })).status).toBe(200);
    } finally { await fresh.close(); }
  });
});
