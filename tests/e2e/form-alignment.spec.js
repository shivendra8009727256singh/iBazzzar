// Form fields placed side by side must line up: their inputs start at the same height and are the same size, and a
// button placed in the same row sits level with the inputs. Checked on the forms of every area.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { resetTwoStep, setUpTwoStepViaApi } from './two-step-helpers.js';

const TOLERANCE = 2; // px
const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';
const SHOTS = process.env.E2E_SHOTS;

/** Runs in the page: rows of fields (same container, same top) whose inputs or buttons don't line up. */
async function misaligned(page) {
  return page.evaluate((tol) => {
    const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible'; };
    const controlOf = (field) => [...field.querySelectorAll('input, select, textarea')].find((c) => !['checkbox', 'radio', 'hidden', 'file'].includes(c.type) && visible(c));
    const describe = (field) => (field.querySelector('label')?.textContent ?? '').trim().slice(0, 30);
    const issues = [];
    const byParent = new Map();
    for (const field of document.querySelectorAll('.field')) {
      if (!visible(field) || !field.parentElement) continue;
      const list = byParent.get(field.parentElement) ?? [];
      list.push(field);
      byParent.set(field.parentElement, list);
    }
    for (const [parent, fields] of byParent) {
      // Fields in one visual row: their boxes start within a few pixels of each other.
      const rows = [];
      for (const f of fields) {
        const top = f.getBoundingClientRect().top;
        const row = rows.find((r) => Math.abs(r.top - top) <= tol + 1);
        if (row) row.fields.push(f); else rows.push({ top, fields: [f] });
      }
      for (const row of rows) {
        const controls = row.fields.map((f) => ({ f, c: controlOf(f) })).filter((x) => x.c);
        if (controls.length >= 2) {
          const tops = controls.map((x) => x.c.getBoundingClientRect().top);
          if (Math.max(...tops) - Math.min(...tops) > tol) issues.push(`inputs not level: ${controls.map((x) => `"${describe(x.f)}"@${Math.round(x.c.getBoundingClientRect().top)}`).join(', ')}`);
          const single = controls.filter((x) => x.c.tagName !== 'TEXTAREA');
          const heights = single.map((x) => x.c.getBoundingClientRect().height);
          if (heights.length >= 2 && Math.max(...heights) - Math.min(...heights) > tol) issues.push(`inputs of different height: ${single.map((x) => `"${describe(x.f)}" ${Math.round(x.c.getBoundingClientRect().height)}px`).join(', ')}`);
        }
        // A button sharing the row should sit level with the inputs (not with a hint below them).
        const ref = controls.find((x) => x.c.tagName !== 'TEXTAREA');
        if (!ref) continue;
        const r = ref.c.getBoundingClientRect();
        for (const btn of parent.querySelectorAll(':scope > button, :scope > .btn, :scope > div > button')) {
          if (!visible(btn) || btn.closest('.field')) continue;
          const b = btn.getBoundingClientRect();
          const sameRow = b.top < r.bottom + 4 && b.bottom > r.top - 4;
          if (sameRow && Math.abs((b.top + b.bottom) / 2 - (r.top + r.bottom) / 2) > 4) issues.push(`button "${btn.textContent.trim().slice(0, 25)}" not level with "${describe(ref.f)}"`);
        }
      }
    }
    return [...new Set(issues)];
  }, TOLERANCE);
}

async function check(page, label, report) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(250);
  const found = await misaligned(page);
  for (const issue of found) report.push(`${label}: ${issue}`);
  if (SHOTS && found.length) await page.screenshot({ path: `${SHOTS}/align-${label.replace(/\W+/g, '-')}.png`, fullPage: true });
}

/** Clicks the first visible button whose name matches, if there is one (opens add/new forms). */
async function open(page, name) {
  const b = page.getByRole('button', { name }).first();
  if (await b.isVisible().catch(() => false)) { await b.click(); await page.waitForTimeout(300); }
}

