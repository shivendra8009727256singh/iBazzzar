// Store team roles: built-in roles in every store, the owner adjusting them and adding their own, each team member
// limited to what their role allows (checked on the server, on every request), and invitations that carry a role.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext } from './setup/context.js';
import { storeRoleDefaults, storeRoleKeys } from '../packages/shared/src/index.js';
import { notifyStoreOwners } from '../apps/api/src/lib/audit.js';

let ctx;
let owner; // store owner
let storeId;
let roles; // name → role from GET /api/seller/roles
beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('seller', { storeName: 'Roles Test Store' });
  await ctx.approveAll();
  storeId = owner.user.stores[0].id;
  roles = Object.fromEntries((await owner.agent.get('/api/seller/roles')).body.roles.map((r) => [r.key ?? r.name, r]));
});
afterAll(async () => { await ctx?.close(); });

/** A new account invited with `roleId`, accepted, and signed in again so its session has the store. */
async function teamMember(roleId) {
  const p = await ctx.register();
  const sent = await owner.agent.post('/api/seller/staff').send({ email: p.email, roleId });
  expect(sent.status, JSON.stringify(sent.body)).toBe(201);
  await ctx.acceptInvitations(p);
  return p;
}

describe('built-in roles', () => {
  it('every store starts with the five built-in roles and their default permissions', async () => {
    const { body } = await owner.agent.get('/api/seller/roles');
    expect(body.roles.map((r) => r.key)).toEqual(storeRoleKeys);
    for (const r of body.roles) {
      expect(r.builtIn).toBe(true);
      expect(r.customised).toBe(false);
      expect([...r.permissions].sort()).toEqual([...storeRoleDefaults[r.key].permissions].sort());
    }
    expect(body.permissions.length).toBeGreaterThan(10);
    // A store created straight in the database gets them too.
    const direct = await ctx.prisma.sellerStore.create({ data: { slug: `direct-${Date.now()}`, name: 'Direct', description: 'x', legalName: 'Direct', businessType: 'PROPRIETORSHIP', contactPhone: '9876500000', pickupAddress: {}, stateCode: '27', termsAcceptedAt: new Date() } });
    expect(await ctx.prisma.storeRole.count({ where: { storeId: direct.id } })).toBe(5);
  });

  it('a staff member always has a role of their own store (database rules)', async () => {
    const p = await ctx.register();
    // Added without a role (as code from before roles does): they become a Manager.
    const added = await ctx.prisma.sellerMember.create({ data: { storeId, userId: p.user.id, role: 'STAFF' }, include: { storeRole: true } });
    expect(added.storeRole.key).toBe('MANAGER');
    await ctx.prisma.sellerMember.delete({ where: { storeId_userId: { storeId, userId: p.user.id } } });
    // The owner has no role; a staff member's role can't be taken away.
    await expect(ctx.prisma.sellerMember.update({ where: { storeId_userId: { storeId, userId: owner.user.id } }, data: { storeRoleId: roles.MANAGER.id } })).rejects.toThrow();
    const other = await ctx.register('seller', { storeName: 'Someone Else' });
    const foreign = await ctx.prisma.storeRole.findFirst({ where: { storeId: other.user.stores[0].id, key: 'MANAGER' } });
    await expect(ctx.prisma.sellerMember.create({ data: { storeId, userId: p.user.id, role: 'STAFF', storeRoleId: foreign.id } })).rejects.toThrow();
  });
});

