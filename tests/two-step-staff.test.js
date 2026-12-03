// Two-step sign-in for staff and the Admin (required for them; the Admin resets a lost phone), and the per-account
// limit on wrong codes.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, ADMIN_PASSWORD } from './setup/context.js';

const PASSWORD = 'Correct horse battery 9';
let ctx;
let admin;
beforeAll(async () => {
  ctx = await createContext({ demo: false });
  admin = await ctx.admin();
});
afterAll(async () => { await ctx?.close(); });

const login = (email, path = '/api/auth/login', agent = ctx.agent()) => agent.post(path).send({ email, password: PASSWORD }).then((res) => ({ res, agent }));
const verify = (agent, challenge, body) => agent.post('/api/auth/two-step/verify').send({ challenge, ...body });

/** A customer with two-step sign-in on. */
async function withTwoStep() {
  const p = await ctx.register();
  const { secret, recoveryCodes } = await ctx.enableTwoStep(p.agent);
  return { ...p, secret, recoveryCodes };
}

describe('staff and the Admin', () => {
  it('staff powers stay off until two-step sign-in is set up, and it can’t be turned off for staff', async () => {
    const p = await ctx.register();
    await ctx.prisma.user.update({ where: { id: p.user.id }, data: { roles: { create: { role: 'OPERATIONS' } } } });
    const { res, agent } = await login(p.email);
    expect(res.body.user).toMatchObject({ staffRole: 'OPERATIONS', mfaRequired: true });
    const blocked = await agent.get('/api/admin/orders');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('Set up two-step sign-in to use staff tools.');
    const { secret } = await ctx.enableTwoStep(agent);
    expect((await agent.get('/api/admin/orders')).status).toBe(200);
    expect((await agent.post('/api/auth/two-step/disable').send({ password: PASSWORD, code: ctx.twoStepCode(secret, 1) })).status).toBe(409);
    // Next sign-in: code first, then a 12-hour session with staff powers.
    const again = await login(p.email);
    expect(again.res.body.mfaRequired).toBe(true);
    expect((await verify(again.agent, again.res.body.challenge, { code: ctx.twoStepCode(secret, 1) })).body.user.mfaRequired).toBe(false);
    expect((await again.agent.get('/api/admin/orders')).status).toBe(200);
    const [session] = await ctx.prisma.session.findMany({ where: { userId: p.user.id }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(12 * 3_600_000 + 60_000);
  });

  it('the Admin signs in with password then code', async () => {
    const agent = ctx.agent();
    const res = await agent.post('/api/auth/admin/login').send({ email: admin.email, password: ADMIN_PASSWORD });
    expect(res.body, JSON.stringify({ status: res.status, body: res.body })).toMatchObject({ mfaRequired: true });
    const ok = await verify(agent, res.body.challenge, { code: ctx.twoStepCode(admin.secret, 1) });
    expect(ok.status).toBe(200);
    expect(ok.body.user.staffRole).toBe('ADMIN');
    expect((await agent.get('/api/admin/dashboard')).status).toBe(200);
  });

  it('the Admin can reset a staff member’s lost phone; nobody else can, and not for the Admin account', async () => {
    const staff = await ctx.staff('FINANCE');
    const support = await ctx.staff('SUPPORT');
    expect((await support.agent.post(`/api/admin/users/${staff.user.id}/two-step-reset`).send({ reason: 'Lost phone, verified by call' })).status).toBe(403);
    expect((await admin.agent.post(`/api/admin/users/${staff.user.id}/two-step-reset`).send({})).status).toBe(400);
    expect((await admin.agent.post(`/api/admin/users/${admin.user.id}/two-step-reset`).send({ reason: 'Trying my own account' })).status).toBe(403);
    expect((await admin.agent.post(`/api/admin/users/${staff.user.id}/two-step-reset`).send({ reason: 'Lost phone, verified by video call' })).status).toBe(200);
    expect((await staff.agent.get('/api/auth/me')).status).toBe(401);
    const row = await ctx.prisma.user.findUnique({ where: { id: staff.user.id } });
    expect(row).toMatchObject({ totpEnabledAt: null, totpSecretEnc: null });
    expect(await ctx.prisma.recoveryCode.count({ where: { userId: staff.user.id } })).toBe(0);
    // Signs in with just the password, but staff tools are off until it is set up again.
    const back = await login(staff.email);
    expect(back.res.body.user.mfaRequired).toBe(true);
    expect((await back.agent.get('/api/admin/finance')).status).toBe(403);
    expect(await ctx.prisma.auditLog.count({ where: { action: 'user.two-step-reset', entityId: staff.user.id } })).toBe(1);
    expect((await admin.agent.get(`/api/admin/users/${staff.user.id}`)).body.user.twoStep).toBe(false);
  });
});

describe('guessing across attempts', () => {
  it('after 10 wrong codes in 15 minutes the account is locked and the owner is told', async () => {
    const p = await withTwoStep();
    for (let round = 0; round < 2; round++) {
      const { res, agent } = await login(p.email);
      for (let i = 0; i < 5; i++) await verify(agent, res.body.challenge, { code: ctx.twoStepCode(p.secret, 1) === '111111' ? '222222' : '111111' });
    }
    const row = await ctx.prisma.user.findUnique({ where: { id: p.user.id } });
    expect(row.lockedUntil.getTime()).toBeGreaterThan(Date.now());
    expect((await ctx.agent().post('/api/auth/login').send({ email: p.email, password: PASSWORD })).status).toBe(429);
    expect(await ctx.prisma.notification.count({ where: { userId: p.user.id, title: 'Sign-in paused after wrong codes' } })).toBe(1);
  });
});
