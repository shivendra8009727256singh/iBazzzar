// Text must be readable everywhere: every visible piece of text is checked against the background it sits on.
// A contrast below 3:1 means it is practically invisible (for example light text inherited from a dark section into a
// white card). Covers public pages, the Admin's two-step screens, the console, and the shopper, business and seller areas.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { resetTwoStep, totp } from './two-step-helpers.js';

const MIN_CONTRAST = 3;
const SHOTS = process.env.E2E_SHOTS;
const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';

/** Runs in the page: text whose colour is too close to its background. Text over images or gradients is skipped. */
async function lowContrast(page) {
  return page.evaluate((min) => {
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = '1'] = m[1].split(/[ ,/]+/).filter(Boolean); return [Number(r), Number(g), Number(b), Number(a)]; };
    const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const blend = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const background = (el) => {
      const layers = [];
      for (let n = el; n; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.backgroundImage && s.backgroundImage !== 'none') return null; // gradient or picture: can't judge
        const c = parse(s.backgroundColor);
        if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
      }
      let bg = [255, 255, 255, 1];
      for (const c of layers.reverse()) bg = blend(c, bg);
      return bg;
    };
    const issues = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const el = t.parentElement;
      if (!el || seen.has(el) || !t.textContent.trim()) continue;
      seen.add(el);
      if (el.closest('[aria-hidden="true"], script, style, noscript, svg, .sr-only, [data-sonner-toaster]')) continue;
      const rect = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (rect.width < 1 || rect.height < 1 || s.visibility !== 'visible') continue;
      let opacity = 1;
      for (let n = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
      if (opacity < 0.1) continue;
      const bg = background(el);
      if (!bg) continue;
      const fg = parse(s.color);
      if (!fg) continue;
      const shown = blend([fg[0], fg[1], fg[2], fg[3] * opacity], bg);
      const [a, b] = [lum(shown), lum(bg)].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      if (ratio < min) issues.push(`${ratio.toFixed(2)}:1 "${t.textContent.trim().slice(0, 50)}" <${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 60)}">`);
    }
    return issues;
  }, MIN_CONTRAST);
}

async function check(page, label, report) {
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);
  for (const issue of await lowContrast(page)) report.push(`${label}: ${issue}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label.replace(/\W+/g, '-')}.png` });
}

