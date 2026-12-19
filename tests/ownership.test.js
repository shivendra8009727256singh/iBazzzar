// Handing over a store or business account, co-owners, and protecting the payout bank account (team feature, phase 7).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext } from './setup/context.js';
import { builtInRole } from '../apps/api/src/services/store-roles.js';

const PASSWORD = 'Correct horse battery 9';
let ctx; let admin;
beforeAll(async () => { ctx = await createContext({ rateLimitScale: 50 }); admin = await ctx.admin(); });
afterAll(async () => { await ctx?.close(); });

const confirmEmail = (p) => ctx.prisma.user.update({ where: { id: p.user.id }, data: { emailVerifiedAt: new Date() } });
const bank = (extra = {}) => ({ password: PASSWORD, accountHolder: 'Test Store', accountNumber: '123456789012', confirmAccountNumber: '123456789012', ifsc: 'HDFC0001234', bankName: 'HDFC Bank', ...extra });
/** A store with its owner, two staff (packer, manager) and a verified bank account. */
async function store() {
  const owner = await ctx.register('seller', { storeName: `Handover ${Math.random().toString(36).slice(2, 7)}` });
  await ctx.approveAll();
  const id = owner.user.stores[0].id;
  const add = async (role) => {
    const p = await ctx.register();
    await confirmEmail(p);
    await ctx.prisma.sellerMember.create({ data: { storeId: id, userId: p.user.id, role: 'STAFF', storeRoleId: (await builtInRole(ctx.prisma, id, role)).id } });
    return p;
  };
  const out = { id, owner, packer: await add('ORDERS'), manager: await add('MANAGER'), add };
  expect((await owner.agent.put('/api/seller/payout-account').send(bank())).status).toBe(200);
  await ctx.prisma.sellerPayoutAccount.update({ where: { storeId: id }, data: { verified: true } });
  return out;
}
const lastCode = (email) => {
  const mail = ctx.mails.filter((m) => m.to === email && /is your code to hand over/.test(m.subject)).at(-1);
  return mail.subject.slice(0, 6);
};
const wrong = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
const start = (s, to, password = PASSWORD) => s.owner.agent.post('/api/seller/ownership').send({ userId: to.user.id, password });
/** Steps 1 and 2; returns the transfer's id. */
async function offer(s, to) {
  const a = await start(s, to);
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const b = await s.owner.agent.post(`/api/seller/ownership/${a.body.transfer.id}/confirm`).send({ code: lastCode(s.owner.email) });
  expect(b.status, JSON.stringify(b.body)).toBe(200);
  expect(b.body.transfer.status).toBe('WAITING');
  return a.body.transfer.id;
}
const accept = (who, id, password = PASSWORD) => who.agent.post(`/api/account/ownership/${id}/accept`).send({ password });
const roleIn = async (s, p) => (await ctx.prisma.sellerMember.findUnique({ where: { storeId_userId: { storeId: s.id, userId: p.user.id } }, include: { storeRole: true } }));
const payout = (s) => admin.agent.post('/api/admin/payouts').send({ storeId: s.id, amountPaise: 100, providerRef: 'HDFC12345678901' });

