// Business accounts (team feature, phase 5): the Admin and Finance roles, and spending limits per member.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, address, nextPhone } from './setup/context.js';

let ctx; let owner; let orgId; let seller; let listing; let product;
const people = {};
const key = () => `limits-${Math.random().toString(36).slice(2)}-${Date.now()}`;
const setMember = (who, body, by = owner) => by.agent.patch(`/api/business/members/${people[who].user.id}`).send(body);
const noLimits = { orderLimitPaise: null, monthlyLimitPaise: null };
const overview = async (who) => (await who.agent.get('/api/business/overview')).body;

beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('business');
  await ctx.approveAll();
  orgId = owner.user.organizations[0].id;
  for (const role of ['ADMIN', 'ADMIN2', 'APPROVER', 'BUYER', 'FINANCE']) {
    people[role] = await ctx.register();
    await ctx.prisma.organizationMember.create({ data: { organizationId: orgId, userId: people[role].user.id, role: role.replace('2', '') } });
  }
  seller = await ctx.register();
  const store = await ctx.prisma.sellerStore.findUnique({ where: { slug: 'the-everyday-collective' } });
  await ctx.prisma.sellerMember.create({ data: { storeId: store.id, userId: seller.user.id, role: 'OWNER' } });
  product = await ctx.prisma.catalogProduct.findUnique({ where: { slug: 'notebook-work-set' } });
  listing = await ctx.listing('notebook-work-set');
  await ctx.prisma.inventoryBalance.update({ where: { listingId: listing.id }, data: { onHand: 100_000 } }).catch(() => ctx.prisma.inventoryBalance.updateMany({ where: { listingId: listing.id }, data: { onHand: 100_000 } }));
});
afterAll(async () => { await ctx?.close(); });

/** A quotation of `totalPaise` for a request by `who`. */
async function quoteFor(who, totalPaise) {
  const rfq = await who.agent.post('/api/business/rfqs').send({ title: 'Notebooks for the office', deliveryPincode: '411002', notes: 'Ruled, A5. Need GST invoice.', items: [{ catalogProductId: product.id, description: 'Notebook work set', quantity: 10 }] });
  expect(rfq.status, JSON.stringify(rfq.body)).toBe(201);
  const id = rfq.body.rfq.id;
  const rfqItemId = (await owner.agent.get(`/api/business/rfqs/${id}`)).body.rfq.items[0].id;
  const q = await seller.agent.post(`/api/seller/rfqs/${id}/quotes`).send({ items: [{ rfqItemId, listingId: listing.id, quantity: 10, unitPaise: totalPaise / 10 }], terms: 'Delivery in 5 days', validUntil: new Date(Date.now() + 7 * 86_400_000).toISOString(), deliveryDays: 5, shippingPaise: 0, paymentTerms: 'PREPAID' });
  expect(q.status, JSON.stringify(q.body)).toBe(201);
  return q.body.quotationId;
}
const accept = async (who, total) => (await who.agent.post(`/api/business/quotes/${await quoteFor(who, total)}/accept`).send({})).body.purchaseOrder;
const cartOrder = (who, quantity = listing.moq) => who.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ mode: 'BUSINESS', items: [{ listingId: listing.id, quantity }], address, paymentMethod: 'BANK_TRANSFER' });

