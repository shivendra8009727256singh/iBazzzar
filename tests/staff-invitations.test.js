// Inviting people to IBazzzar's staff (team feature, phase 6). The link gives the roles but never opens the console: that
// always takes the password and the emailed code.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, nextPhone } from './setup/context.js';
import { sha256 } from '../apps/api/src/lib/security.js';

const PASSWORD = 'Correct horse battery 9';
let ctx; let admin;
beforeAll(async () => { ctx = await createContext(); admin = await ctx.admin(); });
afterAll(async () => { await ctx?.close(); });

const email = () => `staff-${Math.random().toString(36).slice(2, 8)}@example.test`;
const invite = (address, roles = ['SUPPORT'], by = admin.agent) => by.post('/api/admin/staff/invitations').send({ email: address, roles });
async function linkFor(address) {
  const mail = await ctx.prisma.emailOutbox.findFirst({ where: { to: address, kind: 'staff.invitation' }, orderBy: { createdAt: 'desc' } });
  return mail.text.match(/\/join\/staff\/([a-f0-9]{64})/)[1];
}
const url = (token, action = '') => `/api/staff-invitations/${token}${action && `/${action}`}`;
const details = () => ({ name: 'New Colleague', phone: nextPhone(), password: PASSWORD, acceptTerms: true });
const rolesOf = async (address) => (await ctx.prisma.userRole.findMany({ where: { user: { email: address } } })).map((r) => r.role).sort();
const allowResend = (id) => ctx.prisma.staffInvitation.update({ where: { id }, data: { sentAt: new Date(Date.now() - 120_000) } });

describe('sending', () => {
  it('the email has a link that lasts 3 days; only its hash is stored', async () => {
    const address = email();
    const res = await invite(address, ['SUPPORT', 'OPERATIONS']);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(JSON.stringify(res.body)).not.toMatch(/[a-f0-9]{64}/);
    const token = await linkFor(address);
    const row = await ctx.prisma.staffInvitation.findFirst({ where: { email: address } });
    expect(row.tokenHash).toBe(sha256(token));
    expect((row.expiresAt - Date.now()) / 86_400_000).toBeCloseTo(3, 1);
    const view = (await ctx.agent().get(url(token))).body.invitation;
    expect(view).toMatchObject({ email: address, hasAccount: false, signedInAs: null, invitedBy: 'Founder' });
    expect(view.roles.map((r) => r.id)).toEqual(['OPERATIONS', 'SUPPORT']);
    expect(view.can).toContain('Answer support tickets');
    expect(view.can).not.toContain('Manage staff roles and permissions');
  });

  it('the Admin role can’t be offered, by the API or the database', async () => {
    for (const roles of [['ADMIN'], ['SUPPORT', 'ADMIN'], [], ['OWNER']]) expect((await invite(email(), roles)).status, roles.join()).toBe(400);
    const row = { email: email(), invitedBy: admin.user.id, expiresAt: new Date(Date.now() + 1e6) };
    await expect(ctx.prisma.staffInvitation.create({ data: { ...row, roles: ['ADMIN'] } })).rejects.toThrow();
    await expect(ctx.prisma.staffInvitation.create({ data: { ...row, roles: [] } })).rejects.toThrow();
  });

  it('only the Admin invites, resends or withdraws', async () => {
    const sent = (await invite(email())).body.invitation;
    const ops = await ctx.staff('OPERATIONS');
    const shopper = await ctx.register();
    for (const who of [ops, shopper]) {
      expect((await invite(email(), ['SUPPORT'], who.agent)).status).toBe(403);
      expect((await who.agent.post(`/api/admin/staff/invitations/${sent.id}/resend`).send({})).status).toBe(403);
      expect((await who.agent.delete(`/api/admin/staff/invitations/${sent.id}`)).status).toBe(403);
      expect((await who.agent.get('/api/admin/staff')).status).toBe(403);
    }
  });

  it('not twice to the same address, not to someone already on the staff; two at once make one', async () => {
    const address = email();
    const both = await Promise.all([invite(address), invite(address)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await invite((await ctx.staff('FINANCE')).email)).status).toBe(409);
    expect((await invite(admin.email)).status).toBe(409);
  });

  it('sending again replaces the link, once a minute and 10 times at most; withdrawing ends it', async () => {
    const address = email();
    const { id } = (await invite(address)).body.invitation;
    const first = await linkFor(address);
    const resend = () => admin.agent.post(`/api/admin/staff/invitations/${id}/resend`).send({});
    expect((await resend()).status).toBe(429);
    await allowResend(id);
    expect((await resend()).status).toBe(200);
    const second = await linkFor(address);
    expect((await ctx.agent().get(url(first))).status).toBe(404);
    expect((await ctx.agent().get(url(second))).status).toBe(200);
    await ctx.prisma.staffInvitation.update({ where: { id }, data: { sends: 10, sentAt: new Date(0) } });
    expect((await resend()).status).toBe(429);
    expect((await admin.agent.delete(`/api/admin/staff/invitations/${id}`)).status).toBe(200);
    expect((await ctx.agent().post(url(second, 'join')).send(details())).status).toBe(404);
    expect((await resend()).status).toBe(409);
  });
});

