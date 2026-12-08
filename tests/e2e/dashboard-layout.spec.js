// Dashboards (My account, Business, Seller hub) fill the screen: no footer and no empty space under them; on a desktop
// the side menu stays put while only the page on the right scrolls, and a new page starts at the top.
import { test, expect } from '@playwright/test';
import pg from 'pg';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const postal = { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' };

async function register(browser, baseURL, body) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL }, viewport: { width: 1440, height: 900 } });
  const res = await ctx.request.post('/api/auth/register', { data: { name: 'Layout Check', email: `${body.accountType}-${unique()}@example.test`, phone: phone(), password: 'Correct horse battery 9', acceptTerms: true, ...body } });
  expect(res.status()).toBe(201);
  return { ctx, id: (await res.json()).user.id };
}

/** The window itself doesn't scroll, there's no footer, the menu stays where it is while the pane scrolls. */
async function checkDesktop(page, path, nextPath) {
  await page.goto(path);
  const pane = page.locator('[data-workspace-pane]');
  await expect(page.locator('h1').first()).toBeVisible();
  await expect(page.locator('footer')).toHaveCount(0);
  const doc = await page.evaluate(() => ({ scroll: document.scrollingElement.scrollHeight, view: window.innerHeight }));
  expect(doc.scroll, `${path}: page taller than the screen`).toBeLessThanOrEqual(doc.view + 1);
  // The pane reaches the bottom of the screen: no empty band under the dashboard.
  const box = await pane.boundingBox();
  expect(Math.round(box.y + box.height), `${path}: space under the dashboard`).toBeGreaterThanOrEqual(doc.view - 1);
  const menu = page.locator('aside nav').first();
  const before = (await menu.boundingBox()).y;
  const scrolls = await pane.evaluate((el) => el.scrollHeight > el.clientHeight);
  if (scrolls) {
    await pane.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    expect(await pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect((await menu.boundingBox()).y).toBe(before);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    // Another page of the same dashboard starts at the top.
    await page.locator(`aside a[href="${nextPath}"]`).click();
    await expect(page).toHaveURL(new RegExp(`${nextPath}$`));
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBe(0);
  }
  return scrolls;
}

test('dashboards fill the screen: fixed menu, scrolling page, no footer', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const customer = await register(browser, baseURL, { accountType: 'customer' });
    const owner = await register(browser, baseURL, { accountType: 'business', business: { legalName: `Layout ${unique()} Private Limited`, businessType: 'PRIVATE_LIMITED', gstRegistered: false, contactPhone: phone(), address: postal } });
    await db.query(`UPDATE organizations SET status = 'APPROVED' WHERE id = (SELECT "organizationId" FROM organization_members WHERE "userId" = $1)`, [owner.id]);
    const seller = await register(browser, baseURL, { accountType: 'customer' });
    await db.query(`INSERT INTO seller_members ("storeId", "userId", role) VALUES ((SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'), $1, 'OWNER')`, [seller.id]);

    let scrolled = 0;
    for (const [p, path, next] of [[customer, '/account/profile', '/account/orders'], [owner, '/business', '/business/orders'], [seller, '/seller', '/seller/orders'], [seller, '/seller/products', '/seller/orders']]) {
      const page = await p.ctx.newPage();
      if (await checkDesktop(page, path, next)) scrolled++;
      await page.close();
    }
    expect(scrolled, 'at least one dashboard page is long enough to scroll').toBeGreaterThan(0);

    // On a phone the dashboard is an ordinary page, still without the footer.
    const phonePage = await customer.ctx.newPage();
    await phonePage.setViewportSize({ width: 390, height: 844 });
    await phonePage.goto('/account');
    await expect(phonePage.locator('h1').first()).toBeVisible();
    await expect(phonePage.locator('footer')).toHaveCount(0);
  } finally {
    await db.end();
  }
});
