// Two-step sign-in (authenticator app) for any account: setup, signing in with a code, recovery codes, and the limits
// on guessing and reusing codes. Staff and Admin rules are in two-step-staff.test.js.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext } from './setup/context.js';
import { totp } from '../apps/api/src/lib/totp.js';

const PASSWORD = 'Correct horse battery 9';
let ctx;
beforeAll(async () => { ctx = await createContext({ demo: false }); });
afterAll(async () => { await ctx?.close(); });

const login = (email, path = '/api/auth/login', agent = ctx.agent()) => agent.post(path).send({ email, password: PASSWORD }).then((res) => ({ res, agent }));
const verify = (agent, challenge, body) => agent.post('/api/auth/two-step/verify').send({ challenge, ...body });

/** A customer with two-step sign-in on. */
async function withTwoStep() {
  const p = await ctx.register();
  const { secret, recoveryCodes } = await ctx.enableTwoStep(p.agent);
  return { ...p, secret, recoveryCodes };
}

describe('setting it up', () => {
  it('needs a correct code before it turns on; then gives 10 recovery codes and signs out other devices', async () => {
    const p = await ctx.register();
    const other = (await login(p.email)).agent;
    const setup = await p.agent.post('/api/auth/two-step/setup').send({});
    expect(setup.status).toBe(200);
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\/IBazzzar%3A.+\?secret=[A-Z2-7]+&issuer=IBazzzar/);
    expect(setup.body.qrSvg).toMatch(/^<svg/);
    // Not on yet, and the secret is stored encrypted.
    const row = await ctx.prisma.user.findUnique({ where: { id: p.user.id } });
    expect(row.totpEnabledAt).toBeNull();
    expect(row.totpSecretEnc).not.toContain(setup.body.secret);
    expect((await p.agent.post('/api/auth/two-step/enable').send({ code: '000000' })).status).toBe(400);
    const on = await p.agent.post('/api/auth/two-step/enable').send({ code: totp(setup.body.secret) });
    expect(on.status).toBe(200);
    expect(on.body.recoveryCodes).toHaveLength(10);
    expect(new Set(on.body.recoveryCodes).size).toBe(10);
    expect((await p.agent.get('/api/auth/me')).body.user).toMatchObject({ mfaEnabled: true, mfaRequired: false });
    expect((await other.get('/api/auth/me')).status).toBe(401);
    expect(await ctx.prisma.emailOutbox.count({ where: { userId: p.user.id, kind: 'security.two-step-on' } })).toBe(1);
    expect((await p.agent.get('/api/auth/two-step')).body).toMatchObject({ enabled: true, required: false, recoveryCodesLeft: 10 });
  });
});

describe('signing in with a code', () => {
  it('the password alone gives no session; the right code does', async () => {
    const p = await withTwoStep();
    const { res, agent } = await login(p.email);
    expect(res.body).toMatchObject({ mfaRequired: true });
    expect(res.body.challenge).toMatch(/^[a-f0-9]{64}$/);
    expect(res.body).not.toHaveProperty('user');
    expect(res.headers['set-cookie']?.some((c) => c.startsWith('ib_session=')) ?? false).toBe(false);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    const ok = await verify(agent, res.body.challenge, { code: ctx.twoStepCode(p.secret, 1) });
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe(p.email);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    // The challenge is used up.
    expect((await verify(ctx.agent(), res.body.challenge, { code: ctx.twoStepCode(p.secret, 1) })).body.fields).toEqual({ challenge: 'restart' });
  });

  it('a code can be used only once', async () => {
    const p = await withTwoStep();
    const code = ctx.twoStepCode(p.secret, 1);
    const first = await login(p.email);
    expect((await verify(first.agent, first.res.body.challenge, { code })).status).toBe(200);
    const second = await login(p.email);
    expect((await verify(second.agent, second.res.body.challenge, { code })).status).toBe(401);
  });

  it('five wrong codes end the attempt; an expired attempt must start over', async () => {
    const p = await withTwoStep();
    const { res, agent } = await login(p.email);
    for (let i = 4; i >= 1; i--) {
      const wrong = await verify(agent, res.body.challenge, { code: '123456' === ctx.twoStepCode(p.secret, 1) ? '654321' : '123456' });
      expect(wrong.status).toBe(401);
      expect(wrong.body.error).toContain(`${i} ${i === 1 ? 'try' : 'tries'} left`);
    }
    const last = await verify(agent, res.body.challenge, { code: '000001' });
    expect(last.body.fields).toEqual({ challenge: 'restart' });
    expect((await verify(agent, res.body.challenge, { code: ctx.twoStepCode(p.secret, 1) })).body.fields).toEqual({ challenge: 'restart' });
    expect(await ctx.prisma.auditLog.count({ where: { actorId: p.user.id, action: 'user.two-step-failed' } })).toBe(5);

    const late = await login(p.email);
    await ctx.prisma.mfaChallenge.updateMany({ where: { userId: p.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await verify(late.agent, late.res.body.challenge, { code: ctx.twoStepCode(p.secret, 1) })).body.fields).toEqual({ challenge: 'restart' });
  });

  it('a recovery code works once and the owner is told', async () => {
    const p = await withTwoStep();
    const [code] = p.recoveryCodes;
    const a = await login(p.email);
    expect((await verify(a.agent, a.res.body.challenge, { recoveryCode: code.toUpperCase() })).status).toBe(200);
    const b = await login(p.email);
    expect((await verify(b.agent, b.res.body.challenge, { recoveryCode: code })).status).toBe(401);
    expect((await a.agent.get('/api/auth/two-step')).body.recoveryCodesLeft).toBe(9);
    expect(await ctx.prisma.notification.count({ where: { userId: p.user.id, title: 'A recovery code was used to sign in' } })).toBe(1);
  });

  it('turning it off needs the password and a code; new recovery codes replace the old ones', async () => {
    const p = await withTwoStep();
    expect((await p.agent.post('/api/auth/two-step/disable').send({ password: 'wrong password!!', code: ctx.twoStepCode(p.secret, 1) })).status).toBe(401);
    expect((await p.agent.post('/api/auth/two-step/disable').send({ password: PASSWORD, code: '000000' })).status).toBe(400);
    const renewed = await p.agent.post('/api/auth/two-step/recovery-codes').send({ code: ctx.twoStepCode(p.secret, 1) });
    expect(renewed.body.recoveryCodes).toHaveLength(10);
    const old = await login(p.email);
    expect((await verify(old.agent, old.res.body.challenge, { recoveryCode: p.recoveryCodes[0] })).status).toBe(401);
    expect((await p.agent.post('/api/auth/two-step/disable').send({ password: PASSWORD, code: ctx.twoStepCode(p.secret, -1) })).status).toBe(400); // older than the last code used
    const off = await ctx.agent().post('/api/auth/login').send({ email: p.email, password: PASSWORD });
    expect(off.body.mfaRequired).toBe(true);
    const fresh = await login(p.email);
    const s = await verify(fresh.agent, fresh.res.body.challenge, { recoveryCode: renewed.body.recoveryCodes[0] });
    expect(s.status).toBe(200);
    // A minute later the app shows a newer code (simulated: the last used step moves back).
    await ctx.prisma.user.update({ where: { id: p.user.id }, data: { totpLastStep: 0 } });
    expect((await fresh.agent.post('/api/auth/two-step/disable').send({ password: PASSWORD, code: ctx.twoStepCode(p.secret, 0) })).status).toBe(200);
    expect((await ctx.agent().post('/api/auth/login').send({ email: p.email, password: PASSWORD })).body.user.email).toBe(p.email);
  });
});
