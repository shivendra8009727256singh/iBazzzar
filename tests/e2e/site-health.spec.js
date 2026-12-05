// Site health: follows every internal link a visitor, a shopper, a business, a seller and the Admin can reach, and checks
// each page for: the not-found page (a broken link), images that don't load, console errors, API calls that fail
// (404 or 5xx), and, at phone width, content wider than the screen.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import fs from 'node:fs';
import { resetTwoStep, setUpTwoStepViaApi } from './two-step-helpers.js';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';
const MAX_PAGES = 50; // per account
// Links that leave the page or change state rather than show one.
const SKIP = /^\/(api\/|_next\/)|\/logout|\.(pdf|csv|png|jpg|webp|svg)$|^\/admin\/login|^\/login|^\/register|^\/reset-password/;

/** Visits a page and reports what is wrong with it; returns the internal links on it. */
async function inspect(page, path, problems, label) {
  const consoleErrors = [];
  const failed = [];
  const onConsole = (m) => { if (m.type() === 'error' && !/status of 4\d\d|Failed to load resource/.test(m.text())) consoleErrors.push(m.text().slice(0, 140)); };
  const onResponse = (r) => {
    const url = new URL(r.url());
    if (!url.pathname.startsWith('/api/')) return;
    // 401/403 are normal answers (e.g. a signed-out check); 404 and 5xx from a page's own API calls are not.
    if (r.status() === 404 || r.status() >= 500) failed.push(`${r.status()} ${r.request().method()} ${url.pathname}`);
  };
  page.on('console', onConsole);
  page.on('response', onResponse);
  try {
    await page.goto(path);
    // Pages that poll never go fully idle: wait for the load, then a moment for client-side requests.
    await page.waitForLoadState('load');
    await page.waitForTimeout(1_500);
  } catch (e) {
    problems.push(`${label} ${path}: failed to load (${String(e.message).slice(0, 80)})`);
    page.off('console', onConsole); page.off('response', onResponse);
    return [];
  }
  if (await page.getByRole('heading', { name: 'This aisle doesn’t exist' }).count()) problems.push(`${label} ${path}: NOT FOUND page`);
  if (await page.getByRole('heading', { name: 'Something went wrong' }).count()) problems.push(`${label} ${path}: error page`);
  const broken = await page.evaluate(() => [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.getBoundingClientRect().width > 0 && !i.src.startsWith('data:')).map((i) => i.getAttribute('src')));
  for (const src of broken) problems.push(`${label} ${path}: broken image ${String(src).slice(0, 80)}`);
  for (const e of consoleErrors) problems.push(`${label} ${path}: console error: ${e}`);
  for (const f of failed) problems.push(`${label} ${path}: API ${f}`);
  page.off('console', onConsole);
  page.off('response', onResponse);
  return page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')).filter((h) => h && h.startsWith('/')));
}

/** Breadth-first walk of internal links from the start pages, up to MAX_PAGES distinct paths (query strings kept). */
async function crawl(page, starts, label, problems) {
  const seen = new Set();
  const queue = [...starts];
  const linkedFrom = new Map();
  while (queue.length && seen.size < MAX_PAGES) {
    const path = queue.shift().split('#')[0];
    if (!path || seen.has(path) || SKIP.test(path)) continue;
    seen.add(path);
    const before = problems.length;
    const links = await inspect(page, path, problems, label);
    if (problems.length > before && linkedFrom.has(path)) problems[problems.length - 1] += ` (linked from ${linkedFrom.get(path)})`;
    for (const l of links) {
      const clean = l.split('#')[0];
      if (!seen.has(clean) && !SKIP.test(clean)) { if (!linkedFrom.has(clean)) linkedFrom.set(clean, path); queue.push(clean); }
    }
  }
  return seen;
}

/** Pages wider than a 390px phone screen. */
async function overflow(page, paths, label, problems) {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of paths) {
    if (SKIP.test(path)) continue;
    await page.goto(path);
    // Pages that poll never go fully idle: wait for the load, then a moment for client-side requests.
    await page.waitForLoadState('load');
    await page.waitForTimeout(1_500);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (wide > 2) problems.push(`${label} ${path}: wider than a phone screen by ${wide}px`);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}


// One test per kind of account, so a slow area can't hide the findings of the others.
test.describe.configure({ mode: 'serial' });
test.setTimeout(900_000);

/** Runs one account's check, records its findings in .local/site-health.txt and fails on any. */
async function healthCheck(label, run) {
  const problems = [];
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await run(problems, db);
  } finally {
    await db.end();
    fs.appendFileSync('.local/site-health.txt', [...new Set(problems)].map((p) => `${p}\n`).join(''));
  }
  expect([...new Set(problems)], label).toEqual([]);
}

