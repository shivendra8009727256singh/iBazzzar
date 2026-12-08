// Runtime configuration, validated once at start-up. Unsafe production combinations stop the process early.
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default('127.0.0.1'),
  WEB_ORIGIN: z.url().default('http://127.0.0.1:3000'),
  // Extra site addresses allowed to send sign-ins and forms (comma-separated), e.g. www and *.vercel.app addresses.
  ALLOWED_ORIGINS: z.string().optional(),
  DATABASE_URL: z.string().min(10, 'DATABASE_URL is required'),
  // Most connections this API process opens. Small hosted plans allow few (Aiven Startup: 15, 3 reserved), and
  // other apps on the same server share them; extra queries wait for a free connection instead of failing.
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(50).optional(),
  // Shared secret the website's server sends when it renders pages, so all visitors' page loads don't share one
  // per-address rate limit. Set the same value for the API and the web app. `npm run dev` generates one.
  INTERNAL_API_KEY: z.string().min(24, 'INTERNAL_API_KEY must be at least 24 characters').optional(),
  REDIS_URL: z.string().optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
  // New accounts allowed per visitor address per hour (raise it for a sign-up event on one network).
  REGISTRATIONS_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(20),
  // Browser tests only: multiplies every per-address rate limit (the whole suite comes from one address). Refused in production.
  RATE_LIMIT_SCALE: z.coerce.number().int().min(1).max(100).default(1),
  APP_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i, 'APP_ENCRYPTION_KEY must be 64 hex characters (32 bytes)').optional(),
  DEMO_PAYMENTS: z.enum(['true', 'false']).default('false'),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  // file: development and browser tests only; each email is appended as one JSON line to MAIL_FILE.
  MAIL_PROVIDER: z.enum(['console', 'smtp', 'none', 'file']).default('console'),
  MAIL_FILE: z.string().default('.local/mail.jsonl'),
  MAIL_FROM: z.string().default('IBazzzar <no-reply@ibazzzar.com>'),
  SMTP_URL: z.string().optional(),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  MEDIA_DIR: z.string().default('.local/uploads'),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_PUBLIC_URL: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
});

/** A database on this machine can take a bigger pool than a hosted one. */
function isLocalDatabase(url) {
  try { return ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(new URL(url).hostname); } catch { return false; }
}

/**
 * Site addresses whose pages may send state-changing requests. Always WEB_ORIGIN plus ALLOWED_ORIGINS; during development
 * the same port on localhost and 127.0.0.1 count as one site, since browsers treat them as different origins.
 */
export function allowedOrigins(webOrigin, extra, production) {
  const list = [webOrigin, ...(extra ?? '').split(',')].map((o) => o.trim()).filter(Boolean).map((o) => {
    try { return new URL(o).origin; } catch { throw new Error(`ALLOWED_ORIGINS has an invalid address: ${o}`); }
  });
  if (!production) {
    for (const o of [...list]) {
      const u = new URL(o);
      const twin = { localhost: '127.0.0.1', '127.0.0.1': 'localhost' }[u.hostname];
      if (twin) { u.hostname = twin; list.push(u.origin); }
    }
  }
  return [...new Set(list)];
}

export function loadConfig(env = process.env) {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${problems}`);
  }
  const e = parsed.data;
  const production = e.NODE_ENV === 'production';

  if (e.RAZORPAY_KEY_ID && !e.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
    throw new Error('Only Razorpay test keys (rzp_test_…) are permitted until live payments are explicitly approved');
  }
  if (production) {
    if (e.DEMO_PAYMENTS === 'true') throw new Error('DEMO_PAYMENTS cannot be enabled in production');
    if (e.RATE_LIMIT_SCALE !== 1) throw new Error('RATE_LIMIT_SCALE is for browser tests only and cannot be used in production');
    if (!e.INTERNAL_API_KEY) throw new Error('INTERNAL_API_KEY is required in production (the same value for the API and the web app)');
    if (!e.APP_ENCRYPTION_KEY) throw new Error('APP_ENCRYPTION_KEY is required in production');
    // Every sign-in needs a code sent by email, so production needs real email.
    if (e.MAIL_PROVIDER !== 'smtp') throw new Error('Configure MAIL_PROVIDER=smtp and SMTP_URL in production: every sign-in needs a code sent by email');
    if (!e.WEB_ORIGIN.startsWith('https://')) throw new Error('WEB_ORIGIN must use https in production');
  }
  if (e.MAIL_PROVIDER === 'smtp' && !e.SMTP_URL) throw new Error('SMTP_URL is required when MAIL_PROVIDER=smtp');
  if (e.STORAGE_DRIVER === 's3' && (!e.S3_BUCKET || !e.S3_REGION)) throw new Error('S3_BUCKET and S3_REGION are required when STORAGE_DRIVER=s3');

  return {
    env: e.NODE_ENV,
    production,
    port: e.PORT,
    host: e.HOST,
    origin: e.WEB_ORIGIN,
    allowedOrigins: allowedOrigins(e.WEB_ORIGIN, e.ALLOWED_ORIGINS, production),
    databaseUrl: e.DATABASE_URL,
    poolSize: e.DATABASE_POOL_SIZE ?? (isLocalDatabase(e.DATABASE_URL) ? 10 : 4),
    internalKey: e.INTERNAL_API_KEY ?? null,
    redisUrl: e.REDIS_URL,
    trustProxy: e.TRUST_PROXY,
    registrationsPerHour: e.REGISTRATIONS_PER_HOUR,
    rateLimitScale: e.RATE_LIMIT_SCALE,
    // A fixed development key keeps local data readable across restarts; production must supply its own.
    encryptionKey: e.APP_ENCRYPTION_KEY ?? '0'.repeat(63) + '1',
    demoPayments: e.DEMO_PAYMENTS === 'true',
    payments: { keyId: e.RAZORPAY_KEY_ID, keySecret: e.RAZORPAY_KEY_SECRET, webhookSecret: e.RAZORPAY_WEBHOOK_SECRET },
    mail: { provider: e.MAIL_PROVIDER, from: e.MAIL_FROM, smtpUrl: e.SMTP_URL, file: e.MAIL_FILE },
    storage: {
      driver: e.STORAGE_DRIVER, mediaDir: e.MEDIA_DIR,
      s3: { bucket: e.S3_BUCKET, region: e.S3_REGION, endpoint: e.S3_ENDPOINT, accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY, publicUrl: e.S3_PUBLIC_URL },
    },
    logLevel: e.LOG_LEVEL,
  };
}
