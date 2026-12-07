// Every sign-in (customers, business buyers, sellers, staff and the Admin) is the password and then a 6-digit code
// emailed to the account: the email, wrong and reused codes, sessions from before email codes, and the old
// authenticator-app routes being gone. "Send a new code", failures and guessing are in sign-in-codes-limits.test.js.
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
const verify = (agent, challenge, code) => agent.post('/api/auth/two-step/verify').send({ challenge, code });
const wrong = (code) => (code === '000000' ? '111111' : '000000');
const lastMail = (email) => ctx.mails.filter((m) => m.to === email).at(-1);
const codeMails = () => ctx.mails.filter((m) => /is your IBazzzar sign-in code$/.test(m.subject)).length;
async function staffPerson(role) {
  const p = await ctx.register();
  await ctx.prisma.user.update({ where: { id: p.user.id }, data: { roles: { create: { role } } } });
  return p;
}

describe('every kind of account signs in with an emailed code', () => {
  it('customers, business buyers and sellers: password, then the code; then a normal 7-day session', async () => {
    for (const kind of ['customer', 'business', 'seller']) {
      const p = await ctx.register(kind);
      const { res, agent } = await login(p.email);
      expect(res.status, kind).toBe(200);
      expect(res.body, kind).toMatchObject({ mfaRequired: true, method: 'email', challenge: expect.stringMatching(/^[a-f0-9]{64}$/), expiresInMinutes: 10, resendInSeconds: 60 });
      expect(res.body.user, kind).toBeUndefined();
      expect((await agent.get('/api/auth/me')).status, kind).toBe(401);
      expect(lastMail(p.email).text, kind).toContain('Signing in to: Your IBazzzar account');
      const ok = await verify(agent, res.body.challenge, ctx.emailCode(p.email));
      expect(ok.status, kind).toBe(200);
      expect(ok.body.user.email, kind).toBe(p.email);
      const [session] = await ctx.prisma.session.findMany({ where: { userId: p.user.id }, orderBy: { createdAt: 'desc' }, take: 1 });
      expect(session.expiresAt.getTime() - Date.now(), kind).toBeGreaterThan(6 * 86_400_000);
      expect((await agent.get('/api/auth/me')).status, kind).toBe(200);
    }
  });

  it('entering the code also confirms the email address', async () => {
    const p = await ctx.register();
    expect((await ctx.prisma.user.findUnique({ where: { id: p.user.id } })).emailVerifiedAt).toBeNull();
    await ctx.login(p.email);
    expect((await ctx.prisma.user.findUnique({ where: { id: p.user.id } })).emailVerifiedAt).not.toBeNull();
  });

  it('a wrong password sends no email; a code from one sign-in doesn’t work for another', async () => {
    const p = await ctx.register();
    const before = codeMails();
    expect((await login(p.email, '/api/auth/login', 'Not the password 1')).res.status).toBe(401);
    expect((await login('nobody@example.test')).res.status).toBe(401);
    expect(codeMails()).toBe(before);
    const a = await login(p.email);
    const codeA = ctx.emailCode(p.email);
    const b = await login(p.email);
    const codeB = ctx.emailCode(p.email);
    if (codeA !== codeB) expect((await verify(b.agent, b.res.body.challenge, codeA)).status).toBe(401);
    expect((await verify(a.agent, a.res.body.challenge, codeA)).status).toBe(200);
  });
});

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

    const bad = await verify(agent, res.body.challenge, wrong(code));
    expect(bad.status).toBe(401);
    expect(bad.body.error).toBe('That code isn’t right. 4 tries left.');
    expect((await verify(agent, res.body.challenge, 'abcd-efgh')).status).toBe(400);
    const ok = await verify(agent, res.body.challenge, code);
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ staffRole: 'ADMIN', mfaRequired: false });
    expect((await agent.get('/api/admin/dashboard')).status).toBe(200);
    // A 12-hour session; the code works once.
    const [session] = await ctx.prisma.session.findMany({ where: { userId: admin.user.id }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(session.mfaVerifiedAt).not.toBeNull();
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(12 * 3_600_000 + 60_000);
    expect((await verify(ctx.agent(), res.body.challenge, code)).body.fields).toEqual({ challenge: 'restart' });
  });
});

describe('staff', () => {
  it('get the code at the staff console and a 12-hour session', async () => {
    const p = await staffPerson('FINANCE');
    const { res, agent } = await login(p.email);
    expect(res.body).toMatchObject({ mfaRequired: true, method: 'email' });
    expect(lastMail(p.email).text).toContain('Signing in to: IBazzzar staff console');
    expect((await verify(agent, res.body.challenge, ctx.emailCode(p.email))).status).toBe(200);
    expect((await agent.get('/api/admin/finance')).status).toBe(200);
    const [session] = await ctx.prisma.session.findMany({ where: { userId: p.user.id }, orderBy: { createdAt: 'desc' }, take: 1 });
    expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(12 * 3_600_000 + 60_000);
  });

  it('a session from before email codes keeps no staff powers until they sign in again', async () => {
    const p = await staffPerson('OPERATIONS');
    const { agent } = await ctx.login(p.email);
    await ctx.prisma.session.updateMany({ where: { userId: p.user.id }, data: { mfaVerifiedAt: null } });
    const blocked = await agent.get('/api/admin/orders');
    expect(blocked.status).toBe(403);
    expect(blocked.body).toMatchObject({ error: 'Sign in again with the code we email you to use staff tools.', fields: { twoStep: 'sign-in' } });
    expect((await agent.get('/api/auth/me')).body.user).toMatchObject({ staffRole: 'OPERATIONS', mfaRequired: true });
    await ctx.signInWithEmailCode(agent, '/api/auth/login', p.email);
    expect((await agent.get('/api/admin/orders')).status).toBe(200);
  });
});

describe('the authenticator app is gone', () => {
  it('its routes no longer exist, and the Admin has no “reset two-step” action', async () => {
    const p = await ctx.register();
    for (const path of ['/api/auth/two-step/setup', '/api/auth/two-step/enable', '/api/auth/two-step/disable', '/api/auth/two-step/recovery-codes']) {
      expect((await p.agent.post(path).send({ code: '123456', password: PASSWORD })).status, path).toBe(404);
    }
    expect((await p.agent.get('/api/auth/two-step')).status).toBe(404);
    expect((await admin.agent.post(`/api/admin/users/${p.user.id}/two-step-reset`).send({ reason: 'Lost phone, verified' })).status).toBe(404);
    expect((await p.agent.get('/api/auth/me')).body.user).not.toHaveProperty('mfaEnabled');
  });

  it('an account that had the app set up before signs in with the emailed code', async () => {
    const p = await ctx.register();
    await ctx.prisma.user.update({ where: { id: p.user.id }, data: { totpSecretEnc: 'old-secret', totpEnabledAt: new Date() } });
    const { res, agent } = await login(p.email);
    expect(res.body.method).toBe('email');
    expect((await verify(agent, res.body.challenge, ctx.emailCode(p.email))).status).toBe(200);
  });
});

