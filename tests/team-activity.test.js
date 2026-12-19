// The team activity log (phase 4): what the people of one store or business did, for its owner, with the values before
// and after. Also: an open page of a team the person has lost is refused, never quietly moved to another of their teams.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createContext, nextPhone } from './setup/context.js';
import { builtInRole } from '../apps/api/src/services/store-roles.js';
import { ACTIVITY } from '../apps/api/src/services/activity.js';
import { changed } from '../apps/api/src/lib/audit.js';

let ctx; let owner; let storeId; let other; let manager; let biz; let orgId; let buyer; let listingId; let admin;
const log = async (who = owner, qs = '') => { const r = await who.agent.get(`/api/seller/activity${qs}`); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const bizLog = async (qs = '') => (await biz.agent.get(`/api/business/activity${qs}`)).body;
const addStaff = async (sid, userId, role) => ctx.prisma.sellerMember.create({ data: { storeId: sid, userId, role: 'STAFF', storeRoleId: (await builtInRole(ctx.prisma, sid, role)).id } });

beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('seller', { storeName: 'Activity Store' });
  other = await ctx.register('seller', { storeName: 'Other Activity Store' });
  biz = await ctx.register('business');
  await ctx.approveAll();
  admin = await ctx.admin();
  storeId = owner.user.stores[0].id; orgId = biz.user.organizations[0].id;
  manager = await ctx.register(); buyer = await ctx.register();
  await addStaff(storeId, manager.user.id, 'MANAGER');
  await ctx.prisma.organizationMember.create({ data: { organizationId: orgId, userId: buyer.user.id, role: 'BUYER' } });
  // A product of this store to work on.
  const variant = (await ctx.listing('notebook-work-set')).variantId;
  const variantId = variant ?? (await ctx.prisma.productVariant.findFirst({ where: { product: { slug: 'notebook-work-set' } } })).id;
  const offer = await owner.agent.post('/api/seller/offers').send({ variantId, sku: 'ACT-1', pricePaise: 50000, mrpPaise: 60000, stock: 10, moq: 1, bulkPackUnits: 1, wholesaleEnabled: false, codAllowed: true, returnable: true, tiers: [] });
  expect(offer.status, JSON.stringify(offer.body)).toBe(201);
  listingId = offer.body.listingId;
});
afterAll(async () => { await ctx?.close(); });

