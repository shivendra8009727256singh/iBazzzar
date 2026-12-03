// Team invitations: nobody joins a business team or a store's staff without accepting, the invite form doesn't reveal
// who has an account, and only the person the invitation was sent to (with that email confirmed) can accept it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext } from './setup/context.js';

let ctx;
let owner;      // business owner (verified business)
let orgId;
let storeOwner; // seller store owner (approved store)
let storeId;
beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('business');
  storeOwner = await ctx.register('seller');
  await ctx.approveAll();
  orgId = owner.user.organizations[0].id;
  storeId = storeOwner.user.stores[0].id;
});
afterAll(async () => { await ctx?.close(); });

const verify = (p) => ctx.prisma.user.update({ where: { id: p.user.id }, data: { emailVerifiedAt: new Date() } });
const isMember = async (p) => Boolean(await ctx.prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId: p.user.id } } }));
const isStaff = async (p) => Boolean(await ctx.prisma.sellerMember.findUnique({ where: { storeId_userId: { storeId, userId: p.user.id } } }));
const inviteBiz = (email, role = 'BUYER') => owner.agent.post('/api/business/members').send({ email, role });
const mine = async (p) => (await p.agent.get('/api/account/invitations')).body.invitations;

describe('sending an invitation', () => {
  it('answers the same whether or not the address has an account, and adds nobody', async () => {
    const someone = await ctx.register();
    const known = await inviteBiz(someone.email);
    const unknown = await inviteBiz('nobody-here@example.test');
    expect(known.status).toBe(201);
    expect(unknown.status).toBe(201);
    expect(Object.keys(known.body.invitation).sort()).toEqual(Object.keys(unknown.body.invitation).sort());
    expect(known.body.invitation).not.toHaveProperty('name');
    // Both get an email; only the existing account gets an in-app notice too. Nobody is on the team yet.
    expect(await ctx.prisma.emailOutbox.count({ where: { kind: 'team.invitation', to: { in: [someone.email, 'nobody-here@example.test'] } } })).toBe(2);
    expect(await ctx.prisma.notification.count({ where: { userId: someone.user.id, title: 'Team invitation' } })).toBe(1);
    expect(await isMember(someone)).toBe(false);
  });

  it('re-inviting the same address reuses the invitation; own email and existing members are refused', async () => {
    const p = await ctx.register();
    const a = await inviteBiz(p.email, 'BUYER');
    const b = await inviteBiz(p.email, 'APPROVER');
    expect(b.body.invitation.id).toBe(a.body.invitation.id);
    expect(b.body.invitation.role).toBe('APPROVER');
    expect((await inviteBiz(owner.email)).status).toBe(409);
    await ctx.acceptInvitations(p);
    expect((await inviteBiz(p.email)).status).toBe(409);
  });

  it('only the owner of a verified team can invite, list or withdraw invitations', async () => {
    const buyer = await ctx.register();
    await inviteBiz(buyer.email);
    await ctx.acceptInvitations(buyer);
    expect((await buyer.agent.post('/api/business/members').send({ email: 'x@example.test', role: 'BUYER' })).status).toBe(403);
    expect((await buyer.agent.get('/api/business/invitations')).status).toBe(403);
    // A business still under review can't send invitations; neither can a store still under review.
    const fresh = await ctx.register('business');
    expect((await fresh.agent.post('/api/business/members').send({ email: 'y@example.test', role: 'BUYER' })).status).toBe(403);
    const freshStore = await ctx.register('seller');
    expect((await freshStore.agent.post('/api/seller/staff').send({ email: 'z@example.test' })).status).toBe(403);
  });

  it('caps how many invitations can wait at once', async () => {
    const other = await ctx.register('business');
    await ctx.approveAll();
    // 24 already waiting (written directly: sending them through the API would trip the per-minute write limit first).
    const organizationId = other.user.organizations[0].id;
    await ctx.prisma.teamInvitation.createMany({ data: Array.from({ length: 24 }, (_, i) => ({ organizationId, email: `bulk-${i}@example.test`, role: 'BUYER', invitedBy: other.user.id, expiresAt: new Date(Date.now() + 86_400_000) })) });
    expect((await other.agent.post('/api/business/members').send({ email: 'number-25@example.test', role: 'BUYER' })).status).toBe(201);
    const over = await other.agent.post('/api/business/members').send({ email: 'one-too-many@example.test', role: 'BUYER' });
    expect(over.status).toBe(429);
    expect(over.body.error).toMatch(/25 invitations waiting/);
  });
});

