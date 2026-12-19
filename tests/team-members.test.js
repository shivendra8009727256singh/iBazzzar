// Team page, phase 3: the owner sees when each member last worked in the team, opens a member's details, pauses and
// resumes them (a paused member keeps their place but can't open the team), and removed or paused people are told.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, nextPhone } from './setup/context.js';

const PASSWORD = 'Correct horse battery 9';
let ctx;
let owner; let storeId; let roles;
let bizOwner; let orgId;
beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('seller', { storeName: 'Pause Test Store' });
  bizOwner = await ctx.register('business');
  await ctx.approveAll();
  storeId = owner.user.stores[0].id;
  orgId = bizOwner.user.organizations[0].id;
  roles = Object.fromEntries((await owner.agent.get('/api/seller/roles')).body.roles.map((r) => [r.key ?? r.name, r]));
});
afterAll(async () => { await ctx?.close(); });

const email = () => `member-${Math.random().toString(36).slice(2, 8)}@example.test`;
async function linkFor(address) {
  const mail = await ctx.prisma.emailOutbox.findFirst({ where: { to: address, kind: 'team.invitation' }, orderBy: { createdAt: 'desc' } });
  return mail.text.match(/\/join\/([a-f0-9]{64})/)[1];
}
/** Someone new joins through an invitation link; returns their signed-in agent and user. */
async function join(invite, name) {
  const address = email();
  expect((await invite(address)).status).toBe(201);
  const agent = ctx.agent();
  const res = await agent.post(`/api/invitations/${await linkFor(address)}/join`).send({ name, phone: nextPhone(), password: PASSWORD, acceptTerms: true });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { agent, user: res.body.user };
}
const joinStore = (name, roleId = roles.ORDERS.id) => join((address) => owner.agent.post('/api/seller/staff').send({ email: address, roleId }), name);
const joinBusiness = (name, role = 'BUYER') => join((address) => bizOwner.agent.post('/api/business/members').send({ email: address, role }), name);
const notices = (userId, title) => ctx.prisma.notification.count({ where: { userId, title } });

describe('store team', () => {
  it('shows when a member last worked in the store; the owner’s own visits aren’t tracked', async () => {
    const packer = await joinStore('Last Active Packer');
    const row = () => owner.agent.get('/api/seller/staff').then((r) => r.body.staff.find((s) => s.id === packer.user.id));
    expect((await packer.agent.get('/api/seller/orders')).status).toBe(200);
    // Written in the background; give it a moment.
    await new Promise((r) => setTimeout(r, 300));
    const seen = (await row()).lastActiveAt;
    expect(seen).toBeTruthy();
    expect(Date.now() - new Date(seen).getTime()).toBeLessThan(60_000);
    expect((await owner.agent.get('/api/seller/staff')).body.staff.find((s) => s.role === 'OWNER').lastActiveAt).toBeNull();
  });

  it('member details: role, what it allows, who added them; only the owner can see them', async () => {
    const packer = await joinStore('Detail Packer');
    const res = await owner.agent.get(`/api/seller/staff/${packer.user.id}`);
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ name: 'Detail Packer', roleName: 'Orders & packing', addedBy: owner.user.name, pausedAt: null });
    expect(res.body.member.can.map((c) => c.key)).toContain('orders.fulfil');
    expect(res.body.member.can.map((c) => c.key)).not.toContain('finance.view');
    expect((await packer.agent.get(`/api/seller/staff/${packer.user.id}`)).status).toBe(403);
    const other = await ctx.register('seller', { storeName: 'Someone Else' });
    await ctx.approveAll();
    expect((await other.agent.get(`/api/seller/staff/${packer.user.id}`)).status).toBe(404);
  });

  it('a paused member keeps their role but can’t open the store or get its notices until resumed; they are told', async () => {
    const packer = await joinStore('Paused Packer');
    expect((await packer.agent.get('/api/seller/orders')).status).toBe(200);
    const paused = await owner.agent.post(`/api/seller/staff/${packer.user.id}/pause`).send({});
    expect(paused.status, JSON.stringify(paused.body)).toBe(200);
    expect(paused.body.pausedAt).toBeTruthy();
    expect(await notices(packer.user.id, 'Your team access is paused')).toBe(1);

    // Their existing session stops working in the store at once.
    expect((await packer.agent.get('/api/seller/orders')).status).toBe(403);
    const me = (await packer.agent.get('/api/auth/me')).body.user;
    expect(me.stores).toEqual([]);
    expect(me.pausedTeams).toEqual([expect.objectContaining({ kind: 'store', id: storeId, name: 'Pause Test Store' })]);
    // Store notices skip them while paused.
    const { notifyStoreOwners } = await import('../apps/api/src/lib/audit.js');
    const before = await ctx.prisma.notification.count({ where: { userId: packer.user.id } });
    await notifyStoreOwners(ctx.prisma, storeId, { title: 'New order', body: 'x', link: '/seller/orders' }, { permission: 'orders.view' });
    expect(await ctx.prisma.notification.count({ where: { userId: packer.user.id } })).toBe(before);

    // The owner still sees them, marked paused, with their role.
    const row = (await owner.agent.get('/api/seller/staff')).body.staff.find((s) => s.id === packer.user.id);
    expect(row).toMatchObject({ roleName: 'Orders & packing' });
    expect(row.pausedAt).toBeTruthy();
    expect((await owner.agent.get(`/api/seller/staff/${packer.user.id}`)).body.member.pausedBy).toBe(owner.user.name);

    // Pausing twice changes nothing; resuming gives access back.
    expect((await owner.agent.post(`/api/seller/staff/${packer.user.id}/pause`).send({})).status).toBe(200);
    expect(await notices(packer.user.id, 'Your team access is paused')).toBe(1);
    expect((await owner.agent.post(`/api/seller/staff/${packer.user.id}/resume`).send({})).status).toBe(200);
    expect(await notices(packer.user.id, 'Your team access is back')).toBe(1);
    expect((await packer.agent.get('/api/seller/orders')).status).toBe(200);
    expect((await packer.agent.get('/api/auth/me')).body.user.pausedTeams).toEqual([]);
    const audit = await ctx.prisma.auditLog.findMany({ where: { entityId: storeId, action: { in: ['seller.staff-paused', 'seller.staff-resumed'] } } });
    expect(audit.map((a) => a.action).sort()).toEqual(['seller.staff-paused', 'seller.staff-resumed']);
  });

  it('the owner can’t be paused, and staff can’t pause anyone', async () => {
    const manager = await joinStore('Manager Who Tries', roles.MANAGER.id);
    expect((await owner.agent.post(`/api/seller/staff/${owner.user.id}/pause`).send({})).status).toBe(409);
    expect((await manager.agent.post(`/api/seller/staff/${owner.user.id}/pause`).send({})).status).toBe(403);
    await expect(ctx.prisma.sellerMember.update({ where: { storeId_userId: { storeId, userId: owner.user.id } }, data: { pausedAt: new Date() } })).rejects.toThrow();
  });

  it('a removed member is told and their session leaves the store at once', async () => {
    const packer = await joinStore('Removed Packer');
    expect((await owner.agent.delete(`/api/seller/staff/${packer.user.id}`)).status).toBe(200);
    expect(await notices(packer.user.id, 'You were removed from a team')).toBe(1);
    expect((await packer.agent.get('/api/seller/orders')).status).toBe(403);
    expect(await ctx.prisma.session.count({ where: { userId: packer.user.id, activeStoreId: storeId } })).toBe(0);
    expect((await owner.agent.delete(`/api/seller/staff/${packer.user.id}`)).status).toBe(404);
    expect((await owner.agent.delete(`/api/seller/staff/${owner.user.id}`)).status).toBe(409);
  });
});

