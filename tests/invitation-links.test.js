// Team invitation links: the email carries a secret /join/<token> link. Someone new creates their account from it and
// joins in one step; someone with an account signs in and joins; nobody else can use it; links can be sent again
// (the old one stops working), expire, and are single-use.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, nextPhone } from './setup/context.js';
import { sha256 } from '../apps/api/src/lib/security.js';

const PASSWORD = 'Correct horse battery 9';
let ctx;
let owner; let storeId; let roles;
let bizOwner;
beforeAll(async () => {
  ctx = await createContext();
  owner = await ctx.register('seller', { storeName: 'Link Test Store' });
  bizOwner = await ctx.register('business');
  await ctx.approveAll();
  storeId = owner.user.stores[0].id;
  roles = Object.fromEntries((await owner.agent.get('/api/seller/roles')).body.roles.map((r) => [r.key ?? r.name, r]));
});
afterAll(async () => { await ctx?.close(); });

const email = () => `invitee-${Math.random().toString(36).slice(2, 8)}@example.test`;
/** The token in the latest invitation email to this address. */
async function linkFor(address) {
  const mail = await ctx.prisma.emailOutbox.findFirst({ where: { to: address, kind: 'team.invitation' }, orderBy: { createdAt: 'desc' } });
  const token = mail?.text.match(/\/join\/([a-f0-9]{64})/)?.[1];
  if (!token) throw new Error(`no join link emailed to ${address}`);
  return token;
}
const inviteToStore = (address, roleId = roles.ORDERS.id) => owner.agent.post('/api/seller/staff').send({ email: address, roleId });
const joinBody = (extra = {}) => ({ name: 'New Packer', phone: nextPhone(), password: PASSWORD, acceptTerms: true, ...extra });
const member = (userId) => ctx.prisma.sellerMember.findUnique({ where: { storeId_userId: { storeId, userId } }, include: { storeRole: true } });

describe('the emailed link', () => {
  it('the invitation email carries a join link; only its hash is stored, and it lasts 7 days', async () => {
    const address = email();
    expect((await inviteToStore(address)).status).toBe(201);
    const token = await linkFor(address);
    const inv = await ctx.prisma.teamInvitation.findFirst({ where: { email: address } });
    expect(inv.tokenHash).toBe(sha256(token));
    expect(JSON.stringify(inv)).not.toContain(token);
    const days = (inv.expiresAt - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9); expect(days).toBeLessThanOrEqual(7);
  });

  it('the join page shows the team, the role and what it allows, for a visitor without an account', async () => {
    const address = email();
    await inviteToStore(address);
    const { body } = await ctx.agent().get(`/api/invitations/${await linkFor(address)}`);
    expect(body.invitation).toMatchObject({ state: 'PENDING', kind: 'store', team: 'Link Test Store', role: 'Orders & packing', email: address, hasAccount: false, signedInAs: null });
    expect(body.invitation.can).toContain('Pack and ship orders, update tracking');
    expect(body.invitation.can).not.toContain('See sales figures, earnings and settlements');
  });

  it('an unknown or malformed link answers 404 and says nothing more', async () => {
    expect((await ctx.agent().get(`/api/invitations/${'a'.repeat(64)}`)).status).toBe(404);
    expect((await ctx.agent().get('/api/invitations/not-a-token')).status).toBe(404);
    expect((await ctx.agent().post(`/api/invitations/${'b'.repeat(64)}/join`).send(joinBody())).status).toBe(404);
  });
});