describe('answering an invitation', () => {
  it('the invited person accepts only after confirming their email, then joins with the invited role', async () => {
    const p = await ctx.register();
    await inviteBiz(p.email, 'APPROVER');
    const [inv] = await mine(p);
    expect(inv).toMatchObject({ kind: 'business', role: 'APPROVER', invitedBy: 'Test Person' });
    expect((await p.agent.post(`/api/account/invitations/${inv.id}/accept`).send({})).status).toBe(403);
    expect(await isMember(p)).toBe(false);
    await verify(p);
    expect((await p.agent.post(`/api/account/invitations/${inv.id}/accept`).send({})).status).toBe(200);
    const row = await ctx.prisma.organizationMember.findUnique({ where: { organizationId_userId: { organizationId: orgId, userId: p.user.id } } });
    expect(row.role).toBe('APPROVER');
    expect((await p.agent.post(`/api/account/invitations/${inv.id}/accept`).send({})).status).toBe(409);
    expect(await ctx.prisma.notification.count({ where: { userId: owner.user.id, title: 'Invitation accepted' } })).toBeGreaterThanOrEqual(1);
    expect(await mine(p)).toEqual([]);
  });

  it('nobody else can see, accept or decline it — not even an account registered with the address but not confirmed', async () => {
    const target = await ctx.register();
    await inviteBiz(target.email);
    const [inv] = await mine(target);
    const stranger = await ctx.register();
    await verify(stranger);
    expect(await mine(stranger)).toEqual([]);
    expect((await stranger.agent.post(`/api/account/invitations/${inv.id}/accept`).send({})).status).toBe(404);
    expect((await stranger.agent.post(`/api/account/invitations/${inv.id}/decline`).send({})).status).toBe(404);
    // An invitation for an address nobody has registered yet: whoever signs up with it must confirm it first.
    await inviteBiz('future-colleague@example.test');
    const squatter = await ctx.register('customer', { email: 'future-colleague@example.test' });
    const [waiting] = await mine(squatter);
    expect((await squatter.agent.post(`/api/account/invitations/${waiting.id}/accept`).send({})).status).toBe(403);
    expect(await isMember(squatter)).toBe(false);
  });

  it('declined, withdrawn and expired invitations can’t be accepted', async () => {
    const a = await ctx.register(); const b = await ctx.register(); const c = await ctx.register();
    for (const p of [a, b, c]) { await verify(p); await inviteBiz(p.email); }
    const [ia] = await mine(a); const [ib] = await mine(b); const [ic] = await mine(c);
    expect((await a.agent.post(`/api/account/invitations/${ia.id}/decline`).send({})).status).toBe(200);
    expect((await a.agent.post(`/api/account/invitations/${ia.id}/accept`).send({})).status).toBe(409);
    expect((await owner.agent.delete(`/api/business/invitations/${ib.id}`)).status).toBe(200);
    expect((await b.agent.post(`/api/account/invitations/${ib.id}/accept`).send({})).status).toBe(409);
    await ctx.prisma.teamInvitation.update({ where: { id: ic.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await mine(c)).toEqual([]);
    expect((await c.agent.post(`/api/account/invitations/${ic.id}/accept`).send({})).status).toBe(410);
    for (const p of [a, b, c]) expect(await isMember(p)).toBe(false);
    // The owner's list shows only invitations still waiting.
    const list = (await owner.agent.get('/api/business/invitations')).body.invitations.map((i) => i.id);
    expect(list).not.toContain(ia.id); expect(list).not.toContain(ib.id); expect(list).not.toContain(ic.id);
  });

  it('another team’s owner can’t withdraw this team’s invitations', async () => {
    const p = await ctx.register();
    const sent = await inviteBiz(p.email);
    expect((await storeOwner.agent.delete(`/api/seller/invitations/${sent.body.invitation.id}`)).status).toBe(404);
    const other = await ctx.register('business');
    await ctx.approveAll();
    expect((await other.agent.delete(`/api/business/invitations/${sent.body.invitation.id}`)).status).toBe(404);
    expect((await ctx.prisma.teamInvitation.findUnique({ where: { id: sent.body.invitation.id } })).status).toBe('PENDING');
  });
});

describe('store staff and leaving a team', () => {
  it('store staff join by accepting, and can leave; owners can’t leave their own team', async () => {
    const p = await ctx.register();
    const sent = await storeOwner.agent.post('/api/seller/staff').send({ email: p.email });
    expect(sent.status).toBe(201);
    expect((await storeOwner.agent.get('/api/seller/staff')).body.invitations.map((i) => i.id)).toContain(sent.body.invitation.id);
    expect(await isStaff(p)).toBe(false);
    await ctx.acceptInvitations(p);
    expect((await ctx.prisma.sellerMember.findUnique({ where: { storeId_userId: { storeId, userId: p.user.id } } })).role).toBe('STAFF');
    expect((await p.agent.get('/api/seller/orders')).status).toBe(200);
    expect((await p.agent.post('/api/seller/leave').send({})).status).toBe(200);
    expect(await isStaff(p)).toBe(false);
    expect((await p.agent.get('/api/seller/orders')).status).toBe(403);
    expect((await storeOwner.agent.post('/api/seller/leave').send({})).status).toBe(409);
  });

  it('business members can leave; the owner can’t', async () => {
    const p = await ctx.register();
    await inviteBiz(p.email);
    await ctx.acceptInvitations(p);
    expect(await isMember(p)).toBe(true);
    expect((await p.agent.post('/api/business/leave').send({})).status).toBe(200);
    expect(await isMember(p)).toBe(false);
    expect((await owner.agent.post('/api/business/leave').send({})).status).toBe(409);
  });
});