describe('someone new', () => {
  it('gets an account and the roles, but no session: the console needs the password and the emailed code', async () => {
    const address = email();
    await invite(address, ['SUPPORT']);
    const token = await linkFor(address);
    const agent = ctx.agent();
    const res = await agent.post(url(token, 'join')).send({ ...details(), roles: ['ADMIN'], email: 'other@example.test' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(await rolesOf(address)).toEqual(['SUPPORT']);
    expect((await agent.get('/api/admin/meta')).status).toBe(401);
    expect(await ctx.prisma.session.count({ where: { user: { email: address } } })).toBe(0);
    // Used: it can't be used again.
    expect((await ctx.agent().post(url(token, 'join')).send(details())).status).toBe(404);
    await ctx.signInWithEmailCode(agent, '/api/auth/login', address, PASSWORD);
    expect((await agent.get('/api/admin/meta')).body.roles).toEqual(['SUPPORT']);
    expect(await ctx.prisma.notification.count({ where: { userId: admin.user.id, title: 'Staff invitation accepted' } })).toBeGreaterThan(0);
    const listed = (await admin.agent.get('/api/admin/staff')).body;
    expect(listed.staff.find((s) => s.email === address)).toMatchObject({ roles: ['SUPPORT'], lastActiveAt: expect.any(String) });
    expect(listed.staff[0].roles).toContain('ADMIN');
    expect(JSON.stringify(listed)).not.toContain('tokenHash');
  });

  it('two uses of the link at the same moment make one account', async () => {
    const address = email();
    await invite(address);
    const token = await linkFor(address);
    const both = await Promise.all([1, 2].map(() => ctx.agent().post(url(token, 'join')).send(details())));
    expect(both.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await rolesOf(address)).toEqual(['SUPPORT']);
  });

  it('the form is checked, and a short password refused', async () => {
    const address = email();
    await invite(address);
    const token = await linkFor(address);
    expect((await ctx.agent().post(url(token, 'join')).send({ ...details(), password: 'short' })).status).toBe(400);
    expect((await ctx.agent().post(url(token, 'join')).send({ ...details(), acceptTerms: false })).status).toBe(400);
    expect(await rolesOf(address)).toEqual([]);
  });
});

describe('someone with an account', () => {
  it('accepts when signed in to it; every old session ends and staff work starts with a new sign-in', async () => {
    const person = await ctx.register();
    await invite(person.email, ['FINANCE']);
    const token = await linkFor(person.email);
    expect((await ctx.agent().get(url(token))).body.invitation.hasAccount).toBe(true);
    expect((await ctx.agent().post(url(token, 'join')).send(details())).status).toBe(409);
    expect((await ctx.agent().post(url(token, 'accept')).send({})).status).toBe(401);
    // A forwarded link: another account can't use it.
    const stranger = await ctx.register();
    expect((await stranger.agent.get(url(token))).body.invitation.signedInAs.matches).toBe(false);
    expect((await stranger.agent.post(url(token, 'accept')).send({})).status).toBe(403);
    expect(await rolesOf(stranger.email)).toEqual([]);
    expect((await person.agent.post(url(token, 'accept')).send({})).status).toBe(200);
    expect(await rolesOf(person.email)).toEqual(['FINANCE']);
    expect(await ctx.prisma.session.count({ where: { userId: person.user.id } })).toBe(0);
  });

  it('a suspended person can’t be invited', async () => {
    const person = await ctx.register();
    await ctx.prisma.user.update({ where: { id: person.user.id }, data: { status: 'SUSPENDED' } });
    expect((await invite(person.email)).status).toBe(409);
  });
});

describe('links that end', () => {
  it('declined, expired, or sent by someone who is no longer the Admin', async () => {
    const a = email(); await invite(a);
    const t1 = await linkFor(a);
    expect((await ctx.agent().post(url(t1, 'decline')).send({})).status).toBe(200);
    expect((await ctx.agent().post(url(t1, 'join')).send(details())).status).toBe(404);
    const b = email(); await invite(b);
    await ctx.prisma.staffInvitation.updateMany({ where: { email: b }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await ctx.agent().post(url(await linkFor(b), 'join')).send(details())).status).toBe(410);
    expect((await invite(b)).status).toBe(201); // expired: can be invited afresh
    const former = await ctx.register();
    const c = email(); await invite(c);
    await ctx.prisma.staffInvitation.updateMany({ where: { email: c }, data: { invitedBy: former.user.id } });
    expect((await ctx.agent().post(url(await linkFor(c), 'join')).send(details())).status).toBe(404);
    expect(await rolesOf(c)).toEqual([]);
    for (const bad of ['a'.repeat(64), 'nope', '%27']) expect((await ctx.agent().get(url(bad))).status).toBe(404);
  });

  it('a staff link doesn’t work as a store or business link, nor the other way round', async () => {
    const a = email(); await invite(a);
    expect((await ctx.agent().get(`/api/invitations/${await linkFor(a)}`)).status).toBe(404);
    const biz = await ctx.register('business'); await ctx.approveAll();
    const b = email(); await biz.agent.post('/api/business/members').send({ email: b, role: 'BUYER' });
    const mail = await ctx.prisma.emailOutbox.findFirst({ where: { to: b } });
    expect((await ctx.agent().post(url(mail.text.match(/join\/([a-f0-9]{64})/)[1], 'join')).send(details())).status).toBe(404);
  });
});

describe('changing and ending staff access', () => {
  it('the person is told, signed out, and the change is logged with what it was before', async () => {
    const s = await ctx.staff('SUPPORT');
    const set = (roles) => admin.agent.put(`/api/admin/users/${s.user.id}/roles`).send({ roles });
    expect((await set(['SUPPORT'])).status).toBe(200); // nothing changed: not signed out
    expect((await s.agent.get('/api/admin/meta')).status).toBe(200);
    expect((await set(['FINANCE', 'SUPPORT'])).status).toBe(200);
    expect((await s.agent.get('/api/admin/meta')).status).toBe(401);
    expect((await set([])).status).toBe(200);
    const told = (await ctx.prisma.notification.findMany({ where: { userId: s.user.id } })).map((n) => n.title);
    expect(told).toContain('Your IBazzzar staff roles changed'); expect(told).toContain('Your IBazzzar staff access has ended');
    const last = await ctx.prisma.auditLog.findFirst({ where: { action: 'user.roles-changed', entityId: s.user.id }, orderBy: { createdAt: 'desc' } });
    expect(last.metadata).toEqual({ roles: [], before: ['FINANCE', 'SUPPORT'] });
  });
});