describe('roles', () => {
  it('Finance sees the money but can’t buy, ask for quotes or approve', async () => {
    const f = people.FINANCE.agent;
    for (const p of ['overview', 'orders', 'credit', 'statement', 'spend', 'purchase-orders', 'rfqs']) expect((await f.get(`/api/business/${p}`)).status, p).toBe(200);
    expect((await f.post('/api/business/rfqs').send({})).status).toBe(403);
    expect((await cartOrder(people.FINANCE)).body.error).toContain('doesn’t include ordering');
    const po = await accept(people.BUYER, 100_000);
    expect((await f.post(`/api/business/purchase-orders/${po.id}/approve`).send({})).status).toBe(403);
    expect((await f.get('/api/auth/me')).body.user.organizations[0]).toMatchObject({ role: 'FINANCE', roleName: 'Finance', permissions: ['orders.view'] });
  });

  it('an Admin runs the team, except the owner, other Admins, their own place, the approval limit and the log', async () => {
    const a = people.ADMIN;
    expect((await setMember('BUYER', { role: 'APPROVER' }, a)).status).toBe(200);
    expect((await setMember('BUYER', { role: 'BUYER' }, a)).status).toBe(200);
    expect((await setMember('BUYER', { role: 'ADMIN' }, a)).status).toBe(403);
    expect((await setMember('ADMIN2', { role: 'BUYER' }, a)).status).toBe(403);
    expect((await setMember('ADMIN2', { orderLimitPaise: 1 }, a)).status).toBe(403);
    expect((await setMember('ADMIN', { orderLimitPaise: null }, a)).status).toBe(409);
    const ids = { owner: owner.user.id, other: people.ADMIN2.user.id, buyer: people.BUYER.user.id };
    for (const action of ['pause', 'resume']) {
      expect((await a.agent.post(`/api/business/members/${ids.owner}/${action}`).send({})).status).toBe(404);
      expect((await a.agent.post(`/api/business/members/${ids.other}/${action}`).send({})).status).toBe(403);
      expect((await a.agent.post(`/api/business/members/${ids.buyer}/${action}`).send({})).status).toBe(200);
    }
    expect((await a.agent.delete(`/api/business/members/${ids.owner}`)).status).toBe(404);
    expect((await a.agent.delete(`/api/business/members/${ids.other}`)).status).toBe(403);
    expect((await a.agent.patch(`/api/business/members/${ids.other}/department`).send({ departmentId: null })).status).toBe(403);
    expect((await a.agent.patch('/api/business/settings').send({ approvalThresholdPaise: 99_999_999 })).status).toBe(403);
    expect((await a.agent.get('/api/business/activity')).status).toBe(403);
    expect((await a.agent.post('/api/business/departments').send({ name: 'Made by admin', monthlyBudgetPaise: 0 })).status).toBe(201);
  });

  it('only the owner invites an Admin, and an Admin can’t change or withdraw that invitation', async () => {
    const a = people.ADMIN.agent; const email = 'new-admin@example.test';
    expect((await a.post('/api/business/members').send({ email, role: 'ADMIN' })).status).toBe(403);
    const sent = await owner.agent.post('/api/business/members').send({ email, role: 'ADMIN' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect((await a.post('/api/business/members').send({ email, role: 'BUYER' })).status).toBe(403);
    expect((await a.delete(`/api/business/invitations/${sent.body.invitation.id}`)).status).toBe(403);
    expect((await a.post(`/api/business/invitations/${sent.body.invitation.id}/resend`).send({})).status).toBe(403);
    expect((await owner.agent.post('/api/business/members').send({ email: 'x@example.test', role: 'OWNER' })).status).toBe(400);
  });

  it('a delivery address on the overview is only shown on your own orders', async () => {
    const mine = await cartOrder(owner);
    expect(mine.status, JSON.stringify(mine.body)).toBe(201);
    expect((await overview(owner)).orders[0].address).toBeTruthy();
    const seen = (await overview(people.BUYER)).orders.find((o) => o.id === mine.body.order.id);
    expect(seen).toMatchObject({ address: null, mine: false });
  });
});

describe('spending limits', () => {
  it('a purchase above the per-order limit waits for approval, even under the company’s automatic limit', async () => {
    await owner.agent.patch('/api/business/settings').send({ approvalThresholdPaise: 1_000_000 });
    expect((await setMember('BUYER', { orderLimitPaise: 200_000 })).status).toBe(200);
    expect((await accept(people.BUYER, 200_000)).status).toBe('APPROVED'); // exactly at the limit
    const po = await accept(people.BUYER, 200_010);
    expect(po.status).toBe('PENDING_APPROVAL');
    const row = (await people.BUYER.agent.get('/api/business/purchase-orders')).body.purchaseOrders.find((p) => p.id === po.id);
    expect(row.history[0].note).toContain('above the limit of ₹2,000.00 per order');
    // The seller never learns the buyer's limit.
    expect(JSON.stringify((await seller.agent.get('/api/seller/purchase-orders')).body)).not.toContain('above the limit');
    expect((await people.APPROVER.agent.post(`/api/business/purchase-orders/${po.id}/approve`).send({})).status).toBe(200);
    expect(JSON.stringify((await seller.agent.get('/api/seller/purchase-orders')).body)).not.toContain('above the limit');
    // Once approved it can be ordered.
    expect((await seller.agent.post(`/api/seller/purchase-orders/${po.id}/confirm`).send({})).status).toBe(200);
    const order = await people.BUYER.agent.post(`/api/business/purchase-orders/${po.id}/checkout`).send({ address, paymentMethod: 'BANK_TRANSFER' });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
  });

  it('the per-order limit also caps what an approver may approve; they can still reject, and aren’t notified', async () => {
    await setMember('APPROVER', { orderLimitPaise: 100_000 });
    await ctx.prisma.notification.deleteMany({});
    const po = await accept(people.BUYER, 500_000);
    const asked = (await ctx.prisma.notification.findMany({ where: { title: 'Purchase order needs approval' } })).map((n) => n.userId);
    expect(asked).toContain(owner.user.id); expect(asked).toContain(people.ADMIN.user.id); expect(asked).not.toContain(people.APPROVER.user.id);
    const row = (await people.APPROVER.agent.get('/api/business/purchase-orders')).body.purchaseOrders.find((p) => p.id === po.id);
    expect(row).toMatchObject({ canApprove: true, aboveMyLimit: true });
    const no = await people.APPROVER.agent.post(`/api/business/purchase-orders/${po.id}/approve`).send({});
    expect(no.status).toBe(403); expect(no.body.error).toContain('up to ₹1,000');
    expect((await people.APPROVER.agent.post(`/api/business/purchase-orders/${po.id}/reject`).send({ reason: 'Too much' })).status).toBe(200);
    await setMember('APPROVER', noLimits);
  });

  it('the monthly limit counts approved purchase orders and orders, not cancelled ones; splitting doesn’t help', async () => {
    await setMember('BUYER', { orderLimitPaise: null, monthlyLimitPaise: null });
    const used = (await overview(people.BUYER)).myLimits.usedThisMonthPaise;
    expect(used).toBe(200_000 + 200_010);
    await setMember('BUYER', { monthlyLimitPaise: used + 100_000 });
    expect((await accept(people.BUYER, 60_000)).status).toBe('APPROVED');
    expect((await accept(people.BUYER, 60_000)).status).toBe('PENDING_APPROVAL');
    expect((await accept(people.BUYER, 40_000)).status).toBe('APPROVED');
    expect((await overview(people.BUYER)).myLimits.usedThisMonthPaise).toBe(used + 100_000);
  });

  it('a cart order above a limit is refused; two at the same moment can’t both fit', async () => {
    await setMember('BUYER', noLimits);
    const first = await cartOrder(people.BUYER);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const total = first.body.order.totalPaise;
    await setMember('BUYER', { orderLimitPaise: total - 1 });
    const refused = await cartOrder(people.BUYER);
    expect(refused.status).toBe(403); expect(refused.body.error).toContain('Ask for a quotation');
    const used = (await overview(people.BUYER)).myLimits.usedThisMonthPaise;
    await setMember('BUYER', { orderLimitPaise: null, monthlyLimitPaise: used + total });
    const both = await Promise.all([cartOrder(people.BUYER), cartOrder(people.BUYER)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 403]);
    // Cancelling gives the amount back.
    const placed = both.find((r) => r.status === 201).body.order.id;
    const cancelled = await people.BUYER.agent.post(`/api/orders/${placed}/cancel`).send({ reason: 'Not needed now' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((await overview(people.BUYER)).myLimits.usedThisMonthPaise).toBe(used);
    // Personal shopping has nothing to do with the company's limit.
    const personal = await people.BUYER.agent.post('/api/checkout').set('Idempotency-Key', key()).send({ items: [{ listingId: listing.id, quantity: 1 }], address, paymentMethod: 'COD' });
    expect(personal.status, JSON.stringify(personal.body)).toBe(201);
    expect((await overview(people.BUYER)).myLimits.usedThisMonthPaise).toBe(used);
  });

  it('a limit of zero means every purchase needs approval', async () => {
    await setMember('BUYER', { orderLimitPaise: 0, monthlyLimitPaise: null });
    expect((await accept(people.BUYER, 1_000)).status).toBe('PENDING_APPROVAL');
    expect((await cartOrder(people.BUYER)).status).toBe(403);
  });

  it('limits are private to the member and those who manage the team, are logged, and can’t be set on the owner', async () => {
    const mates = (await overview(people.FINANCE)).members;
    expect(mates.find((m) => m.id === people.BUYER.user.id).orderLimitPaise).toBeUndefined();
    expect((await overview(people.ADMIN)).members.find((m) => m.id === people.BUYER.user.id).orderLimitPaise).toBe(0);
    await setMember('BUYER', { orderLimitPaise: 150_000 });
    expect((await owner.agent.get('/api/business/activity')).body.entries[0]).toMatchObject({ text: `Changed the spending limit of ${people.BUYER.user.name}`, changes: [{ label: 'Limit per order', from: '₹0', to: '₹1,500' }] });
    expect(await ctx.prisma.notification.count({ where: { userId: people.BUYER.user.id, title: 'Your spending limit changed' } })).toBeGreaterThan(0);
    for (const bad of [{}, { orderLimitPaise: -1 }, { orderLimitPaise: 1.5 }, { monthlyLimitPaise: '5' }]) expect((await setMember('BUYER', bad)).status, JSON.stringify(bad)).toBe(400);
    await expect(ctx.prisma.organizationMember.update({ where: { organizationId_userId: { organizationId: orgId, userId: owner.user.id } }, data: { orderLimitPaise: 5 } })).rejects.toThrow();
  });

  it('limits chosen in the invitation are shown on the join page and apply from the first day', async () => {
    const email = 'limited-buyer@example.test';
    expect((await owner.agent.post('/api/business/members').send({ email, role: 'BUYER', orderLimitPaise: 50_000, monthlyLimitPaise: 90_000 })).status).toBe(201);
    const mail = await ctx.prisma.emailOutbox.findFirst({ where: { to: email }, orderBy: { createdAt: 'desc' } });
    const token = mail.text.match(/join\/([a-f0-9]{64})/)[1];
    expect((await ctx.agent().get(`/api/invitations/${token}`)).body.invitation.can).toContain('Spend up to ₹500.00 per order without approval');
    const agent = ctx.agent();
    expect((await agent.post(`/api/invitations/${token}/join`).send({ name: 'Limited Buyer', phone: nextPhone(), password: 'Correct horse battery 9', acceptTerms: true })).status).toBe(201);
    expect((await overview({ agent })).myLimits).toEqual({ orderLimitPaise: 50_000, monthlyLimitPaise: 90_000, usedThisMonthPaise: 0 });
  });
});