describe('someone new joins from the link', () => {
  it('creates their account, confirmed, joins with the role and is signed in — in one step; the link then stops working', async () => {
    const address = email();
    await inviteToStore(address);
    const token = await linkFor(address);
    const agent = ctx.agent();
    const res = await agent.post(`/api/invitations/${token}/join`).send(joinBody());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.kind).toBe('store');
    expect(res.body.user).toMatchObject({ email: address, activeStoreId: storeId });
    expect(res.body.user.emailVerifiedAt).toBeTruthy();
    expect(res.body.user.stores[0]).toMatchObject({ id: storeId, roleName: 'Orders & packing' });
    expect((await member(res.body.user.id)).storeRole.key).toBe('ORDERS');
    // Signed in and working at once, limited to the role.
    expect((await agent.get('/api/seller/orders')).status).toBe(200);
    expect((await agent.get('/api/seller/settlements')).status).toBe(403);
    // Single use.
    expect((await ctx.agent().get(`/api/invitations/${token}`)).status).toBe(404);
    expect((await ctx.agent().post(`/api/invitations/${token}/join`).send(joinBody())).status).toBe(404);
    // The owner is told.
    expect(await ctx.prisma.notification.count({ where: { userId: owner.user.id, title: 'Invitation accepted' } })).toBeGreaterThan(0);
  });

  it('the form checks the details: password, terms, a mobile number already in use', async () => {
    const address = email();
    await inviteToStore(address);
    const token = await linkFor(address);
    expect((await ctx.agent().post(`/api/invitations/${token}/join`).send(joinBody({ password: 'short' }))).status).toBe(400);
    expect((await ctx.agent().post(`/api/invitations/${token}/join`).send(joinBody({ acceptTerms: false }))).status).toBe(400);
    const taken = await ctx.register();
    const phone = (await ctx.prisma.user.findUnique({ where: { id: taken.user.id } })).phone;
    const dup = await ctx.agent().post(`/api/invitations/${token}/join`).send(joinBody({ phone }));
    expect(dup.status).toBe(409);
    expect(dup.body.fields.phone).toBeTruthy();
    // Nothing was created; the link still works.
    expect(await ctx.prisma.user.findUnique({ where: { email: address } })).toBeNull();
    expect((await ctx.agent().get(`/api/invitations/${token}`)).body.invitation.state).toBe('PENDING');
  });

  it('an address that already has an account must sign in instead', async () => {
    const existing = await ctx.register();
    await inviteToStore(existing.email);
    const token = await linkFor(existing.email);
    expect((await ctx.agent().get(`/api/invitations/${token}`)).body.invitation.hasAccount).toBe(true);
    const res = await ctx.agent().post(`/api/invitations/${token}/join`).send(joinBody());
    expect(res.status).toBe(409);
    expect(res.body.fields.state).toBe('HAS_ACCOUNT');
  });

  it('someone signed in to another account can’t create one from the link', async () => {
    const address = email();
    await inviteToStore(address);
    const other = await ctx.register();
    const res = await other.agent.post(`/api/invitations/${await linkFor(address)}/join`).send(joinBody());
    expect(res.status).toBe(409);
    expect(res.body.fields.state).toBe('SIGNED_IN');
  });
});

describe('someone with an account joins from the link', () => {
  it('joins once signed in with the invited account; the link confirms their email too', async () => {
    const person = await ctx.register();
    expect((await ctx.prisma.user.findUnique({ where: { id: person.user.id } })).emailVerifiedAt).toBeNull();
    await inviteToStore(person.email, roles.CATALOGUE.id);
    const token = await linkFor(person.email);
    expect((await ctx.agent().post(`/api/invitations/${token}/accept`).send({})).status).toBe(401);
    const view = (await person.agent.get(`/api/invitations/${token}`)).body.invitation;
    expect(view.signedInAs).toEqual({ email: person.email, matches: true });
    const res = await person.agent.post(`/api/invitations/${token}/accept`).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.user.activeStoreId).toBe(storeId);
    expect((await member(person.user.id)).storeRole.key).toBe('CATALOGUE');
    expect((await ctx.prisma.user.findUnique({ where: { id: person.user.id } })).emailVerifiedAt).not.toBeNull();
    expect((await person.agent.get('/api/seller/products')).status).toBe(200);
  });

  it('a forwarded link doesn’t let a different account in', async () => {
    const invited = await ctx.register();
    const stranger = await ctx.register();
    await inviteToStore(invited.email);
    const token = await linkFor(invited.email);
    expect((await stranger.agent.get(`/api/invitations/${token}`)).body.invitation.signedInAs).toEqual({ email: stranger.email, matches: false });
    const res = await stranger.agent.post(`/api/invitations/${token}/accept`).send({});
    expect(res.status).toBe(403);
    expect(res.body.error).toContain(invited.email);
    expect(await member(stranger.user.id)).toBeNull();
    // The invited person can still use it.
    expect((await invited.agent.post(`/api/invitations/${token}/accept`).send({})).status).toBe(200);
  });
});