describe('handing over a store', () => {
  it('needs the owner’s password, the emailed code and the other person’s yes; then everything moves at once', async () => {
    const s = await store();
    expect((await start(s, s.packer, 'wrong password')).status).toBe(400);
    const id = await offer(s, s.packer);
    // Nothing has changed yet.
    expect((await roleIn(s, s.packer)).role).toBe('STAFF');
    expect((await s.packer.agent.get('/api/account/ownership')).body.offers).toEqual([expect.objectContaining({ id, kind: 'store', from: s.owner.user.name })]);
    expect((await accept(s.packer, id, 'wrong password')).status).toBe(400);
    expect((await accept(s.manager, id)).status).toBe(404);
    expect((await accept(s.owner, id)).status).toBe(404);
    const done = await accept(s.packer, id);
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    expect(await roleIn(s, s.packer)).toMatchObject({ role: 'OWNER', storeRoleId: null });
    expect(await roleIn(s, s.owner)).toMatchObject({ role: 'STAFF', storeRole: { key: 'MANAGER' } });
    expect(await ctx.prisma.sellerMember.count({ where: { storeId: s.id, role: 'OWNER' } })).toBe(1);
    // The previous owner's open session lost the owner's powers; the new owner has them.
    expect((await s.owner.agent.get('/api/seller/staff')).status).toBe(403);
    expect((await s.owner.agent.put('/api/seller/payout-account').send(bank())).status).toBe(403);
    expect((await s.packer.agent.get('/api/seller/staff')).status).toBe(200);
    // Both are emailed, and the staff who approve sellers are told.
    expect(await ctx.prisma.emailOutbox.count({ where: { kind: 'ownership.transferred', userId: { in: [s.owner.user.id, s.packer.user.id] } } })).toBe(2);
    expect(await ctx.prisma.notification.count({ where: { userId: admin.user.id, title: 'Owner changed' } })).toBeGreaterThan(0);
    expect((await s.packer.agent.get('/api/seller/activity')).body.entries[0]).toMatchObject({ person: s.packer.user.name, text: 'Became the owner' });
    // Used up, and not again for 48 hours.
    expect((await accept(s.packer, id)).status).toBe(409);
    expect((await s.packer.agent.post('/api/seller/ownership').send({ userId: s.owner.user.id, password: PASSWORD })).status).toBe(409);
    // The previous owner can now leave.
    expect((await s.owner.agent.post('/api/seller/leave').send({})).status).toBe(200);
  });

  it('payouts wait 48 hours and the bank account is verified again', async () => {
    const s = await store();
    await ctx.prisma.settlementEntry.create({ data: { storeId: s.id, kind: 'SALE', amountPaise: 50_000, note: 'Test sale' } });
    const id = await offer(s, s.manager);
    await accept(s.manager, id);
    expect((await ctx.prisma.sellerPayoutAccount.findUnique({ where: { storeId: s.id } })).verified).toBe(false);
    const first = await payout(s);
    expect(first.status).toBe(409); expect(first.body.error).toContain('changed recently');
    // Verifying the bank account doesn't shorten the wait.
    await admin.agent.patch(`/api/admin/sellers/${s.id}`).send({ payoutVerified: true });
    expect((await payout(s)).status).toBe(409);
    await ctx.prisma.sellerStore.update({ where: { id: s.id }, data: { payoutHoldUntil: new Date(Date.now() - 1000) } });
    const later = await payout(s);
    expect(later.status, JSON.stringify(later.body)).toBe(201);
  });

  it('five wrong codes cancel it; an expired code doesn’t work; only its hash is stored', async () => {
    const s = await store();
    const { id } = (await start(s, s.packer)).body.transfer;
    const code = lastCode(s.owner.email);
    expect(JSON.stringify(await ctx.prisma.ownershipTransfer.findUnique({ where: { id } }))).not.toContain(code);
    const enter = (c) => s.owner.agent.post(`/api/seller/ownership/${id}/confirm`).send({ code: c });
    for (let i = 0; i < 5; i++) expect((await enter(wrong(code))).status).toBe(400);
    expect((await enter(code)).status).toBe(409);
    const again = (await start(s, s.packer)).body.transfer.id;
    await ctx.prisma.ownershipTransfer.update({ where: { id: again }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await s.owner.agent.post(`/api/seller/ownership/${again}/confirm`).send({ code: lastCode(s.owner.email) })).status).toBe(410);
    expect((await roleIn(s, s.owner)).role).toBe('OWNER');
  });

  it('can’t be accepted before the code was entered, after cancelling, declining or expiry', async () => {
    const s = await store();
    const early = (await start(s, s.packer)).body.transfer.id;
    expect((await accept(s.packer, early)).status).toBe(409);
    const id = await offer(s, s.packer); // starting again cancelled the first
    expect((await ctx.prisma.ownershipTransfer.findUnique({ where: { id: early } })).status).toBe('CANCELLED');
    expect((await s.owner.agent.delete(`/api/seller/ownership/${id}`)).status).toBe(200);
    expect((await accept(s.packer, id)).status).toBe(409);
    const second = await offer(s, s.packer);
    expect((await s.packer.agent.post(`/api/account/ownership/${second}/decline`).send({})).status).toBe(200);
    expect((await accept(s.packer, second)).status).toBe(409);
    const third = await offer(s, s.packer);
    await ctx.prisma.ownershipTransfer.update({ where: { id: third }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await accept(s.packer, third)).status).toBe(410);
    expect((await roleIn(s, s.owner)).role).toBe('OWNER');
  });

  it('accepting twice, or accepting while the owner cancels, leaves exactly one owner', async () => {
    const s = await store();
    const id = await offer(s, s.packer);
    const results = await Promise.all([accept(s.packer, id), accept(s.packer, id), s.owner.agent.delete(`/api/seller/ownership/${id}`)]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.some((r) => r.status >= 500)).toBe(false);
    expect(await ctx.prisma.sellerMember.count({ where: { storeId: s.id, role: 'OWNER' } })).toBe(1);
  });

  it('a suspended owner’s offer can’t be accepted', async () => {
    const s = await store();
    const id = await offer(s, s.packer);
    await ctx.prisma.user.update({ where: { id: s.owner.user.id }, data: { status: 'SUSPENDED' } });
    expect((await accept(s.packer, id)).status).toBe(409);
    expect((await roleIn(s, s.packer)).role).toBe('STAFF');
  });

  it('a suspended store can’t change hands', async () => {
    const s = await store();
    const id = await offer(s, s.packer);
    await ctx.prisma.sellerStore.update({ where: { id: s.id }, data: { status: 'SUSPENDED' } });
    expect((await accept(s.packer, id)).status).toBe(409);
    expect((await roleIn(s, s.owner)).role).toBe('OWNER');
  });

  it('changing or resetting the password cancels it', async () => {
    const s = await store();
    const id = await offer(s, s.packer);
    const next = 'Another horse battery 10';
    const changed = await s.owner.agent.post('/api/auth/password').send({ currentPassword: PASSWORD, newPassword: next });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect((await accept(s.packer, id)).status).toBe(409);
    const t = await start(s, s.packer, next);
    expect(t.status).toBe(201);
    await s.owner.agent.post('/api/auth/password-reset/request').send({ email: s.owner.email });
    const mail = ctx.mails.filter((m) => m.to === s.owner.email && /reset-password\?token=/.test(m.text)).at(-1);
    const reset = await ctx.agent().post('/api/auth/password-reset/confirm').send({ token: mail.text.match(/token=([a-f0-9]+)/)[1], newPassword: PASSWORD });
    expect(reset.status, JSON.stringify(reset.body)).toBe(200);
    expect((await ctx.prisma.ownershipTransfer.findUnique({ where: { id: t.body.transfer.id } })).status).toBe('CANCELLED');
  });

  it('if the code can’t be emailed, nothing is left open', async () => {
    const s = await store();
    ctx.mailer.failNext = true;
    expect((await start(s, s.packer)).status).toBe(503);
    expect((await s.owner.agent.get('/api/seller/ownership')).body.transfer).toBeNull();
  });

  it('only to an active, confirmed member who is still there when accepting', async () => {
    const s = await store();
    const stranger = await ctx.register();
    expect((await start(s, stranger)).status).toBe(404);
    expect((await start(s, s.owner)).status).toBe(404);
    await ctx.prisma.user.update({ where: { id: s.packer.user.id }, data: { emailVerifiedAt: null } });
    expect((await start(s, s.packer)).status).toBe(409);
    await confirmEmail(s.packer);
    const id = await offer(s, s.packer);
    await s.owner.agent.post(`/api/seller/staff/${s.packer.user.id}/pause`).send({});
    expect((await accept(s.packer, id)).status).toBe(409);
    await s.owner.agent.delete(`/api/seller/staff/${s.packer.user.id}`);
    expect((await accept(s.packer, id)).status).toBe(404);
    // Staff, and other stores' owners, can't start, confirm or cancel one here.
    const other = await store();
    const open = await offer(s, s.manager);
    for (const who of [s.manager, other.owner]) expect([403, 404]).toContain((await who.agent.delete(`/api/seller/ownership/${open}`)).status);
    expect((await s.manager.agent.post('/api/seller/ownership').send({ userId: s.manager.user.id, password: PASSWORD })).status).toBe(403);
  });
});

