// The Admin and staff sign in with their password and then a 6-digit code emailed to them (no authenticator app):
// the email, wrong and reused codes, "send a new code", expiry, email failures, sessions from before email codes, the
// per-account limit on wrong codes, and the Admin resetting a customer's authenticator app.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createContext, ADMIN_EMAIL, ADMIN_PASSWORD } from './setup/context.js';

const PASSWORD = 'Correct horse battery 9';
let ctx;
let admin;
beforeAll(async () => {
  ctx = await createContext({ demo: false });
  admin = await ctx.admin();
});
afterAll(async () => { await ctx?.close(); });

const login = (email, path = '/api/auth/login', password = PASSWORD) => {
  const agent = ctx.agent();
  return agent.post(path).send({ email, password }).then((res) => ({ res, agent }));
};
const verify = (agent, challenge, body) => agent.post('/api/auth/two-step/verify').send({ challenge, ...body });
const wrong = (code) => (code === '000000' ? '111111' : '000000');
const lastMail = (email) => ctx.mails.filter((m) => m.to === email).at(-1);
async function staffPerson(role) {
  const p = await ctx.register();
  await ctx.prisma.user.update({ where: { id: p.user.id }, data: { roles: { create: { role } } } });
  return p;
}

describe('the Admin', () => {
  it('signs in with password, then the code from a well-formed email; no session before the code', async () => {
    const before = ctx.mails.length;
    const { res, agent } = await login(ADMIN_EMAIL, '/api/auth/admin/login', ADMIN_PASSWORD);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ mfaRequired: true, method: 'email', challenge: expect.stringMatching(/^[a-f0-9]{64}$/), sentTo: 'fo*****@example.test', expiresInMinutes: 10, resendInSeconds: 60 });
    expect(res.headers['set-cookie']?.some((c) => c.startsWith('ib_session=') && !c.startsWith('ib_session=;'))).toBeFalsy();
    expect((await agent.get('/api/auth/me')).status).toBe(401);
    // One email, to the Admin, with the code in the subject, the text and the HTML, and a "never share" warning.
    expect(ctx.mails.length).toBe(before + 1);
    const mail = lastMail(ADMIN_EMAIL);
    const code = mail.subject.slice(0, 6);
    expect(mail.subject).toMatch(/^\d{6} is your IBazzzar sign-in code$/);
    expect(mail.text).toContain(`Your IBazzzar sign-in code is: ${code}`);
    expect(mail.text).toContain('It works once, for 10 minutes.');
    expect(mail.text).toContain('Signing in to: Admin console');
    expect(mail.html).toContain('Never share this code.');
    for (const d of code) expect(mail.html).toContain(`>${d}</td>`);
    // The code is stored only as a hash.
    const row = await ctx.prisma.mfaChallenge.findFirst({ where: { userId: admin.user.id }, orderBy: { createdAt: 'desc' } });
    expect(row.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row.codeHash).not.toContain(code);

    const bad = await verify(agent, res.body.challenge, { code: wrong(code) });
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe('That code isn’t right. 4 tries left.');
    expect((await verify(agent, res.body.challenge, { recoveryCode: 'abcd-efgh' })).status).toBe(401); // no recovery codes for email codes
    const ok = await verify(agent, res.body.challenge, { code });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ staffRole: 'ADMIN', mfaRequired: false });
    expect((await agent.get('/api/admin/dashboard')).status).toBe(200);
    // A 12-hour session; the code works once.
    const [session] = await ctx.prisma.session.findMany({ where: { userId: admin.user.id }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(session.mfaVerifiedAt).not.toBeNull();
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(12 * 3_600_000 + 60_000);
    expect((await verify(ctx.agent(), res.body.challenge, { code })).body.fields).toEqual({ challenge: 'restart' });
    expect(await ctx.prisma.auditLog.count({ where: { actorId: admin.user.id, action: 'admin.signed-in', metadata: { path: ['twoStep'], equals: 'email' } } })).toBeGreaterThanOrEqual(1);
  });

  it('a wrong password sends no email', async () => {
    const before = ctx.mails.length;
    expect((await login(ADMIN_EMAIL, '/api/auth/admin/login', 'Not the password 1')).res.status).toBe(401);
    expect(ctx.mails.length).toBe(before);
  });
});

