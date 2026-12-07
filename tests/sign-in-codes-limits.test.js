// Emailed sign-in codes, continued (its own context, so these requests don't share sign-in-codes.test.js's per-address
// limits): "send a new code", expiry, email failures, and the limits on guessing.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext } from './setup/context.js';

const PASSWORD = 'Correct horse battery 9';
let ctx;
beforeAll(async () => { ctx = await createContext({ demo: false }); });
afterAll(async () => { await ctx?.close(); });

const login = (email, path = '/api/auth/login', password = PASSWORD) => {
  const agent = ctx.agent();
  return agent.post(path).send({ email, password }).then((res) => ({ res, agent }));
};
const verify = (agent, challenge, code) => agent.post('/api/auth/two-step/verify').send({ challenge, code });
const wrong = (code) => (code === '000000' ? '111111' : '000000');
const lastMail = (email) => ctx.mails.filter((m) => m.to === email).at(-1);
async function staffPerson(role) {
  const p = await ctx.register();
  await ctx.prisma.user.update({ where: { id: p.user.id }, data: { roles: { create: { role } } } });
  return p;
}

describe('send a new code', () => {
  it('waits a minute, replaces the old code, extends the time, and stops after 5 emails', async () => {
    const p = await ctx.register();
    const { res, agent } = await login(p.email);
    const first = ctx.emailCode(p.email);
    const tooSoon = await agent.post('/api/auth/two-step/resend').send({ challenge: res.body.challenge });
    expect(tooSoon.status).toBe(429);
    expect(Number(tooSoon.body.fields.resendInSeconds)).toBeGreaterThan(50);
    const back = async () => ctx.prisma.mfaChallenge.updateMany({ where: { userId: p.user.id }, data: { codeSentAt: new Date(Date.now() - 61_000) } });
    await back();
    const again = await agent.post('/api/auth/two-step/resend').send({ challenge: res.body.challenge });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ ok: true, sentTo: expect.stringContaining('@example.test'), resendInSeconds: 60 });
    const second = ctx.emailCode(p.email);
    // Codes are random; if the new one happens to equal the old, the old-code check below is meaningless, so skip it.
    if (second !== first) expect((await verify(agent, res.body.challenge, first)).status).toBe(401);
    for (let i = 0; i < 3; i++) { await back(); expect((await agent.post('/api/auth/two-step/resend').send({ challenge: res.body.challenge })).status).toBe(200); }
    await back();
    const sixth = await agent.post('/api/auth/two-step/resend').send({ challenge: res.body.challenge });
    expect(sixth.status).toBe(429);
    expect(sixth.body.fields).toEqual({ challenge: 'restart' });
    expect((await verify(agent, res.body.challenge, ctx.emailCode(p.email))).status).toBe(200);
    // Unknown or used challenges can't be used to send email.
    expect((await ctx.agent().post('/api/auth/two-step/resend').send({ challenge: res.body.challenge })).body.fields).toEqual({ challenge: 'restart' });
    expect((await ctx.agent().post('/api/auth/two-step/resend').send({ challenge: 'f'.repeat(64) })).status).toBe(401);
  });

  it('a new code for staff still says “staff console”', async () => {
    const p = await staffPerson('SUPPORT');
    const { res, agent } = await login(p.email);
    await ctx.prisma.mfaChallenge.updateMany({ where: { userId: p.user.id }, data: { codeSentAt: new Date(Date.now() - 61_000) } });
    expect((await agent.post('/api/auth/two-step/resend').send({ challenge: res.body.challenge })).status).toBe(200);
    expect(lastMail(p.email).text).toContain('Signing in to: IBazzzar staff console');
  });

  it('an expired code asks for the password again', async () => {
    const p = await ctx.register();
    const { res, agent } = await login(p.email);
    await ctx.prisma.mfaChallenge.updateMany({ where: { userId: p.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const late = await verify(agent, res.body.challenge, ctx.emailCode(p.email));
    expect(late.status).toBe(401);
    expect(late.body.fields).toEqual({ challenge: 'restart' });
  });
});

describe('when email fails', () => {
  it('a failed send is reported, leaves no usable challenge, and the next try works', async () => {
    const p = await ctx.register();
    ctx.mailer.failNext = true;
    const { res } = await login(p.email);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('We couldn’t send your sign-in code. Please try again in a minute.');
    expect(await ctx.prisma.mfaChallenge.count({ where: { userId: p.user.id } })).toBe(0);
    const { agent } = await ctx.login(p.email);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });

  it('with email switched off, nobody can sign in and they are told why', async () => {
    const p = await ctx.register();
    ctx.mailer.configured = false;
    try {
      const { res } = await login(p.email);
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/email isn’t set up/);
    } finally { ctx.mailer.configured = true; }
  });
});

describe('guessing', () => {
  it('after 10 wrong codes in 15 minutes the account is locked and the owner is told', async () => {
    const p = await ctx.register();
    for (let round = 0; round < 2; round++) {
      const { res, agent } = await login(p.email);
      const code = ctx.emailCode(p.email);
      for (let i = 0; i < 5; i++) await verify(agent, res.body.challenge, wrong(code));
    }
    const row = await ctx.prisma.user.findUnique({ where: { id: p.user.id } });
    expect(row.lockedUntil.getTime()).toBeGreaterThan(Date.now());
    expect((await ctx.agent().post('/api/auth/login').send({ email: p.email, password: PASSWORD })).status).toBe(429);
    expect(await ctx.prisma.notification.count({ where: { userId: p.user.id, title: 'Sign-in paused after wrong codes' } })).toBe(1);
  });

  it('a used-up code (5 wrong tries) asks for the password again', async () => {
    const p = await ctx.register();
    const { res, agent } = await login(p.email);
    const code = ctx.emailCode(p.email);
    for (let i = 0; i < 4; i++) await verify(agent, res.body.challenge, wrong(code));
    const fifth = await verify(agent, res.body.challenge, wrong(code));
    expect(fifth.body.fields).toEqual({ challenge: 'restart' });
    expect((await verify(agent, res.body.challenge, code)).body.fields).toEqual({ challenge: 'restart' });
  });
});