test.beforeAll(() => { fs.mkdirSync('.local', { recursive: true }); fs.writeFileSync('.local/site-health.txt', ''); });

test('visitor: every page works, on desktop and phone', async ({ browser }) => {
  await healthCheck('guest', async (problems) => {
    const guest = await (await browser.newContext()).newPage();
    const pages = await crawl(guest, ['/', '/products', '/brands', '/deals', '/wholesale', '/sell', '/support', '/sellers'], 'guest', problems);
    await overflow(guest, [...pages].slice(0, 30), 'guest', problems);
  });
});

test('shopper: every page works, on desktop and phone', async ({ browser, baseURL }) => {
  await healthCheck('shopper', async (problems, db) => {
    const ctx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
    const email = `health-${unique()}@example.test`;
    expect((await ctx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Health Check', email, phone: phone(), password: PASSWORD, acceptTerms: true } })).status()).toBe(201);
    const { rows: [l] } = await db.query(`SELECT l.id, l.moq FROM seller_listings l JOIN product_variants v ON v.id = l."variantId" JOIN catalog_products p ON p.id = v."catalogProductId" WHERE p.slug = 'everyday-canvas-tote' AND l.status = 'APPROVED' LIMIT 1`);
    await ctx.request.post('/api/checkout', { headers: { 'Idempotency-Key': `health-${unique()}` }, data: { items: [{ listingId: l.id, quantity: l.moq }], address: { name: 'Health Check', phone: '9876543210', line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411002' }, paymentMethod: 'COD' } });
    const page = await ctx.newPage();
    const pages = await crawl(page, ['/account', '/account/orders', '/account/profile', '/account/addresses', '/account/notifications', '/account/support', '/account/returns', '/account/reviews', '/wishlist', '/cart', '/checkout'], 'shopper', problems);
    await overflow(page, [...pages].filter((p) => /^\/(account|cart|checkout|wishlist)/.test(p)).slice(0, 15), 'shopper', problems);
  });
});

test('business and seller: every page works, on desktop and phone', async ({ browser, baseURL }) => {
  await healthCheck('business+seller', async (problems, db) => {
    const ctx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
    const email = `health-biz-${unique()}@example.test`;
    expect((await ctx.request.post('/api/auth/register', { data: { accountType: 'business', name: 'Health Biz', email, phone: phone(), password: PASSWORD, acceptTerms: true, business: { legalName: `Health ${unique()} Private Limited`, businessType: 'PRIVATE_LIMITED', gstRegistered: false, contactPhone: phone(), address: { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' } } } })).status()).toBe(201);
    await db.query(`UPDATE organizations SET status = 'APPROVED' WHERE id = (SELECT "organizationId" FROM organization_members m JOIN users u ON u.id = m."userId" WHERE u.email = $1)`, [email]);
    const { rows: [store] } = await db.query(`SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'`);
    const { rows: [user] } = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    await db.query(`INSERT INTO seller_members ("storeId", "userId", role) VALUES ($1, $2, 'OWNER') ON CONFLICT DO NOTHING`, [store.id, user.id]);
    const page = await ctx.newPage();
    const pages = await crawl(page, ['/business', '/business/rfqs', '/business/rfqs/new', '/business/purchase-orders', '/business/orders', '/business/credit', '/business/statement', '/business/spend', '/business/addresses', '/business/team', '/seller', '/seller/products', '/seller/products/new', '/seller/orders', '/seller/returns', '/seller/rfqs', '/seller/purchase-orders', '/seller/payments', '/seller/reviews', '/seller/settings'], 'business+seller', problems);
    await overflow(page, [...pages].filter((p) => /^\/(business|seller)/.test(p)).slice(0, 22), 'business+seller', problems);
  });
});

test('the Admin: every console page works, on desktop and phone', async ({ browser, baseURL }) => {
  await healthCheck('admin', async (problems, db) => {
    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    const ctx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
    expect((await ctx.request.post('/api/auth/admin/login', { data: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })).status()).toBe(200);
    await setUpTwoStepViaApi(ctx.request);
    const page = await ctx.newPage();
    const pages = await crawl(page, ['/admin', '/admin/store', '/admin/store/products', '/admin/store/settings', '/admin/store/profit'], 'admin', problems);
    await overflow(page, [...pages].filter((p) => p.startsWith('/admin')).slice(0, 25), 'admin', problems);
  });
});
