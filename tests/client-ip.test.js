// Which address the API treats as the visitor's (for rate limits, sign-in alerts and audit logs).
// In production a reverse proxy (nginx, Apache/LiteSpeed under cPanel, Caddy, Vercel) sits in front of the website
// and adds the real address as the LAST X-Forwarded-For entry. A visitor can put anything in the header themselves,
// but only in front of that entry — so the API must use the last one, never the first.
// See docs/deployment/README.md, "Client IP addresses".
import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { createContext, ORIGIN, nextPhone } from './setup/context.js';

const contexts = [];
afterAll(async () => { for (const c of contexts) await c.close(); });

async function registeredIp(ctx, forwardedFor) {
  const email = `ip-${Math.random().toString(36).slice(2, 8)}@example.test`;
  const res = await request(ctx.app).post('/api/auth/register').set('Origin', ORIGIN).set('X-Forwarded-For', forwardedFor)
    .send({ accountType: 'customer', name: 'Ip Check', email, phone: nextPhone(), password: 'Correct horse battery 9', acceptTerms: true });
  expect(res.status).toBe(201);
  const log = await ctx.prisma.auditLog.findFirst({ where: { action: 'user.registered.customer', actorId: res.body.user.id } });
  return log.ip;
}

describe('client address behind a reverse proxy', () => {
  it('uses the address the proxy added, not one the visitor wrote into the header (website and API on one machine)', async () => {
    const ctx = await createContext({ demo: false });
    contexts.push(ctx);
    expect(await registeredIp(ctx, '6.6.6.6, 203.0.113.9')).toBe('203.0.113.9');
    expect(await registeredIp(ctx, '1.1.1.1, 2.2.2.2, 198.51.100.7')).toBe('198.51.100.7');
  });

  it('rate limits follow the real address, so changing the made-up part doesn’t reset them', async () => {
    const ctx = await createContext({ demo: false });
    contexts.push(ctx);
    const statuses = [];
    for (let i = 0; i < 32; i++) {
      const res = await request(ctx.app).post('/api/auth/login').set('Origin', ORIGIN).set('X-Forwarded-For', `10.0.${i}.1, 203.0.113.50`)
        .send({ email: `nobody-${i}@example.test`, password: 'wrong password!' });
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(30)).toEqual([429, 429]);
    // Another real visitor is not affected.
    const other = await request(ctx.app).post('/api/auth/login').set('Origin', ORIGIN).set('X-Forwarded-For', '203.0.113.51').send({ email: 'nobody@example.test', password: 'wrong password!' });
    expect(other.status).toBe(401);
  });

  it('with TRUST_PROXY=1 (a load balancer in front) it still takes the last address', async () => {
    const ctx = await createContext({ demo: false, trustProxy: 1 });
    contexts.push(ctx);
    expect(await registeredIp(ctx, '6.6.6.6, 203.0.113.9')).toBe('203.0.113.9');
  });
});
