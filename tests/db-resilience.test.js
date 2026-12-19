// When the database has no free connection (hosted plans allow only a few, shared by every app on the server), the API
// tries again briefly and, if it still can't get one, answers 503 "busy" instead of a 500 "something went wrong".
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { inject } from 'vitest';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { createPrisma, isConnectionUnavailable, retryable } from '../apps/api/src/lib/db.js';
import { errorHandler } from '../apps/api/src/http/middleware.js';

// The error Prisma gave in development when another app held most of a hosted database's connection slots.
const SLOTS_FULL = {
  name: 'PrismaClientKnownRequestError', code: 'P2037',
  meta: { modelName: 'Session', driverAdapterError: { name: 'DriverAdapterError', cause: { originalCode: '53300', originalMessage: 'remaining connection slots are reserved for roles with the SUPERUSER attribute', kind: 'TooManyConnections' } } },
};

describe('recognising "no connection available"', () => {
  it('slots full, database down or restarting, pool timeout: yes; ordinary query errors: no', () => {
    expect(isConnectionUnavailable(SLOTS_FULL)).toBe(true);
    for (const code of ['P1001', 'P1017', 'P2024']) expect(isConnectionUnavailable({ code }), code).toBe(true);
    expect(isConnectionUnavailable({ code: 'P2037', meta: { driverAdapterError: { cause: { originalCode: '57P03' } } } })).toBe(true);
    expect(isConnectionUnavailable({ code: 'ECONNREFUSED' })).toBe(true);
    for (const e of [{ code: 'P2002' }, { code: 'P2025' }, { meta: { driverAdapterError: { cause: { originalCode: '22P02' } } } }, new Error('boom'), null]) {
      expect(isConnectionUnavailable(e)).toBe(false);
    }
  });

  it('retries writes only when no connection was obtained; a write whose connection broke is never repeated', () => {
    const reset = { code: 'P2037', meta: { driverAdapterError: { cause: { originalCode: 'ECONNRESET' } } } };
    const closed = { meta: { driverAdapterError: { cause: { kind: 'ConnectionClosed' } } } };
    for (const op of ['create', 'update', 'upsert', 'delete', 'updateMany', '$executeRaw', '$queryRaw']) {
      expect(retryable(SLOTS_FULL, op), op).toBe(true);
      expect(retryable({ code: 'P2024' }, op), op).toBe(true);
      expect(retryable(reset, op), op).toBe(false);
      expect(retryable(closed, op), op).toBe(false);
      expect(retryable({ code: 'P1017' }, op), op).toBe(false);
    }
    for (const op of ['findUnique', 'findMany', 'count', 'aggregate']) {
      expect(retryable(reset, op), op).toBe(true);
      expect(retryable({ code: 'P1017' }, op), op).toBe(true);
    }
    expect(retryable({ code: 'P2002' }, 'findMany')).toBe(false);
    expect(isConnectionUnavailable(reset)).toBe(true); // still answered as "busy"
  });

  it('the API answers 503 "busy" with Retry-After, not a 500', async () => {
    const app = express();
    app.get('/x', () => { throw Object.assign(new Error('Too many database connections opened'), SLOTS_FULL); });
    app.use(errorHandler(null));
    const res = await request(app).get('/x');
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('5');
    expect(res.body.error).toBe('We’re very busy right now. Please try again in a few seconds.');
  });
});

describe('against a database user allowed only one connection', () => {
  const base = inject('databaseBaseUrl');
  const db = `t_${randomUUID().replace(/-/g, '')}`;
  const role = `r_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  let admin;
  let url;
  beforeAll(async () => {
    admin = new pg.Client({ connectionString: `${base}/postgres` });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${db} TEMPLATE ibazzzar_template`);
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'pw' CONNECTION LIMIT 1`);
    await admin.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`);
    const owner = new pg.Client({ connectionString: `${base}/${db}` });
    await owner.connect();
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await owner.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`);
    await owner.end();
    const u = new URL(`${base}/${db}`);
    u.username = role; u.password = 'pw';
    url = u.toString();
  });
  afterAll(async () => {
    await admin.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`); // its grants go with it
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.end();
  });

  it('a brief shortage is ridden out: queries that found no free slot wait and then succeed', async () => {
    // The pool may open 4, the database allows 1: three of four simultaneous queries find no slot at first.
    const prisma = createPrisma({ databaseUrl: url, poolSize: 4 });
    try {
      // Reads, as in the app: when the server refuses a connection, its "too many connections" message can be lost and
      // only a closed connection seen (common on Windows). Reads are tried again after that too; raw SQL never is.
      const results = await Promise.all([1, 2, 3, 4].map(() => prisma.category.count()));
      expect(results.every((n) => Number.isInteger(n))).toBe(true);
    } finally { await prisma.$disconnect(); }
  });

  it('a shortage that lasts fails with the "no connection" error after the retries, and quickly', async () => {
    // Take the only slot (the previous test's connection can take a moment to be released by the server).
    let hog;
    for (let i = 0; ; i++) {
      hog = new pg.Client({ connectionString: url });
      try { await hog.connect(); break; } catch (e) { if (i >= 30) throw e; await new Promise((r) => setTimeout(r, 100)); }
    }
    const prisma = createPrisma({ databaseUrl: url, poolSize: 2, retryDelays: [50, 50] });
    try {
      const started = Date.now();
      const error = await prisma.$queryRawUnsafe('SELECT 1').catch((e) => e);
      expect(isConnectionUnavailable(error)).toBe(true);
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      await prisma.$disconnect();
      await hog.end();
    }
  });
});