describe('what each role may do', () => {
  let packer;
  beforeAll(async () => { packer = await teamMember(roles.ORDERS.id); });

  it('the member’s account shows their role and permissions', async () => {
    const me = (await packer.agent.get('/api/auth/me')).body.user;
    expect(me.stores[0]).toMatchObject({ id: storeId, role: 'STAFF', roleName: 'Orders & packing' });
    expect(me.stores[0].permissions).toContain('orders.fulfil');
    expect(me.stores[0].permissions).not.toContain('products.manage');
    const ownerMe = (await owner.agent.get('/api/auth/me')).body.user;
    expect(ownerMe.stores[0]).toMatchObject({ role: 'OWNER', roleName: 'Owner' });
    expect(ownerMe.stores[0].permissions).toContain('finance.view');
  });

  it('a packer can see and work on orders, but not change products, see money, run deals or manage the team', async () => {
    expect((await packer.agent.get('/api/seller/orders')).status).toBe(200);
    expect((await packer.agent.get('/api/seller/returns')).status).toBe(200);
    expect((await packer.agent.get('/api/seller/products')).status).toBe(200);
    const refused = [
      ['post', '/api/seller/products'],
      ['get', '/api/seller/settlements'],
      ['get', '/api/seller/deals'],
      ['get', '/api/seller/rfqs'],
      ['get', '/api/seller/reviews'],
      ['patch', '/api/seller/store'],
      ['get', '/api/seller/staff'],
      ['get', '/api/seller/roles'],
      ['put', '/api/seller/payout-account'],
    ];
    for (const [method, url] of refused) {
      const res = await packer.agent[method](url).send({});
      expect(res.status, `${method} ${url}`).toBe(403);
    }
    // The refusal says why, in plain words.
    expect((await packer.agent.post('/api/seller/products').send({})).body.error).toMatch(/role in this store doesn’t allow you to change products/);
  });

  it('the overview hides money from roles that can’t see it', async () => {
    const forPacker = (await packer.agent.get('/api/seller/overview')).body;
    expect(forPacker.metrics.revenue30dPaise).toBeNull();
    expect(forPacker.metrics.payablePaise).toBeNull();
    expect(forPacker.series.every((d) => d.revenuePaise === null)).toBe(true);
    expect(forPacker.canSeeMoney).toBe(false);
    const forOwner = (await owner.agent.get('/api/seller/overview')).body;
    expect(forOwner.metrics.revenue30dPaise).toBe(0);
    expect(forOwner.canSeeMoney).toBe(true);
  });

  it('the owner widens a built-in role: it takes effect at once, holders are told, and it can be reset', async () => {
    const before = await ctx.prisma.notification.count({ where: { userId: packer.user.id } });
    const res = await owner.agent.patch(`/api/seller/roles/${roles.ORDERS.id}`).send({ permissions: [...storeRoleDefaults.ORDERS.permissions, 'reviews.view'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.role.customised).toBe(true);
    expect((await packer.agent.get('/api/seller/reviews')).status).toBe(200);
    expect(await ctx.prisma.notification.count({ where: { userId: packer.user.id } })).toBe(before + 1);

    const reset = await owner.agent.patch(`/api/seller/roles/${roles.ORDERS.id}`).send({ reset: true });
    expect(reset.body.role.customised).toBe(false);
    expect((await packer.agent.get('/api/seller/reviews')).status).toBe(403);
    // Built-in roles keep their names.
    expect((await owner.agent.patch(`/api/seller/roles/${roles.ORDERS.id}`).send({ name: 'Packers' })).status).toBe(400);
  });

  it('moving a member to another role changes what they can do; they are told', async () => {
    const res = await owner.agent.patch(`/api/seller/staff/${packer.user.id}`).send({ roleId: roles.ACCOUNTS.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await packer.agent.get('/api/seller/settlements')).status).toBe(200);
    expect((await packer.agent.post(`/api/seller/orders/00000000-0000-4000-8000-000000000000/pack`).send({})).status).toBe(403);
    const n = await ctx.prisma.notification.findFirst({ where: { userId: packer.user.id }, orderBy: { createdAt: 'desc' } });
    expect(n.body).toMatch(/You are now Accounts/);
    // The owner's place can't be changed, and a role must be this store's.
    expect((await owner.agent.patch(`/api/seller/staff/${owner.user.id}`).send({ roleId: roles.MANAGER.id })).status).toBe(404);
    const other = await ctx.register('seller', { storeName: 'Another Store' });
    await ctx.approveAll();
    const foreign = (await other.agent.get('/api/seller/roles')).body.roles[0];
    expect((await owner.agent.patch(`/api/seller/staff/${packer.user.id}`).send({ roleId: foreign.id })).status).toBe(404);
  });
});

describe('custom roles', () => {
  it('the owner creates one; what a permission needs is added; names must be unique; empty roles are refused', async () => {
    const res = await owner.agent.post('/api/seller/roles').send({ name: 'Photo editor', permissions: ['products.manage'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.role).toMatchObject({ name: 'Photo editor', builtIn: false, key: null });
    expect(res.body.role.permissions).toEqual(['products.view', 'products.manage']);
    expect((await owner.agent.post('/api/seller/roles').send({ name: '  photo EDITOR ', permissions: ['reviews.view'] })).status).toBe(409);
    expect((await owner.agent.post('/api/seller/roles').send({ name: 'Manager', permissions: ['reviews.view'] })).status).toBe(409);
    expect((await owner.agent.post('/api/seller/roles').send({ name: 'Nothing', permissions: [] })).status).toBe(400);
    expect((await owner.agent.post('/api/seller/roles').send({ name: 'Bad', permissions: ['payouts.manage'] })).status).toBe(400);
    expect((await owner.agent.post('/api/seller/roles').send({ name: 'owner', permissions: ['orders.view'] })).status).toBe(400);
  });

  it('a custom role in use can’t be deleted; once free it can; built-in roles never can', async () => {
    const role = (await owner.agent.post('/api/seller/roles').send({ name: 'Weekend helper', permissions: ['orders.view'] })).body.role;
    const helper = await teamMember(role.id);
    expect((await helper.agent.get('/api/seller/orders')).status).toBe(200);
    expect((await helper.agent.get('/api/seller/products')).status).toBe(403);
    expect((await owner.agent.delete(`/api/seller/roles/${role.id}`)).status).toBe(409);
    await owner.agent.patch(`/api/seller/staff/${helper.user.id}`).send({ roleId: roles.CATALOGUE.id });
    expect((await owner.agent.delete(`/api/seller/roles/${role.id}`)).status).toBe(200);
    expect((await owner.agent.delete(`/api/seller/roles/${roles.MANAGER.id}`)).status).toBe(400);
  });

  it('a role offered by a waiting invitation can’t be deleted', async () => {
    const role = (await owner.agent.post('/api/seller/roles').send({ name: 'Trainee', permissions: ['orders.view'] })).body.role;
    const p = await ctx.register();
    const sent = await owner.agent.post('/api/seller/staff').send({ email: p.email, roleId: role.id });
    expect(sent.body.invitation).toMatchObject({ role: 'Trainee', roleId: role.id });
    expect((await owner.agent.delete(`/api/seller/roles/${role.id}`)).status).toBe(409);
    // The invited person sees the role's name.
    await ctx.prisma.user.update({ where: { id: p.user.id }, data: { emailVerifiedAt: new Date() } });
    expect((await p.agent.get('/api/account/invitations')).body.invitations[0].role).toBe('Trainee');
  });
});

describe('notices reach the people who do the work', () => {
  it('a store notice goes to the owner and to members whose role handles it, not to everyone', async () => {
    const packer = await teamMember(roles.ORDERS.id);
    const cataloguer = await teamMember(roles.CATALOGUE.id);
    const count = (p) => ctx.prisma.notification.count({ where: { userId: p.user.id, title: 'New order to fulfil' } });
    const before = await Promise.all([owner, packer, cataloguer].map(count));
    await notifyStoreOwners(ctx.prisma, storeId, { title: 'New order to fulfil', body: 'Order X', link: '/seller/orders' }, { permission: 'orders.view' });
    const after = await Promise.all([owner, packer, cataloguer].map(count));
    expect(after.map((n, i) => n - before[i])).toEqual([1, 1, 0]);
  });
});

describe('invitations and roles', () => {
  it('an invitation without a role makes a Manager; another store’s role is refused', async () => {
    const p = await ctx.register();
    await owner.agent.post('/api/seller/staff').send({ email: p.email });
    await ctx.acceptInvitations(p);
    const m = await ctx.prisma.sellerMember.findUnique({ where: { storeId_userId: { storeId, userId: p.user.id } }, include: { storeRole: true } });
    expect(m.storeRole.key).toBe('MANAGER');
    const other = await ctx.register('seller', { storeName: 'Third Store' });
    await ctx.approveAll();
    const foreign = (await other.agent.get('/api/seller/roles')).body.roles[0];
    const q = await ctx.register();
    expect((await owner.agent.post('/api/seller/staff').send({ email: q.email, roleId: foreign.id })).status).toBe(404);
  });

  it('the team list shows each member’s role and the roles to choose from', async () => {
    const { body } = await owner.agent.get('/api/seller/staff');
    expect(body.staff.find((s) => s.role === 'OWNER')).toMatchObject({ roleName: 'Owner', roleId: null });
    expect(body.staff.filter((s) => s.role === 'STAFF').every((s) => s.roleName && s.roleId)).toBe(true);
    expect(body.roles.map((r) => r.name)).toEqual(expect.arrayContaining(['Manager', 'Catalogue', 'Orders & packing', 'Accounts', 'Support']));
  });

  it('role and team changes are in the audit log', async () => {
    const actions = (await ctx.prisma.auditLog.findMany({ where: { entityId: storeId }, select: { action: true } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['store.role-created', 'store.role-updated', 'store.role-deleted', 'seller.staff-role-changed']));
  });
});