test('fields placed side by side line up on every form', async ({ browser, baseURL }) => {
  test.setTimeout(600_000);
  const report = [];
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const headers = { Origin: baseURL };
  try {
    const guest = await (await browser.newContext()).newPage();
    for (const path of ['/register', '/register?type=business', '/register?type=seller', '/login', '/reset-password', '/sell', '/support', '/admin/login']) {
      await guest.goto(path);
      await check(guest, `guest ${path}`, report);
    }
    // Registration forms for business and seller (tabs inside /register).
    await guest.goto('/register');
    for (const tab of [/Business/, /Seller/]) {
      const t = guest.getByRole('tab', { name: tab }).first();
      if (await t.isVisible().catch(() => false)) { await t.click(); await check(guest, `guest register ${tab.source}`, report); }
    }

    // A shopper with something in the cart reaches checkout; then account forms.
    const shopperCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const email = `align-${unique()}@example.test`;
    expect((await shopperCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Align Check', email, phone: phone(), password: PASSWORD, acceptTerms: true } })).status()).toBe(201);
    const shopper = await shopperCtx.newPage();
    await shopper.goto('/products/everyday-canvas-tote');
    await shopper.getByRole('button', { name: 'Add to Cart' }).first().click();
    await shopper.waitForTimeout(500);
    await shopper.goto('/checkout');
    await check(shopper, 'shopper /checkout', report);
    for (const path of ['/account/addresses', '/account/profile', '/account/support', '/account/returns']) {
      await shopper.goto(path);
      await open(shopper, /Add (a new )?address|New request|Add/);
      await check(shopper, `shopper ${path}`, report);
    }

    // A business (verified) and the seller store it is given.
    const bizCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const bizEmail = `align-biz-${unique()}@example.test`;
    expect((await bizCtx.request.post('/api/auth/register', { data: { accountType: 'business', name: 'Align Biz', email: bizEmail, phone: phone(), password: PASSWORD, acceptTerms: true, business: { legalName: `Align ${unique()} Private Limited`, businessType: 'PRIVATE_LIMITED', gstRegistered: false, contactPhone: phone(), address: { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' } } } })).status()).toBe(201);
    await db.query(`UPDATE organizations SET status = 'APPROVED' WHERE id = (SELECT "organizationId" FROM organization_members m JOIN users u ON u.id = m."userId" WHERE u.email = $1)`, [bizEmail]);
    const biz = await bizCtx.newPage();
    for (const path of ['/business/rfqs/new', '/business/addresses', '/business/team', '/business/statement', '/business/spend']) {
      await biz.goto(path);
      await open(biz, /Add (an )?address|Add address/);
      await check(biz, `business ${path}`, report);
    }
    const { rows: [store] } = await db.query(`SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'`);
    const { rows: [bizUser] } = await db.query('SELECT id FROM users WHERE email = $1', [bizEmail]);
    await db.query(`INSERT INTO seller_members ("storeId", "userId", role) VALUES ($1, $2, 'OWNER') ON CONFLICT DO NOTHING`, [store.id, bizUser.id]);
    for (const path of ['/seller/products/new', '/seller/settings', '/seller/products', '/seller/orders', '/seller/rfqs']) {
      await biz.goto(path);
      await check(biz, `seller ${path}`, report);
    }

    // The console: every section, with its "new" forms opened where there is one.
    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    const adminCtx = await browser.newContext({ extraHTTPHeaders: headers });
    expect((await adminCtx.request.post('/api/auth/admin/login', { data: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })).status()).toBe(200);
    await setUpTwoStepViaApi(adminCtx.request);
    const admin = await adminCtx.newPage();
    for (const section of ['settings', 'cms', 'coupons', 'promotions', 'notifications', 'emails', 'staff', 'categories', 'brands', 'products', 'inventory', 'orders', 'customers', 'organizations', 'sellers', 'shipping', 'returns', 'payments', 'refunds', 'finance', 'reports', 'audit', 'media', 'support', 'b2b', 'analytics', 'store', 'store/settings', 'store/products/new']) {
      await admin.goto(`/admin/${section}`);
      await check(admin, `admin /${section}`, report);
      await open(admin, /^(New|Add|Create)\b/);
      await check(admin, `admin /${section} (new)`, report);
      await admin.keyboard.press('Escape');
    }
  } finally {
    await db.end();
  }
  expect([...new Set(report)]).toEqual([]);
});
