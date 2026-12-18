// Every built-in store role opens every Seller hub page: the menu shows exactly the pages the role allows, those pages
// work (no error page, no server errors), and no page asks the API for something the role may not do (no 403s while
// the person only uses what they were shown). Pages outside the role say so instead of breaking.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { storeRoleDefaults } from '../../packages/shared/src/index.js';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';

// Each page and the permission it needs (as in app/seller/layout.tsx).
const PAGES = [
  ['/seller', null], ['/seller/products', 'products.view'], ['/seller/products/new', 'products.manage'], ['/seller/deals', 'deals.manage'],
  ['/seller/orders', 'orders.view'], ['/seller/returns', 'orders.view'], ['/seller/rfqs', 'b2b.view'], ['/seller/purchase-orders', 'b2b.view'],
  ['/seller/payments', 'finance.view'], ['/seller/reviews', 'reviews.view'], ['/seller/team', 'owner'], ['/seller/settings', null],
];
const MENU = { '/seller/products': 'Products & stock', '/seller/deals': 'Deals', '/seller/orders': 'Orders', '/seller/returns': 'Returns', '/seller/rfqs': 'Quotation requests', '/seller/purchase-orders': 'Purchase orders', '/seller/payments': 'Payments', '/seller/reviews': 'Reviews', '/seller/team': 'Team & roles' };

test('each store role sees and can use exactly its own pages', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const problems = [];
  try {
    // The sample store has products, orders, returns and quotation requests, so the pages have real content.
    const { rows: [store] } = await db.query(`SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'`);
    for (const [key, role] of Object.entries(storeRoleDefaults)) {
      const ctx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
      const email = `role-${key.toLowerCase()}-${unique()}@example.test`;
      const reg = await ctx.request.post('/api/auth/register', { data: { accountType: 'customer', name: `${role.name} Person`, email, phone: phone(), password: PASSWORD, acceptTerms: true } });
      expect(reg.status()).toBe(201);
      await db.query(`INSERT INTO seller_members ("storeId", "userId", role, "storeRoleId") VALUES ($1, $2, 'STAFF', (SELECT id FROM store_roles WHERE "storeId" = $1 AND key = $3))`, [store.id, (await reg.json()).user.id, key]);
      const allowed = (needs) => !needs || (needs !== 'owner' && role.permissions.includes(needs));

      const page = await ctx.newPage();
      const refused = [];
      page.on('response', (r) => {
        const path = new URL(r.url()).pathname;
        if (!path.startsWith('/api/')) return;
        if (r.status() >= 500) problems.push(`${key} ${page.url()} → ${r.status()} ${path}`);
        if (r.status() === 403) refused.push(`${path}`);
      });

      // The menu lists exactly the allowed pages.
      await page.goto('/seller');
      const menu = page.getByRole('complementary', { name: 'Seller hub menu' });
      await expect(menu.getByRole('link', { name: 'Overview' })).toBeVisible();
      for (const [path, name] of Object.entries(MENU)) {
        const needs = PAGES.find(([p]) => p === path)[1];
        const shown = await menu.getByRole('link', { name, exact: true }).count();
        if (shown !== (allowed(needs) ? 1 : 0)) problems.push(`${key}: menu ${allowed(needs) ? 'misses' : 'shows'} ${name}`);
      }

      for (const [path, needs] of PAGES) {
        refused.length = 0;
        await page.goto(path);
        await page.waitForLoadState('networkidle');
        if (await page.getByText('Too many requests').count()) { await page.waitForTimeout(61_000); refused.length = 0; await page.goto(path); await page.waitForLoadState('networkidle'); }
        if (await page.getByRole('heading', { name: 'Something went wrong' }).count()) problems.push(`${key} ${path}: error page`);
        if (allowed(needs)) {
          if (await page.getByText('This page isn’t part of your role').count()) problems.push(`${key} ${path}: refused a page the role allows`);
          if (refused.length) problems.push(`${key} ${path}: page asked for what the role can't do: ${[...new Set(refused)].join(', ')}`);
        } else if (!(await page.getByText(/This page isn’t part of your role|Your role doesn’t include/).count())) {
          problems.push(`${key} ${path}: no "not part of your role" notice`);
        }
      }
      await ctx.close();
    }
  } finally {
    await db.end();
  }
  expect(problems).toEqual([]);
});
