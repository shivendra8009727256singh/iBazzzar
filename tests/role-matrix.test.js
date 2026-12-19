// Every role against every protected API route.
//
// The route list and each route's guard are read from the API source, so a new route is covered automatically. For
// each route and each role the test checks the guard's decision: a role the guard admits must not get 401/403, and a
// role it refuses must. (Admitted requests use placeholder ids and empty bodies, so they end in 400/404 — that is fine;
// the test is about who gets past the door, not about the action itself.)
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createContext, ORIGIN } from './setup/context.js';
import { can, orgCan, storePermissionKeys, storeRoleDefaults } from '../packages/shared/src/index.js';
import { builtInRole } from '../apps/api/src/services/store-roles.js';
import { hashPassword } from '../apps/api/src/lib/security.js';

const MODULES = path.resolve(import.meta.dirname, '../apps/api/src/modules');
const PASSWORD = 'Correct horse battery 9';
const FAKE_ID = '00000000-0000-4000-8000-000000000000';

/** [{ method, path, guard }] where guard is { staff: cap } | { seller: 'any'|'owner'|storePermission } | { business: perm|null } | 'auth' | null. */
function readRoutes() {
  const files = [...fs.readdirSync(MODULES).filter((f) => f.endsWith('.js')).map((f) => path.join(MODULES, f)),
    ...fs.readdirSync(path.join(MODULES, 'admin')).map((f) => path.join(MODULES, 'admin', f))];
  const routes = [];
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const aliases = {};
    for (const m of src.matchAll(/const (\w+) = requireStaff\('([\w.]+)'\)/g)) aliases[m[1]] = { staff: m[2] };
    for (const m of src.matchAll(/const (\w+) = requireSeller\(([^)]*)\)/g)) aliases[m[1]] = { seller: /owner:\s*true/.test(m[2]) ? 'owner' : 'any' };
    for (const m of src.matchAll(/app\.(get|post|put|patch|delete)\('([^']+)',([^\n]*)/g)) {
      const [, method, route, rest] = m;
      const args = rest.split(/async\s*\(|\(req,/)[0];
      let guard = null;
      const staff = args.match(/requireStaff\('([\w.]+)'\)/);
      const business = args.match(/requireBusiness\((?:'([\w.]+)'|null)?/);
      const seller = args.match(/requireSeller\(([^)]*)\)/);
      if (staff) guard = { staff: staff[1] };
      else if (business) guard = { business: business[1] ?? null };
      else if (seller) guard = { seller: /owner:\s*true/.test(seller[1]) ? 'owner' : 'any' };
      else {
        const alias = args.split(',').map((a) => a.trim()).find((a) => aliases[a]);
        if (alias) guard = aliases[alias];
        else if (route.startsWith('/api/admin/')) guard = 'anyStaff'; // checks req.staffRoles inside the handler
        else if (/requireAuth/.test(args)) guard = 'auth';
      }
      routes.push({ method, path: route, guard, file: path.basename(file) });
    }
    // Store routes are written once with a `${base}` prefix and mounted twice: for sellers under /api/seller, and for
    // IBazzzar's own store under /api/admin/store, where staff with store.manage are let in. Seller-only routes
    // (bank account, payouts, store staff) don't exist on the own store.
    for (const m of src.matchAll(/app\.(get|post|put|patch|delete)\(`\$\{base\}([^`]*)`,([^\n]*)/g)) {
      const [, method, sub, rest] = m;
      const args = rest.split(/async\s*\(|\(req,|fulfil\(/)[0].split(',').map((a) => a.trim());
      // can('orders.view') lets in the owner and roles holding that permission; owner only the owner; seller/anyStatus any member.
      const permission = args.map((a) => a.match(/^can\('([\w.]+)'\)/)?.[1]).find(Boolean);
      const sellerGuard = args.includes('team') ? { seller: 'team' } : args.includes('owner') ? { seller: 'owner' } : permission ? { seller: permission } : { seller: 'any' };
      routes.push({ method, path: `/api/seller${sub}`, guard: sellerGuard, file: path.basename(file) });
      if (!args.includes('sellerOnly')) routes.push({ method, path: `/api/admin/store${sub}`, guard: { staff: 'store.manage' }, file: path.basename(file) });
    }
  }
  return routes;
}

const ROUTES = readRoutes();
const fill = (p) => p.replace(/:(\w+)/g, (_, name) => (/slug|token|key/i.test(name) ? 'not-a-real-one' : FAKE_ID));

let ctx;
const actors = {};
beforeAll(async () => {
  ctx = await createContext();
  ctx.config.internalKey = INTERNAL;
  const signIn = async (email) => {
    const agent = ctx.agent();
    const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login ${email}: ${res.status}`);
    // Staff: the second step is the 6-digit code emailed to them.
    if (res.body.method === 'email') {
      const ok = await agent.post('/api/auth/two-step/verify').send({ challenge: res.body.challenge, code: ctx.emailCode(email) });
      if (ok.status !== 200) throw new Error(`email code ${email}: ${ok.status}`);
    }
    return agent;
  };
  const person = async (label) => {
    const email = `${label}-${Math.random().toString(36).slice(2, 8)}@example.test`;
    return ctx.prisma.user.create({ data: { name: label, email, passwordHash: await hashPassword(PASSWORD), emailVerifiedAt: new Date() } });
  };

  actors.guest = { agent: ctx.agent(), kind: 'guest' };
  actors.customer = { agent: (await ctx.register()).agent, kind: 'customer' };

  actors.ADMIN = { agent: (await ctx.admin()).agent, kind: 'staff', role: 'ADMIN' };
  for (const role of ['OPERATIONS', 'FINANCE', 'SUPPORT']) {
    const u = await person(role.toLowerCase());
    actors[role] = { user: u, kind: 'staff', role };
  }

  // A store with an owner and a staff member, and a business with an owner, approver and buyer.
  const seller = await ctx.register('seller');
  const biz = await ctx.register('business');
  await ctx.approveAll();
  const storeId = seller.user.stores[0].id;
  const orgId = biz.user.organizations[0].id;
  actors.sellerOwner = { agent: seller.agent, kind: 'seller', role: 'OWNER' };
  const sellerStaff = await person('seller-staff');
  // The Orders & packing role: some store permissions, not others, so both sides of every store guard are checked.
  const ordersRole = await builtInRole(ctx.prisma, storeId, 'ORDERS');
  await ctx.prisma.sellerMember.create({ data: { storeId, userId: sellerStaff.id, role: 'STAFF', storeRoleId: ordersRole.id } });
  actors.sellerStaff = { user: sellerStaff, kind: 'seller', role: 'STAFF', permissions: storeRoleDefaults.ORDERS.permissions };
  const coOwner = await person('seller-co-owner');
  await ctx.prisma.sellerMember.create({ data: { storeId, userId: coOwner.id, role: 'STAFF', coOwner: true, storeRoleId: ordersRole.id } });
  actors.sellerCoOwner = { user: coOwner, kind: 'seller', role: 'STAFF', coOwner: true, permissions: storePermissionKeys };
  actors.bizOwner = { agent: biz.agent, kind: 'business', role: 'OWNER' };
  for (const role of ['ADMIN', 'APPROVER', 'BUYER', 'FINANCE']) {
    const u = await person(`biz-${role.toLowerCase()}`);
    await ctx.prisma.organizationMember.create({ data: { organizationId: orgId, userId: u.id, role } });
    actors[`biz${role[0]}${role.slice(1).toLowerCase()}`] = { user: u, kind: 'business', role };
  }

  // Staff roles are stored in the user's roles relation.
  for (const a of Object.values(actors)) {
    if (a.kind === 'staff' && a.user) await ctx.prisma.user.update({ where: { id: a.user.id }, data: { roles: { create: { role: a.role } } } });
  }
  for (const a of Object.values(actors)) if (!a.agent) a.agent = await signIn(a.user.email);
  // IBazzzar's own store exists, so the /api/admin/store handlers really run (not just answer "set it up first").
  const setup = await actors.ADMIN.agent.post('/api/admin/own-store/setup').send({
    name: 'Matrix Own Store', description: 'The platform store used by the role matrix test.', legalName: 'Matrix Private Limited', businessType: 'PRIVATE_LIMITED',
    gstRegistered: false, contactPhone: '9876501234', pickupAddress: { line1: 'Plot 7', city: 'Pune', state: 'Maharashtra', pincode: '411026' },
    warehouseName: 'Main warehouse', primaryCategory: 'Home & Living', codEnabled: true, handlingDays: 1, open: true,
  });
  if (setup.status !== 201) throw new Error(`own store setup: ${setup.status} ${JSON.stringify(setup.body)}`);
}, 120_000);
afterAll(async () => { await ctx?.close(); });