test('text is readable on every page and every two-step screen', async ({ browser, baseURL }) => {
  test.setTimeout(600_000);
  const report = [];
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const headers = { Origin: baseURL };
  try {
    // Public pages.
    const guest = await (await browser.newContext()).newPage();
    for (const path of ['/', '/products', '/products/everyday-canvas-tote', '/deals', '/brands', '/sellers', '/wholesale', '/sell', '/support', '/cart', '/login', '/login?portal=staff', '/register', '/admin/login', '/reset-password']) {
      await guest.goto(path);
      await check(guest, `guest ${path}`, report);
    }

    // The Admin: password, the setup screen, the QR step, recovery codes, the console; then sign out and the code step.
    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    const adminCtx = await browser.newContext();
    const admin = await adminCtx.newPage();
    await admin.goto('/admin/login');
    await admin.getByRole('textbox', { name: 'Email', exact: true }).fill(process.env.ADMIN_EMAIL);
    await admin.locator('input[autocomplete="current-password"]').fill(process.env.ADMIN_PASSWORD);
    await admin.getByRole('button', { name: /Sign in to the console/ }).click();
    await expect(admin.getByRole('heading', { name: 'Two-step sign-in required' })).toBeVisible();
    await check(admin, 'admin two-step required', report);
    await admin.getByRole('button', { name: 'Set up two-step sign-in' }).click();
    await expect(admin.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
    await check(admin, 'admin two-step QR', report);
    const secret = (await admin.locator('code').first().textContent()).replace(/\s/g, '');
    await admin.getByLabel('Code from your app').fill(totp(secret));
    await admin.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
    await expect(admin.getByText('Save your recovery codes now')).toBeVisible();
    await check(admin, 'admin recovery codes', report);
    await admin.getByLabel('I have saved these codes somewhere safe').check();
    await admin.getByRole('button', { name: 'Done' }).click();
    await expect(admin.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)/ })).toBeVisible();
    for (const section of ['', 'orders', 'customers', 'products', 'finance', 'settings', 'staff', 'store', 'store/settings', 'store/products/new', 'store/profit']) {
      await admin.goto(`/admin/${section}`);
      await check(admin, `admin console /${section}`, report);
    }
    await adminCtx.clearCookies();
    await admin.goto('/admin/login');
    await admin.getByRole('textbox', { name: 'Email', exact: true }).fill(process.env.ADMIN_EMAIL);
    await admin.locator('input[autocomplete="current-password"]').fill(process.env.ADMIN_PASSWORD);
    await admin.getByRole('button', { name: /Sign in to the console/ }).click();
    await expect(admin.getByLabel('Code from your app')).toBeVisible();
    await check(admin, 'admin code step', report);
    await admin.getByRole('button', { name: 'Lost your phone? Use a recovery code' }).click();
    await check(admin, 'admin recovery-code step', report);
    await admin.getByRole('button', { name: 'Use the code from my app instead' }).click();
    await admin.getByLabel('Code from your app').fill('000000');
    await admin.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(admin.getByText(/That code isn’t right/)).toBeVisible();
    await check(admin, 'admin wrong code', report);
    await admin.getByLabel('Code from your app').fill(totp(secret, Date.now() + 30_000));
    await admin.getByRole('button', { name: 'Verify and sign in' }).click();
    await expect(admin.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)/ })).toBeVisible();

    // A shopper: account pages, and the two-step section of Profile & security opened for setup.
    const shopperCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const email = `read-${unique()}@example.test`;
    expect((await shopperCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Read Check', email, phone: phone(), password: PASSWORD, acceptTerms: true } })).status()).toBe(201);
    const shopper = await shopperCtx.newPage();
    for (const path of ['/account', '/account/orders', '/account/profile', '/account/notifications', '/wishlist']) {
      await shopper.goto(path);
      await check(shopper, `shopper ${path}`, report);
    }
    await shopper.goto('/account/profile');
    await shopper.locator('#two-step').getByRole('button', { name: 'Turn on' }).click();
    await shopper.getByRole('button', { name: 'Set up two-step sign-in' }).click();
    await expect(shopper.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
    await check(shopper, 'shopper profile two-step setup', report);

    // Business and seller areas.
    const bizCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const bizEmail = `read-biz-${unique()}@example.test`;
    expect((await bizCtx.request.post('/api/auth/register', { data: { accountType: 'business', name: 'Read Biz', email: bizEmail, phone: phone(), password: PASSWORD, acceptTerms: true, business: { legalName: `Read Check ${unique()} Private Limited`, businessType: 'PRIVATE_LIMITED', gstRegistered: false, contactPhone: phone(), address: { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' } } } })).status()).toBe(201);
    await db.query(`UPDATE organizations SET status = 'APPROVED' WHERE id = (SELECT "organizationId" FROM organization_members m JOIN users u ON u.id = m."userId" WHERE u.email = $1)`, [bizEmail]);
    const biz = await bizCtx.newPage();
    for (const path of ['/business', '/business/rfqs/new', '/business/credit', '/business/team']) {
      await biz.goto(path);
      await check(biz, `business ${path}`, report);
    }
    const { rows: [store] } = await db.query(`SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'`);
    const { rows: [bizUser] } = await db.query('SELECT id FROM users WHERE email = $1', [bizEmail]);
    await db.query(`INSERT INTO seller_members ("storeId", "userId", role) VALUES ($1, $2, 'OWNER') ON CONFLICT DO NOTHING`, [store.id, bizUser.id]);
    for (const path of ['/seller', '/seller/products', '/seller/orders', '/seller/settings']) {
      await biz.goto(path);
      await check(biz, `seller ${path}`, report);
    }
  } finally {
    await db.end();
  }
  expect(report).toEqual([]);
});