describe('a store’s log', () => {
  it('shows who changed a price, from what to what', async () => {
    expect((await manager.agent.patch(`/api/seller/listings/${listingId}`).send({ pricePaise: 45000, mrpPaise: 60000, tiers: [{ minQty: 10, pricePaise: 40000 }] })).status).toBe(200);
    const e = (await log()).entries[0];
    expect(e).toMatchObject({ person: manager.user.name, group: 'products' });
    expect(e.text).toMatch(/^Changed the offer for .+/);
    // MRP was sent but didn't change, so it isn't listed.
    expect(e.changes).toEqual([{ label: 'Price', from: '₹500', to: '₹450' }, { label: 'Wholesale prices', from: '—', to: '10+ at ₹400' }]);
  });

  it('records stock, store settings and the bank account (last four digits only)', async () => {
    expect((await manager.agent.post(`/api/seller/listings/${listingId}/stock`).send({ delta: 5, reason: 'RECEIVED', note: 'New carton' })).status).toBe(200);
    expect((await log()).entries[0]).toMatchObject({ group: 'stock', detail: 'New carton', changes: [{ label: 'Stock', from: '10', to: '15' }] });
    expect((await owner.agent.patch('/api/seller/store').send({ handlingDays: 4 })).status).toBe(200);
    expect((await log()).entries[0].changes).toEqual([expect.objectContaining({ label: 'Days to dispatch', to: '4' })]);
    const bank = await owner.agent.put('/api/seller/payout-account').send({ password: 'Correct horse battery 9', accountHolder: 'Activity Store', accountNumber: '123456789012', confirmAccountNumber: '123456789012', ifsc: 'HDFC0001234', bankName: 'HDFC Bank' });
    expect(bank.status, JSON.stringify(bank.body)).toBe(200);
    const body = JSON.stringify(await log());
    expect(body).toContain('ending 9012');
    expect(body).not.toContain('123456789012');
    expect(JSON.stringify(await ctx.prisma.auditLog.findMany({ where: { storeId } }))).not.toContain('123456789012');
  });

  it('a photo upload keeps the team tag through the raw body reader, and isn’t listed as an entry of its own', async () => {
    const sharp = (await import('sharp')).default;
    const png = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#146356' } }).png().toBuffer();
    expect((await manager.agent.post('/api/seller/media').set('Content-Type', 'image/png').send(png)).status).toBe(201);
    const row = await ctx.prisma.auditLog.findFirst({ where: { action: 'media.uploaded', actorId: manager.user.id } });
    expect(row.storeId).toBe(storeId);
    expect((await log()).entries.some((e) => /upload/i.test(e.text))).toBe(false);
  });

  it('team changes: role, what a role can do, pause, invitation, joining', async () => {
    const support = (await owner.agent.get('/api/seller/roles')).body.roles.find((r) => r.key === 'SUPPORT');
    await owner.agent.patch(`/api/seller/staff/${manager.user.id}`).send({ roleId: support.id });
    expect((await log()).entries[0]).toMatchObject({ text: `Changed the role of ${manager.user.name}`, changes: [{ label: 'Role', from: 'Manager', to: 'Support' }] });
    await owner.agent.patch(`/api/seller/roles/${support.id}`).send({ permissions: ['products.view', 'orders.view', 'finance.view'] });
    const changes = (await log()).entries[0].changes;
    expect(changes).toContainEqual({ label: 'Can now', from: null, to: 'See sales figures, earnings and settlements' });
    expect(changes.some((c) => c.label === 'Can no longer')).toBe(true);
    await owner.agent.post('/api/seller/staff').send({ email: 'joins@example.test' });
    expect((await log()).entries[0].text).toBe('Invited joins@example.test');
    const mail = await ctx.prisma.emailOutbox.findFirst({ where: { to: 'joins@example.test' }, orderBy: { createdAt: 'desc' } });
    const joined = await ctx.agent().post(`/api/invitations/${mail.text.match(/join\/([a-f0-9]{64})/)[1]}/join`).send({ name: 'Joins Later', phone: nextPhone(), password: 'Correct horse battery 9', acceptTerms: true });
    expect(joined.status).toBe(201);
    expect((await log()).entries[0]).toMatchObject({ person: 'Joins Later', text: 'Joined the team' });
    const roles = (await owner.agent.get('/api/seller/roles')).body.roles;
    await owner.agent.patch(`/api/seller/staff/${manager.user.id}`).send({ roleId: roles.find((r) => r.key === 'MANAGER').id });
  });

  it('filters by person, kind and date, pages, and downloads the same entries', async () => {
    const all = await log();
    const mine = await log(owner, `?person=${manager.user.id}`);
    expect(mine.total).toBeGreaterThan(0); expect(mine.total).toBeLessThan(all.total);
    expect(new Set(mine.entries.map((e) => e.person))).toEqual(new Set([manager.user.name]));
    expect((await log(owner, '?group=stock')).entries.every((e) => e.group === 'stock')).toBe(true);
    expect((await log(owner, '?to=2020-01-01')).total).toBe(0);
    expect((await log(owner, '?page=999')).entries).toEqual([]);
    for (const bad of ['?group=nope', '?group=constructor', '?person=abc', '?from=yesterday']) expect((await owner.agent.get(`/api/seller/activity${bad}`)).status, bad).toBe(400);
    const csv = await owner.agent.get('/api/seller/activity?format=csv&group=stock');
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('"Stock: 10 → 15"');
    expect(csv.text).not.toContain('Changed the offer');
  });

  it('only the owner sees it, and only their own store’s', async () => {
    expect((await manager.agent.get('/api/seller/activity')).status).toBe(403);
    expect((await ctx.agent().get('/api/seller/activity')).status).toBe(401);
    const theirs = await log(other, `?storeId=${storeId}&person=${manager.user.id}`);
    expect(theirs.entries).toEqual([]);
    expect(theirs.people.map((p) => p.id)).toEqual([other.user.id]);
  });

  it('what IBazzzar’s staff do to the store never appears, nor their names', async () => {
    const before = (await log()).total;
    const res = await admin.agent.patch(`/api/admin/listings/${listingId}`).send({ pricePaise: 44000, reason: 'Price correction' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await log()).total).toBe(before);
    const adminId = (await admin.agent.get('/api/auth/me')).body.user.id;
    expect(await ctx.prisma.auditLog.count({ where: { actorId: adminId } })).toBeGreaterThan(0);
    expect(await ctx.prisma.auditLog.count({ where: { actorId: adminId, storeId: { not: null } } })).toBe(0);
  });

  it('someone who left is still named, marked as having left', async () => {
    await owner.agent.delete(`/api/seller/staff/${manager.user.id}`);
    const d = await log(owner, `?person=${manager.user.id}`);
    expect(d.entries[0].person).toBe(`${manager.user.name} (left the team)`);
    expect(d.people.find((p) => p.id === manager.user.id).left).toBe(true);
  });
});