describe('handing over a business account', () => {
  it('the new owner has no spending limit; the previous one becomes an Admin', async () => {
    const owner = await ctx.register('business');
    await ctx.approveAll();
    const organizationId = owner.user.organizations[0].id;
    const buyer = await ctx.register(); const second = await ctx.register();
    for (const p of [buyer, second]) await confirmEmail(p);
    await ctx.prisma.organizationMember.createMany({ data: [{ organizationId, userId: buyer.user.id, role: 'BUYER', orderLimitPaise: 100 }, { organizationId, userId: second.user.id, role: 'ADMIN' }] });
    const body = { userId: buyer.user.id, password: PASSWORD };
    expect((await second.agent.post('/api/business/ownership').send(body)).status).toBe(403);
    const t = (await owner.agent.post('/api/business/ownership').send(body)).body.transfer;
    expect((await owner.agent.post(`/api/business/ownership/${t.id}/confirm`).send({ code: lastCode(owner.email) })).status).toBe(200);
    expect((await accept(buyer, t.id)).body).toEqual({ ok: true, kind: 'business' });
    const rows = await ctx.prisma.organizationMember.findMany({ where: { organizationId } });
    expect(rows.find((r) => r.userId === buyer.user.id)).toMatchObject({ role: 'OWNER', orderLimitPaise: null });
    expect(rows.find((r) => r.userId === owner.user.id).role).toBe('ADMIN');
    expect((await owner.agent.get('/api/business/activity')).status).toBe(403);
    expect((await buyer.agent.get('/api/business/activity')).body.entries[0].text).toBe('Became the owner');
  });
});