/** Should this actor get past the route's guard? */
function admitted(actor, guard) {
  if (guard === null) return true;
  if (actor.kind === 'guest') return false;
  if (guard === 'auth') return true;
  if (guard === 'anyStaff') return actor.kind === 'staff';
  if (guard.staff) return actor.kind === 'staff' && can(actor.role, guard.staff);
  if (guard.seller) return actor.kind === 'seller' && (guard.seller === 'any' || actor.role === 'OWNER' || (guard.seller === 'team' && actor.coOwner) || (guard.seller !== 'owner' && actor.permissions.includes(guard.seller)));
  if ('business' in guard) return actor.kind === 'business' && (guard.business === null || orgCan(actor.role, guard.business));
  return true;
}

// Sent as the web server's own requests, which skip the per-address rate limit (this test makes thousands).
const INTERNAL = 'role-matrix-internal-key';
const call = (agent, method, url) => (method === 'get' ? agent.get(url) : agent[method](url)).set('x-internal-key', INTERNAL).send(method === 'get' ? undefined : {});

describe('route guards', () => {
  it('reads the route list from the API', () => {
    expect(ROUTES.length).toBeGreaterThan(200);
    // Store routes are seen in both places they are mounted.
    expect(ROUTES.filter((r) => r.path.startsWith('/api/seller/')).length).toBeGreaterThan(35);
    expect(ROUTES.filter((r) => r.path.startsWith('/api/admin/store/')).length).toBeGreaterThan(28);
    expect(ROUTES.some((r) => r.path === '/api/admin/store/payout-account')).toBe(false);
    // Every admin route except the public console metadata needs a staff capability (or, for the console's own
    // menu and 'needs attention' list, any staff role).
    const openAdmin = ROUTES.filter((r) => r.path.startsWith('/api/admin') && !r.guard?.staff && r.guard !== 'anyStaff' && r.path !== '/api/admin/meta');
    expect(openAdmin.map((r) => `${r.method.toUpperCase()} ${r.path}`)).toEqual([]);
    const openSeller = ROUTES.filter((r) => r.path.startsWith('/api/seller/') && !r.guard?.seller && !r.guard?.staff && r.guard !== 'auth');
    expect(openSeller.map((r) => `${r.method.toUpperCase()} ${r.path}`)).toEqual([]);
  });

  it('every role is admitted or refused exactly as its permissions say', async () => {
    const order = ['guest', 'customer', 'SUPPORT', 'FINANCE', 'OPERATIONS', 'sellerStaff', 'sellerCoOwner', 'sellerOwner', 'bizFinance', 'bizBuyer', 'bizApprover', 'bizAdmin', 'bizOwner', 'ADMIN'];
    const mismatches = [];
    // Every route — public ones too — must never answer with a server error, whoever calls it with whatever ids.
    const crashes = [];
    // Routes that would end the actor's session or team membership mid-test are left out.
    // The Admin sign-in is left out too: it allows only 10 attempts per address and has tests of its own.
    const guarded = ROUTES.filter((r) => !/\/(logout|sessions\/revoke-others|account\/delete|leave|auth\/admin\/login)$/.test(r.path));
    for (const name of order) {
      const actor = actors[name];
      // Reads first, then writes, so a write can't change what a later read sees.
      for (const r of [...guarded.filter((x) => x.method === 'get'), ...guarded.filter((x) => x.method !== 'get')]) {
        const res = await call(actor.agent, r.method, fill(r.path));
        const shouldPass = admitted(actor, r.guard);
        // A 403 that is a business rule rather than a role check (review photos need a delivered order).
        const ruleRefusal = res.status === 403 && /once you have received an order/.test(res.body.error ?? '');
        const passed = ![401, 403].includes(res.status) || ruleRefusal;
        // 503 is a deliberate "not configured here" answer (the payment webhook without Razorpay keys), not a crash.
        if (res.status >= 500 && res.status !== 503) crashes.push(`${name.padEnd(12)} ${r.method.toUpperCase().padEnd(6)} ${r.path} → ${res.status}`);
        if (shouldPass !== passed) mismatches.push(`${name.padEnd(12)} ${r.method.toUpperCase().padEnd(6)} ${r.path} → ${res.status} (expected ${shouldPass ? 'allowed' : 'refused'}) ${res.status === 403 || res.status === 401 ? res.body.error ?? '' : ''}`);
      }
      // Nothing above may have signed this actor out.
      if (actor.kind !== 'guest') expect((await call(actor.agent, 'get', '/api/auth/me')).status, `${name} still signed in`).toBe(200);
    }
    expect(crashes).toEqual([]);
    expect(mismatches).toEqual([]);
  }, 600_000);
});

