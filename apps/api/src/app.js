// Express application factory. Dependencies are injected so tests run the real app against a disposable database.
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { randomUUID } from 'node:crypto';
import { parse as parseQuery } from 'node:querystring';
import { loadSession, originCheck, limiter, errorHandler, isInternalRequest } from './http/middleware.js';
import { RedisRateStore } from './http/redis-rate-store.js';
import { registerAuth } from './modules/auth.js';
import { registerCatalog } from './modules/catalog.js';
import { registerReviews } from './modules/reviews.js';
import { registerCart } from './modules/cart.js';
import { registerOrders } from './modules/orders.js';
import { registerBusiness } from './modules/business.js';
import { registerBusinessFinance } from './modules/business-finance.js';
import { registerOwnership } from './modules/ownership.js';
import { registerSeller } from './modules/seller.js';
import { registerCommunity } from './modules/community.js';
import { registerAccount } from './modules/account.js';
import { registerProfile } from './modules/profile.js';
import { registerDeals } from './modules/deals.js';
import { configureEmail } from './lib/email.js';
import { registerAdminPeople } from './modules/admin/people.js';
import { registerAdminCommerce } from './modules/admin/commerce.js';
import { registerAdminPlatform } from './modules/admin/platform.js';
import { registerOwnStore } from './modules/admin/own-store.js';
import { registerInternal } from './modules/internal.js';
import { registerAdminCatalog } from './modules/admin/catalog.js';
import { registerAdminInsights } from './modules/admin/insights.js';

/** Removes NUL characters from every string in a parsed query or JSON body (PostgreSQL text can't store them). */
export function withoutNul(value) {
  if (typeof value === 'string') return value.includes('\u0000') ? value.replaceAll('\u0000', '') : value;
  if (Array.isArray(value)) return value.map(withoutNul);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [withoutNul(k), withoutNul(v)]));
  return value;
}

export function createApp({ prisma, config, mailer, storage, payments, shipping, logger, redis }) {
  const app = express();
  app.disable('x-powered-by');
  // Express's "simple" query parser (node:querystring), with NUL characters removed.
  app.set('query parser', (str) => withoutNul(parseQuery(str)));
  // The web app forwards /api from the same machine, so a loopback hop is always trusted (that keeps the real client
  // IP for rate limits). TRUST_PROXY adds hops for a load balancer in front, e.g. 1.
  app.set('trust proxy', config.trustProxy ? config.trustProxy : 'loopback');

  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'same-site' },
  }));
  app.use((req, res, next) => {
    req.id = req.get('x-request-id')?.slice(0, 64) || randomUUID();
    res.set('X-Request-Id', req.id);
    req.log = logger?.child?.({ requestId: req.id });
    next();
  });
  // The web app proxies /api on the same origin, so cross-origin browser access is not needed and is not granted.
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  const store = (name) => (redis ? new RedisRateStore(redis, `rl:${name}:`) : undefined);
  // Browser tests raise every limit together (config refuses this in production); 1 everywhere else.
  const scale = config.rateLimitScale ?? 1;
  const limits = {
    // Page renders from our own web server skip the per-address limit (they carry every visitor's page loads).
    global: limiter({ windowMs: 60_000, limit: 300 * scale, store: store('global'), skip: (req) => isInternalRequest(req, config.internalKey) }),
    auth: limiter({ windowMs: 15 * 60_000, limit: 30 * scale, store: store('auth') }),
    // Emailed sign-in codes have their own budget (about two per sign-in), so typing a few wrong codes doesn't also
    // block signing in; each code (5 tries) and each account (10 wrong in 15 minutes) have stricter limits (modules/auth.js).
    twoStep: limiter({ windowMs: 15 * 60_000, limit: 60 * scale, store: store('two-step') }),
    // New accounts per address per hour. The sign-up form has to say when an email is already registered, so this keeps
    // anyone from using it to check addresses in bulk (an office signing up its whole team still fits).
    register: limiter({ windowMs: 60 * 60_000, limit: (config.registrationsPerHour ?? 20) * scale, store: store('register') }),
    adminLogin: limiter({ windowMs: 15 * 60_000, limit: 10 * scale, store: store('admin-login') }),
    // Opening and answering invitation links. Apart from signing in, so a team joining from one office can still sign in
    // (the links can't be guessed: 64 random characters).
    invitation: limiter({ windowMs: 15 * 60_000, limit: 100 * scale, store: store('invitation') }),
    reset: limiter({ windowMs: 15 * 60_000, limit: 10 * scale, store: store('reset') }),
    checkout: limiter({ windowMs: 60_000, limit: 20 * scale, store: store('checkout') }),
    write: limiter({ windowMs: 60_000, limit: 30 * scale, store: store('write') }),
  };

  app.get('/api/health', async (_req, res) => {
    let database = 'ok';
    try { await prisma.$queryRaw`SELECT 1`; } catch { database = 'unavailable'; }
    res.status(database === 'ok' ? 200 : 503).json({
      status: database === 'ok' ? 'ok' : 'degraded', database,
      payments: payments.mode, demoPayments: config.demoPayments && !payments.configured,
      email: mailer.provider, storage: storage.driver, shipping: shipping.live ? 'live' : 'sandbox',
      time: new Date().toISOString(),
    });
  });

  app.use(cookieParser());
  // The webhook needs the raw body for signature checks, so it is registered inside orders before JSON parsing applies.
  app.use('/api', limits.global, originCheck(config), loadSession(prisma));
  app.use((req, res, next) => (req.path === '/api/payments/webhook' ? next() : express.json({ limit: '256kb' })(req, res, next)));
  // PostgreSQL text can't hold a NUL character; one in a form field would otherwise fail the query (500).
  app.use((req, _res, next) => {
    if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) req.body = withoutNul(req.body);
    next();
  });

  configureEmail({ origin: config.origin });
  const ctx = { prisma, config, mailer, storage, payments, shipping, logger, limits };
  registerAuth(app, ctx);
  registerCatalog(app, ctx);
  registerReviews(app, ctx);
  registerCart(app, ctx);
  registerOrders(app, ctx);
  registerBusiness(app, ctx);
  registerBusinessFinance(app, ctx);
  registerOwnership(app, ctx);
  registerSeller(app, ctx);
  registerCommunity(app, ctx);
  registerAccount(app, ctx);
  registerProfile(app, ctx);
  registerDeals(app, ctx);
  registerAdminInsights(app, ctx);
  registerAdminPeople(app, ctx);
  registerAdminCatalog(app, ctx);
  registerAdminCommerce(app, ctx);
  registerAdminPlatform(app, ctx);
  registerOwnStore(app, ctx);
  registerInternal(app, ctx);

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Endpoint not found' }));
  app.use(errorHandler(logger));
  return app;
}