describe('a business account’s log', () => {
  it('shows purchasing, team and settings changes to the owner only', async () => {
    expect((await biz.agent.patch('/api/business/settings').send({ approvalThresholdPaise: 500000 })).status).toBe(200);
    expect((await bizLog()).entries[0]).toMatchObject({ group: 'settings', changes: [{ label: 'Approval limit', to: '₹5,000' }] });
    const dept = (await biz.agent.post('/api/business/departments').send({ name: 'Canteen', monthlyBudgetPaise: 100000 })).body.department;
    await biz.agent.patch(`/api/business/departments/${dept.id}`).send({ monthlyBudgetPaise: 200000 });
    expect((await bizLog()).entries[0]).toMatchObject({ text: 'Changed the department Canteen', changes: [{ label: 'Monthly budget', from: '₹1,000', to: '₹2,000' }] });
    await biz.agent.patch(`/api/business/members/${buyer.user.id}/department`).send({ departmentId: dept.id });
    expect((await bizLog()).entries[0]).toMatchObject({ text: `Changed the department of ${buyer.user.name}`, changes: [{ label: 'Department', from: '—', to: 'Canteen' }] });
    await biz.agent.patch(`/api/business/members/${buyer.user.id}`).send({ role: 'APPROVER' });
    expect((await bizLog()).entries[0].changes).toEqual([{ label: 'Role', from: 'Buyer', to: 'Approver' }]);
    const product = await ctx.prisma.catalogProduct.findUnique({ where: { slug: 'notebook-work-set' } });
    const rfq = await buyer.agent.post('/api/business/rfqs').send({ title: 'Notebooks for the office', deliveryPincode: '411002', notes: 'A5 ruled, GST invoice please', items: [{ catalogProductId: product.id, description: 'Notebook work set', quantity: 50 }] });
    expect(rfq.status, JSON.stringify(rfq.body)).toBe(201);
    expect((await bizLog('?group=purchasing')).entries[0]).toMatchObject({ person: buyer.user.name, text: expect.stringContaining('Notebooks for the office') });
    expect((await buyer.agent.get('/api/business/activity')).status).toBe(403);
  });
});