describe('sending again, expiry, withdrawal and declining', () => {
  it('sending again gives a new link and the old one stops working; not twice within a minute', async () => {
    const address = email();
    const sent = await inviteToStore(address);
    const first = await linkFor(address);
    const id = sent.body.invitation.id;
    expect((await owner.agent.post(`/api/seller/invitations/${id}/resend`).send({})).status).toBe(429);
    await ctx.prisma.teamInvitation.update({ where: { id }, data: { sentAt: new Date(Date.now() - 120_000) } });
    const again = await owner.agent.post(`/api/seller/invitations/${id}/resend`).send({});
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.invitation).toMatchObject({ role: 'Orders & packing', sends: 2 });
    const second = await linkFor(address);
    expect(second).not.toBe(first);
    expect((await ctx.agent().get(`/api/invitations/${first}`)).status).toBe(404);
    expect((await ctx.agent().get(`/api/invitations/${second}`)).body.invitation.state).toBe('PENDING');
    // Inviting the same address again (with another role) is the same invitation with a fresh link.
    await ctx.prisma.teamInvitation.update({ where: { id }, data: { sentAt: new Date(Date.now() - 120_000) } });
    const reinvite = await inviteToStore(address, roles.SUPPORT.id);
    expect(reinvite.body.invitation.id).toBe(id);
    const third = await linkFor(address);
    expect(third).not.toBe(second);
    expect((await ctx.agent().get(`/api/invitations/${third}`)).body.invitation.role).toBe('Support');
    // Another store's owner can't resend it.
    const other = await ctx.register('seller', { storeName: 'Not Theirs' });
    await ctx.approveAll();
    expect((await other.agent.post(`/api/seller/invitations/${id}/resend`).send({})).status).toBe(404);
    // After 10 sends, neither "Send again" nor inviting the address again sends another email.
    await ctx.prisma.teamInvitation.update({ where: { id }, data: { sends: 10, sentAt: new Date(Date.now() - 120_000) } });
    const mails = await ctx.prisma.emailOutbox.count({ where: { to: address } });
    expect((await owner.agent.post(`/api/seller/invitations/${id}/resend`).send({})).status).toBe(429);
    expect((await inviteToStore(address)).status).toBe(429);
    expect(await ctx.prisma.emailOutbox.count({ where: { to: address } })).toBe(mails);
  });

  it('an expired link says so and can’t be used; a withdrawn one neither', async () => {
    const address = email();
    const sent = await inviteToStore(address);
    const token = await linkFor(address);
    await ctx.prisma.teamInvitation.update({ where: { id: sent.body.invitation.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await ctx.agent().get(`/api/invitations/${token}`)).body.invitation.state).toBe('EXPIRED');
    const late = await ctx.agent().post(`/api/invitations/${token}/join`).send(joinBody());
    expect(late.status).toBe(410);
    expect(late.body.fields.state).toBe('EXPIRED');

    const address2 = email();
    const sent2 = await inviteToStore(address2);
    const token2 = await linkFor(address2);
    expect((await owner.agent.delete(`/api/seller/invitations/${sent2.body.invitation.id}`)).status).toBe(200);
    expect((await ctx.agent().post(`/api/invitations/${token2}/join`).send(joinBody())).status).toBe(404);
  });

  it('the invited person can turn it down from the link; the owner is told', async () => {
    const address = email();
    await inviteToStore(address);
    const token = await linkFor(address);
    expect((await ctx.agent().post(`/api/invitations/${token}/decline`).send({})).status).toBe(200);
    expect((await ctx.prisma.teamInvitation.findFirst({ where: { email: address } })).status).toBe('DECLINED');
    expect(await ctx.prisma.notification.count({ where: { userId: owner.user.id, title: 'Invitation declined' } })).toBeGreaterThan(0);
    expect((await ctx.agent().post(`/api/invitations/${token}/join`).send(joinBody())).status).toBe(404);
  });
});

describe('business teams', () => {
  it('a business invitation link works the same way and gives the business role', async () => {
    const address = email();
    expect((await bizOwner.agent.post('/api/business/members').send({ email: address, role: 'APPROVER' })).status).toBe(201);
    const token = await linkFor(address);
    const view = (await ctx.agent().get(`/api/invitations/${token}`)).body.invitation;
    expect(view).toMatchObject({ kind: 'business', role: 'Approver' });
    expect(view.can).toContain('Approve purchase orders above the company’s limit');
    const agent = ctx.agent();
    const res = await agent.post(`/api/invitations/${token}/join`).send(joinBody({ name: 'New Approver' }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.kind).toBe('business');
    expect(res.body.user.organizations[0]).toMatchObject({ role: 'APPROVER' });
    expect((await agent.get('/api/business/purchase-orders')).status).toBe(200);
    // The owner can resend business invitations too.
    const again = email();
    const sent = await bizOwner.agent.post('/api/business/members').send({ email: again, role: 'BUYER' });
    await ctx.prisma.teamInvitation.update({ where: { id: sent.body.invitation.id }, data: { sentAt: new Date(Date.now() - 120_000) } });
    expect((await bizOwner.agent.post(`/api/business/invitations/${sent.body.invitation.id}/resend`).send({})).status).toBe(200);
  });
});