describe('no route crashes', () => {
  /** Real records of every kind, so routes with ids run against real data (an order, a store, an RFQ…). */
  async function realIds() {
    const p = ctx.prisma;
    const first = async (model, args = {}) => (await p[model].findFirst({ ...args, select: { id: true } }))?.id;
    // Put some activity in the database first: an order, a support request, a business request for quotes.
    const listing = await ctx.listing('notebook-work-set');
    const checkout = await actors.customer.agent.post('/api/checkout').set('Idempotency-Key', `matrix-${Date.now()}`).send({ items: [{ listingId: listing.id, quantity: listing.moq }], address: { name: 'Asha Rao', phone: '9876543210', line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411002' }, paymentMethod: 'COD' });
    if (checkout.status !== 201) throw new Error(`checkout: ${checkout.status}`);
    await actors.customer.agent.post('/api/support/tickets').send({ subject: 'Where is my parcel?', message: 'It has not arrived yet, please check.', category: 'ORDER' });
    const product = await p.catalogProduct.findUnique({ where: { slug: 'notebook-work-set' } });
    await actors.bizOwner.agent.post('/api/business/rfqs').send({ title: 'Notebooks for the office', deliveryPincode: '411002', notes: 'A5 ruled, GST invoice please', items: [{ catalogProductId: product.id, description: 'Notebook work set', quantity: 50 }] });
    const ids = await Promise.all([
      first('order'), first('sellerOrder'), first('orderItem'), first('user'), first('catalogProduct'), first('productVariant'), first('sellerListing'),
      first('sellerStore'), first('organization'), first('rfq'), first('quotation'), first('purchaseOrder'), first('returnRequest'), first('refund'),
      first('supportTicket'), first('review'), first('coupon'), first('promotion'), first('banner'), first('category'), first('brand'), first('mediaAsset'),
      first('shipment'), first('address'), first('notification'), first('paymentIntent'), first('teamInvitation'), first('orgDepartment'),
    ]);
    const slugs = [product.slug, (await p.sellerStore.findFirst())?.slug, (await p.cmsPage.findFirst())?.slug].filter(Boolean);
    return { ids: [...new Set(ids.filter(Boolean))], slugs };
  }

  it('routes with ids run against real records of every kind without a server error', async () => {
    const { ids, slugs } = await realIds();
    const crashes = [];
    const withParams = ROUTES.filter((r) => r.method === 'get' && r.path.includes(':'));
    for (const name of ['ADMIN', 'sellerOwner', 'bizOwner', 'customer']) {
      for (const r of withParams) {
        if (name !== 'ADMIN' && r.path.startsWith('/api/admin/')) continue;
        const names = [...r.path.matchAll(/:(\w+)/g)].map((m) => m[1]);
        const values = names.some((n) => /slug|token|key/i.test(n)) ? slugs : ids;
        for (const v of values) {
          const url = r.path.replace(/:(\w+)/g, (_, n) => (/slug|token|key/i.test(n) ? encodeURIComponent(v) : v));
          const res = await call(actors[name].agent, 'get', url);
          if (res.status >= 500 && res.status !== 503) crashes.push(`${name} GET ${url} → ${res.status}`);
        }
      }
    }
    expect(crashes).toEqual([]);
  }, 600_000);

  it('lists and searches cope with odd query values', async () => {
    const odd = [
      '?page=-1&limit=abc&sort=bogus&dir=sideways',
      '?page=99999&limit=100000',
      '?q=%27%22%3B--%20DROP%20TABLE%20users&status=WHATEVER&verified=maybe',
      `?q=${'x'.repeat(600)}`,
      '?q=%E0%A4%A8%E0%A4%AE%E0%A4%B8%E0%A5%8D%E0%A4%A4%E0%A5%87&from=not-a-date&to=2026-13-45&month=2026-99',
      '?format=csv&sort=created&dir=desc',
      '?price_min=-5&price_max=abc&rating=9&brand=,,,&category=%00',
    ];
    const crashes = [];
    const lists = ROUTES.filter((r) => r.method === 'get' && !r.path.includes(':'));
    for (const name of ['guest', 'customer', 'sellerOwner', 'bizOwner', 'ADMIN']) {
      for (const r of lists) {
        for (const q of odd) {
          const res = await call(actors[name].agent, 'get', `${r.path}${q}`);
          if (res.status >= 500 && res.status !== 503) crashes.push(`${name} GET ${r.path}${q.slice(0, 60)} → ${res.status}`);
        }
      }
    }
    expect(crashes).toEqual([]);
  }, 600_000);
});

describe('no route crashes on bad input', () => {
  it('writes with malformed bodies are refused, never a server error', async () => {
    const junk = [
      { name: 'Bad\u0000name', email: 'a\u0000@b.c', description: 'x'.repeat(20_000), items: 'not-a-list', quantity: 'lots', pricePaise: 'abc', status: 'WHATEVER', id: 'not-a-uuid' },
      { items: [{ listingId: 'x', quantity: -5 }], address: 'nowhere', amountPaise: -1, ids: ['nope'], action: 'explode', decision: 42, code: { a: 1 } },
      [],
      'just a string',
    ];
    const crashes = [];
    const writes = ROUTES.filter((r) => r.method !== 'get' && !/\/(logout|sessions\/revoke-others|account\/delete|leave|auth\/admin\/login|auth\/login|auth\/register)$/.test(r.path));
    for (const name of ['customer', 'sellerOwner', 'bizOwner', 'ADMIN']) {
      for (const r of writes) {
        for (const body of junk) {
          const res = await actors[name].agent[r.method](fill(r.path)).set('x-internal-key', INTERNAL).send(body);
          if (res.status >= 500 && res.status !== 503) crashes.push(`${name} ${r.method.toUpperCase()} ${r.path} ${JSON.stringify(body).slice(0, 40)} → ${res.status}`);
        }
      }
      expect((await call(actors[name].agent, 'get', '/api/auth/me')).status, `${name} still signed in`).toBe(200);
    }
    expect(crashes).toEqual([]);
  }, 900_000);
});

describe('who can see the Admin sign-in', () => {
  it('only the Admin signs in at /admin; staff use the ordinary sign-in', async () => {
    const res = await ctx.agent().post('/api/auth/admin/login').send({ email: actors.OPERATIONS.user.email, password: PASSWORD });
    expect(res.status).toBe(401);
    expect(ORIGIN).toBeTruthy();
  });
});