describe('business team', () => {
  it('pause and resume a buyer; last active shows on the team list; role changes and removal are told', async () => {
    const buyer = await joinBusiness('Paused Buyer');
    expect((await buyer.agent.get('/api/business/purchase-orders')).status).toBe(200);
    await new Promise((r) => setTimeout(r, 300));
    const row = () => bizOwner.agent.get('/api/business/overview').then((r) => r.body.members.find((m) => m.id === buyer.user.id));
    expect((await row()).lastActiveAt).toBeTruthy();

    expect((await bizOwner.agent.post(`/api/business/members/${buyer.user.id}/pause`).send({})).status).toBe(200);
    expect((await buyer.agent.get('/api/business/purchase-orders')).status).toBe(403);
    expect((await buyer.agent.get('/api/auth/me')).body.user.pausedTeams).toEqual([expect.objectContaining({ kind: 'business', id: orgId })]);
    expect((await row()).pausedAt).toBeTruthy();
    expect((await bizOwner.agent.post(`/api/business/members/${bizOwner.user.id}/pause`).send({})).status).toBe(409);
    expect((await bizOwner.agent.post(`/api/business/members/${buyer.user.id}/resume`).send({})).status).toBe(200);
    expect((await buyer.agent.get('/api/business/purchase-orders')).status).toBe(200);

    expect((await bizOwner.agent.patch(`/api/business/members/${buyer.user.id}`).send({ role: 'APPROVER' })).status).toBe(200);
    expect(await notices(buyer.user.id, 'Your role changed')).toBe(1);
    expect((await bizOwner.agent.delete(`/api/business/members/${buyer.user.id}`)).status).toBe(200);
    expect(await notices(buyer.user.id, 'You were removed from a team')).toBe(1);
    expect((await buyer.agent.get('/api/business/purchase-orders')).status).toBe(403);
  });

  it('a paused approver isn’t asked to approve purchase orders', async () => {
    const approver = await joinBusiness('Paused Approver', 'APPROVER');
    await bizOwner.agent.post(`/api/business/members/${approver.user.id}/pause`).send({});
    const { notifyOrgApprovers } = await import('../apps/api/src/lib/audit.js');
    const before = await ctx.prisma.notification.count({ where: { userId: approver.user.id } });
    await notifyOrgApprovers(ctx.prisma, orgId, { title: 'Approval needed', body: 'x', link: '/business/purchase-orders' });
    expect(await ctx.prisma.notification.count({ where: { userId: approver.user.id } })).toBe(before);
  });
});