describe('staff', () => {
  it('get an emailed code too, even if they once set up an authenticator app; they can’t set one up now', async () => {
    const p = await ctx.register();
    const { secret } = await ctx.enableTwoStep(p.agent); // set up while still a customer
    expect(secret).toBeTruthy();
    await ctx.prisma.user.update({ where: { id: p.user.id }, data: { roles: { create: { role: 'FINANCE' } } } });
    const { res, agent } = await login(p.email);
    expect(res.body).toMatchObject({ mfaRequired: true, method: 'email' });
    expect(lastMail(p.email).text).toContain('Signing in to: IBazzzar staff console');
    expect((await verify(agent, res.body.challenge, { code: ctx.twoStepCode(secret, 1) })).status).toBe(401); // app codes don't work for staff
    expect((await verify(agent, res.body.challenge, { code: ctx.emailCode(p.email) })).status).toBe(200);
    expect((await agent.get('/api/admin/finance')).status).toBe(200);
    expect((await agent.get('/api/auth/two-step')).body).toMatchObject({ emailCodes: true, required: false });

    const fresh = await staffPerson('SUPPORT');
    await ctx.signInWithEmailCode(fresh.agent, '/api/auth/login', fresh.email);
    const setup = await fresh.agent.post('/api/auth/two-step/setup').send({});
    expect(setup.status).toBe(409);
    expect(setup.body.error).toMatch(/sign-in code by email/);
  });

  it('a session from before email codes keeps no staff powers until they sign in again', async () => {
    const p = await staffPerson('OPERATIONS');
    const agent = ctx.agent();
    await ctx.signInWithEmailCode(agent, '/api/auth/login', p.email);
    await ctx.prisma.session.updateMany({ where: { userId: p.user.id }, data: { mfaVerifiedAt: null } });
    const blocked = await agent.get('/api/admin/orders');
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ error: 'Sign in again with the code we email you to use staff tools.', fields: { twoStep: 'sign-in' } });
    expect((await agent.get('/api/auth/me')).body.user).toMatchObject({ staffRole: 'OPERATIONS', mfaRequired: true });
    await ctx.signInWithEmailCode(agent, '/api/auth/login', p.email);
    expect((await agent.get('/api/admin/orders')).status).toBe(200);
  });

  it('customers and sellers sign in with just their password (no email code)', async () => {
    const c = await ctx.register();
    const before = ctx.mails.length;
    const { res } = await login(c.email);
    expect(res.body.user).toBeTruthy();
    expect(res.body.mfaRequired).toBeUndefined();
    expect(ctx.mails.filter((m) => /sign-in code/.test(m.subject)).length).toBe(ctx.mails.slice(0, before).filter((m) => /sign-in code/.test(m.subject)).length);
  });
});