describe('a page left open after losing a team', () => {
  it('is refused instead of changing another store of the same person', async () => {
    const person = await ctx.register();
    const otherStore = other.user.stores[0].id;
    await addStaff(storeId, person.user.id, 'MANAGER');
    await addStaff(otherStore, person.user.id, 'MANAGER');
    const save = (sid) => person.agent.patch('/api/seller/store').set('x-store-id', sid).send({ handlingDays: 7 });
    expect((await save(storeId)).status).toBe(200);
    expect((await owner.agent.post(`/api/seller/staff/${person.user.id}/pause`).send({})).status).toBe(200);
    const before = await ctx.prisma.sellerStore.findUnique({ where: { id: otherStore } });
    const refused = await save(storeId);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain('no longer have access');
    expect((await ctx.prisma.sellerStore.findUnique({ where: { id: otherStore } })).handlingDays).toBe(before.handlingDays);
    expect((await save(otherStore)).status).toBe(200);
  });

  it('the same for business routes and a wholesale checkout', async () => {
    const LOST = '00000000-0000-4000-8000-000000000000';
    expect((await buyer.agent.post('/api/business/leave').set('x-organization-id', LOST).send({})).status).toBe(403);
    expect(await ctx.prisma.organizationMember.count({ where: { organizationId: orgId, userId: buyer.user.id } })).toBe(1);
    const orders = await ctx.prisma.order.count();
    const res = await buyer.agent.post('/api/checkout').set('x-organization-id', LOST).set('Idempotency-Key', `lost-team-${Date.now()}`).send({ mode: 'BUSINESS', items: [{ listingId, quantity: 1 }], address: { name: 'Asha Rao', phone: '9876543210', line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411002' }, paymentMethod: 'COD' });
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.error).toContain('no longer have access to this business account');
    expect(await ctx.prisma.order.count()).toBe(orders);
  });
});

describe('entries from before the log existed', () => {
  it('the migration tags the team’s own entries and nothing by IBazzzar’s staff', async () => {
    const adminId = (await admin.agent.get('/api/auth/me')).body.user.id;
    await ctx.prisma.auditLog.create({ data: { actorId: adminId, action: 'store.updated', entityType: 'store', entityId: storeId } });
    const count = () => ctx.prisma.auditLog.groupBy({ by: ['action'], where: { actorId: owner.user.id, storeId, entityType: { in: ['store', 'listing'] } }, _count: true, orderBy: { action: 'asc' } });
    const live = await count();
    expect(live.length).toBeGreaterThan(3);
    await ctx.prisma.auditLog.updateMany({ data: { storeId: null, organizationId: null } });
    const sql = fs.readFileSync(path.resolve(import.meta.dirname, '../apps/api/prisma/migrations/202612190001_team_activity/migration.sql'), 'utf8').replace(/^--.*$/gm, '');
    for (const q of sql.split(';').map((x) => x.trim()).filter((x) => x.startsWith('UPDATE'))) await ctx.prisma.$executeRawUnsafe(q);
    expect(await count()).toEqual(live);
    expect(await ctx.prisma.auditLog.count({ where: { actorId: adminId, OR: [{ storeId: { not: null } }, { organizationId: { not: null } }] } })).toBe(0);
    expect(await ctx.prisma.auditLog.count({ where: { organizationId: orgId, actorId: biz.user.id } })).toBeGreaterThan(3);
    expect(await ctx.prisma.auditLog.count({ where: { storeId, actorId: other.user.id } })).toBe(0);
  });
});

describe('completeness', () => {
  it('every change route of a store or business leaves an entry the log can show', () => {
    // Every action named in the seller and business code has a sentence, or is listed here with the reason it is left out.
    const LEFT_OUT = { 'media.uploaded': 'a step of adding a product' };
    const read = (f) => fs.readFileSync(path.resolve(import.meta.dirname, '../apps/api/src', f), 'utf8');
    const named = (f) => [...read(f).matchAll(/action: '([a-z][\w.-]+)'/g)].map((m) => m[1]);
    const store = new Set(Object.keys(ACTIVITY.store)); const business = new Set(Object.keys(ACTIVITY.business));
    expect([...named('modules/seller.js'), ...named('services/products.js')].filter((a) => !store.has(a) && !LEFT_OUT[a])).toEqual([]);
    expect([...named('modules/business.js'), ...named('modules/business-finance.js')].filter((a) => !business.has(a))).toEqual([]);
    expect(named('services/b2b.js').filter((a) => !store.has(a) && !business.has(a))).toEqual([]);
  });

  it('lists only real differences, with money as numbers and long text cut', () => {
    expect(changed({ a: 1n, b: 'x', c: null, d: [1] }, { a: 1, b: 'y'.repeat(400), c: '', d: [1], e: undefined })).toEqual([{ field: 'b', from: 'x', to: `${'y'.repeat(300)}…` }]);
  });
});