describe('co-owners', () => {
  it('run the whole store and its team, but not the bank account, the handover, or the owner and other co-owners', async () => {
    const s = await store();
    const second = await s.add('SUPPORT');
    const make = (p, password = PASSWORD) => s.owner.agent.post(`/api/seller/staff/${p.user.id}/co-owner`).send({ password });
    expect((await make(s.packer, 'wrong password')).status).toBe(400);
    expect((await make(s.packer)).status).toBe(200);
    expect((await make(second)).status).toBe(200);
    const c = s.packer.agent;
    const me = (await c.get('/api/auth/me')).body.user.stores[0];
    expect(me).toMatchObject({ role: 'STAFF', coOwner: true, roleName: 'Co-owner' });
    for (const p of ['staff', 'roles', 'activity', 'settlements', 'reviews']) expect((await c.get(`/api/seller/${p}`)).status, p).toBe(200);
    expect((await c.post('/api/seller/staff').send({ email: 'by-co-owner@example.test' })).status).toBe(201);
    expect((await c.post(`/api/seller/staff/${s.manager.user.id}/pause`).send({})).status).toBe(200);
    // Not theirs.
    expect((await c.put('/api/seller/payout-account').send(bank())).status).toBe(403);
    expect((await c.post('/api/seller/ownership').send({ userId: s.packer.user.id, password: PASSWORD })).status).toBe(403);
    expect((await c.post(`/api/seller/staff/${s.manager.user.id}/co-owner`).send({ password: PASSWORD })).status).toBe(403);
    expect((await c.post(`/api/seller/staff/${second.user.id}/pause`).send({})).status).toBe(403);
    expect((await c.delete(`/api/seller/staff/${second.user.id}`)).status).toBe(403);
    expect((await c.delete(`/api/seller/staff/${s.owner.user.id}`)).status).toBe(404);
    expect((await c.delete(`/api/seller/staff/${second.user.id}/co-owner`)).status).toBe(403);
    expect((await c.get('/api/seller/overview')).body.store.payoutAccount).toBeNull();
    // Ending it puts them back in the role they had, at once.
    expect((await s.owner.agent.delete(`/api/seller/staff/${s.packer.user.id}/co-owner`)).status).toBe(200);
    expect((await c.get('/api/seller/staff')).status).toBe(403);
    expect((await c.get('/api/seller/orders')).status).toBe(200);
    expect((await c.get('/api/seller/settlements')).status).toBe(403);
  });

  it('three at most; the owner row can’t be one', async () => {
    const s = await store();
    const people = [s.packer, s.manager, await s.add('SUPPORT'), await s.add('SUPPORT')];
    const statuses = [];
    for (const p of people) statuses.push((await s.owner.agent.post(`/api/seller/staff/${p.user.id}/co-owner`).send({ password: PASSWORD })).status);
    expect(statuses).toEqual([200, 200, 200, 409]);
    await expect(ctx.prisma.sellerMember.update({ where: { storeId_userId: { storeId: s.id, userId: s.owner.user.id } }, data: { coOwner: true } })).rejects.toThrow();
  });
});

describe('changing the payout bank account', () => {
  it('needs the password, tells the owner and co-owners by email, and holds payouts for 48 hours', async () => {
    const s = await store();
    await ctx.prisma.settlementEntry.create({ data: { storeId: s.id, kind: 'SALE', amountPaise: 50_000, note: 'Test sale' } });
    // The first account (added in store()) caused no wait.
    expect((await ctx.prisma.sellerStore.findUnique({ where: { id: s.id } })).payoutHoldUntil).toBeNull();
    await s.owner.agent.post(`/api/seller/staff/${s.packer.user.id}/co-owner`).send({ password: PASSWORD });
    const other = { accountNumber: '999988887777', confirmAccountNumber: '999988887777' };
    for (const password of [undefined, '', 'wrong password']) expect((await s.owner.agent.put('/api/seller/payout-account').send(bank({ ...other, password }))).status).toBe(400);
    expect((await ctx.prisma.sellerPayoutAccount.findUnique({ where: { storeId: s.id } })).accountLast4).toBe('9012');
    expect((await s.owner.agent.put('/api/seller/payout-account').send(bank(other))).status).toBe(200);
    const mails = await ctx.prisma.emailOutbox.findMany({ where: { kind: 'store.bank-account-changed', userId: { in: [s.owner.user.id, s.packer.user.id] }, subject: { contains: 'changed' } } });
    expect(mails).toHaveLength(2);
    expect(JSON.stringify(mails)).not.toContain('999988887777');
    await admin.agent.patch(`/api/admin/sellers/${s.id}`).send({ payoutVerified: true });
    expect((await payout(s)).body.error).toContain('changed recently');
  });
});