describe('send a new code', () => {
  it('waits a minute, replaces the old code, extends the time, and stops after 5 emails', async () => {
    const p = await staffPerson('SUPPORT');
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
    if (second !== first) expect((await verify(agent, res.body.challenge, { code: first })).status).toBe(401);
    for (let i = 0; i < 3; i++) { await back(); expect((await agent.post('/api/auth/two-step/resend').send({ challenge: res.body.challenge })).status).toBe(200); }
    await back();
    const sixth = await agent.post('/api/auth/two-step/resend').send({ challenge: res.body.challenge });
    expect(sixth.status).toBe(429);
    expect(sixth.body.fields).toEqual({ challenge: 'restart' });
    expect((await verify(agent, res.body.challenge, { code: ctx.emailCode(p.email) })).status).toBe(200);
    // Unknown or used challenges can't be used to send email.
    expect((await ctx.agent().post('/api/auth/two-step/resend').send({ challenge: res.body.challenge })).body.fields).toEqual({ challenge: 'restart' });
    expect((await ctx.agent().post('/api/auth/two-step/resend').send({ challenge: 'f'.repeat(64) })).status).toBe(401);
  });

  it('an expired code asks for the password again', async () => {
    const p = await staffPerson('SUPPORT');
    const { res, agent } = await login(p.email);
    await ctx.prisma.mfaChallenge.updateMany({ where: { userId: p.user.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const late = await verify(agent, res.body.challenge, { code: ctx.emailCode(p.email) });
    expect(late.status).toBe(401);
    expect(late.body.fields).toEqual({ challenge: 'restart' });
  });
});

describe('when email fails', () => {
  it('a failed send is reported, leaves no usable challenge, and the next try works', async () => {
    const p = await staffPerson('SUPPORT');
    ctx.mailer.failNext = true;
    const { res } = await login(p.email);
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('We couldn’t send your sign-in code. Please try again in a minute.');
    expect(await ctx.prisma.mfaChallenge.count({ where: { userId: p.user.id } })).toBe(0);
    const agent = ctx.agent();
    await ctx.signInWithEmailCode(agent, '/api/auth/login', p.email);
    expect((await agent.get('/api/support/queue')).status).toBe(200);
  });

  it('with email switched off, staff can’t sign in and are told why', async () => {
    const p = await staffPerson('SUPPORT');
    ctx.mailer.configured = false;
    try {
      const { res } = await login(p.email);
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/email isn’t set up/);
    } finally { ctx.mailer.configured = true; }
  });
});

describe('guessing', () => {
  it('after 10 wrong codes in 15 minutes the staff account is locked and the owner is told', async () => {
    const p = await staffPerson('FINANCE');
    for (let round = 0; round < 2; round++) {
      const { res, agent } = await login(p.email);
      const code = ctx.emailCode(p.email);
      for (let i = 0; i < 5; i++) await verify(agent, res.body.challenge, { code: wrong(code) });
    }
    const row = await ctx.prisma.user.findUnique({ where: { id: p.user.id } });
    expect(row.lockedUntil.getTime()).toBeGreaterThan(Date.now());
    expect((await ctx.agent().post('/api/auth/login').send({ email: p.email, password: PASSWORD })).status).toBe(429);
    expect(await ctx.prisma.notification.count({ where: { userId: p.user.id, title: 'Sign-in paused after wrong codes' } })).toBe(1);
  });
});

describe('the Admin resets a customer’s authenticator app', () => {
  it('only the Admin can, and not for the Admin account', async () => {
    const c = await ctx.register();
    await ctx.enableTwoStep(c.agent);
    const support = await ctx.staff('SUPPORT');
    expect((await support.agent.post(`/api/admin/users/${c.user.id}/two-step-reset`).send({ reason: 'Lost phone, verified by call' })).status).toBe(403);
    expect((await admin.agent.post(`/api/admin/users/${c.user.id}/two-step-reset`).send({})).status).toBe(400);
    expect((await admin.agent.post(`/api/admin/users/${admin.user.id}/two-step-reset`).send({ reason: 'Trying my own account' })).status).toBe(403);
    expect((await admin.agent.post(`/api/admin/users/${c.user.id}/two-step-reset`).send({ reason: 'Lost phone, verified by video call' })).status).toBe(200);
    expect((await c.agent.get('/api/auth/me')).status).toBe(401);
    expect(await ctx.prisma.user.findUnique({ where: { id: c.user.id } })).toMatchObject({ totpEnabledAt: null, totpSecretEnc: null });
    const back = await login(c.email);
    expect(back.res.body.user).toBeTruthy();
  });
});
