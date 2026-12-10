// Flash deals in the browser: a seller runs a deal on their product; IBazzzar organises a sale that shares the discount;
// the seller joins it, staff approve, and the Deals page banner shows the live sale.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { resetTwoStep, signInAdminViaApi } from './two-step-helpers.js';

test.describe.configure({ mode: 'serial' });

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const local = (ms = 0) => { const d = new Date(Date.now() + ms); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const created = [];

test('seller deal, IBazzzar sale with a shared discount, approval and the Deals page banner', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const headers = { Origin: baseURL };
  // Two live products of the sample store that aren't in any deal.
  const { rows: [store] } = await db.query(`SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'`);
  const { rows: free } = await db.query(`
    SELECT l.id, cp.name FROM seller_listings l JOIN product_variants v ON v.id = l."variantId" JOIN catalog_products cp ON cp.id = v."catalogProductId"
     WHERE l."storeId" = $1 AND l.status = 'APPROVED' AND cp.status = 'APPROVED'
       AND NOT EXISTS (SELECT 1 FROM promotion_items pi WHERE pi."listingId" = l.id)
       AND (SELECT COALESCE(SUM(b."onHand" - b.reserved), 0) FROM inventory_balances b WHERE b."listingId" = l.id) >= 5
     ORDER BY cp.name LIMIT 2`, [store.id]);
  expect(free.length, 'two free products in the sample store').toBe(2);

  const sellerCtx = await browser.newContext({ extraHTTPHeaders: headers, viewport: { width: 1440, height: 1000 } });
  const reg = await sellerCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Deal Owner', email: `deals-${unique()}@example.test`, phone: phone(), password: 'Correct horse battery 9', acceptTerms: true } });
  expect(reg.status()).toBe(201);
  await db.query(`INSERT INTO seller_members ("storeId", "userId", role) VALUES ($1, $2, 'OWNER')`, [store.id, (await reg.json()).user.id]);
  const seller = await sellerCtx.newPage();

  const adminCtx = await browser.newContext({ extraHTTPHeaders: headers, viewport: { width: 1440, height: 1000 } });
  await resetTwoStep(db, process.env.ADMIN_EMAIL);
  await signInAdminViaApi(adminCtx.request);
  const admin = await adminCtx.newPage();

  try {
    // 1. The seller's own deal.
    await seller.goto('/seller/deals');
    await expect(seller.getByRole('heading', { name: 'Deals', exact: true })).toBeVisible();
    await seller.getByRole('button', { name: 'New deal' }).first().click();
    const form = seller.getByRole('dialog', { name: 'New deal' });
    await form.getByLabel('Deal name').fill('Weekend lamp sale');
    await form.getByLabel('Discount %').fill('25');
    await form.getByLabel('Starts').fill(local(60_000));
    await form.getByLabel('Ends').fill(local(2 * 86_400_000));
    await form.getByLabel('Find your products').fill(free[0].name);
    await form.getByRole('checkbox').first().check();
    await seller.screenshot({ path: '.local/deals-seller-new.png' });
    await form.getByRole('button', { name: 'Create deal' }).click();
    await expect(seller.getByText('Deal created')).toBeVisible();
    await expect(seller.getByRole('article', { name: 'Weekend lamp sale' })).toContainText('25% off');
    const { rows: [mine] } = await db.query(`SELECT id FROM promotions WHERE name = 'Weekend lamp sale' AND "storeId" = $1 ORDER BY "createdAt" DESC LIMIT 1`, [store.id]);
    created.push(mine.id);

    // 2. IBazzzar organises a sale: 40% off, IBazzzar pays 40% of the discount, ₹5,000 budget.
    await admin.goto('/admin/promotions');
    await admin.getByRole('button', { name: 'New IBazzzar sale' }).click();
    const sale = admin.getByRole('dialog', { name: 'New IBazzzar sale' });
    const name = `Festive Sale ${unique()}`;
    await sale.getByLabel('Sale name').fill(name);
    await sale.getByLabel('Discount %').fill('40');
    await sale.getByLabel('Description').fill('IBazzzar’s festive sale with extra savings.');
    await sale.getByLabel('IBazzzar pays (% of the discount)').fill('40');
    await sale.getByLabel(/IBazzzar budget/).fill('5000');
    await expect(sale.getByText('On a ₹1,000 product')).toBeVisible();
    await expect(sale).toContainText('Shopper pays ₹600');
    await expect(sale).toContainText('The seller is paid ₹760 before commission');
    await sale.getByLabel('Starts').fill(local(60_000));
    await sale.getByLabel('Ends').fill(local(2 * 86_400_000));
    await admin.screenshot({ path: '.local/deals-admin-new-sale.png' });
    await sale.getByRole('button', { name: 'Create sale' }).click();
    await expect(admin.getByText('Sale created')).toBeVisible();
    const { rows: [event] } = await db.query(`SELECT id FROM promotions WHERE name = $1`, [name]);
    created.push(event.id);

    // 3. The seller sees the split and joins with their other product.
    await seller.reload();
    await seller.getByRole('tab', { name: /IBazzzar sales/ }).click();
    const card = seller.getByRole('article', { name });
    await expect(card).toContainText('You fund 60% of the discount and IBazzzar funds 40%');
    await card.getByRole('button', { name: 'Add products' }).click();
    const join = seller.getByRole('dialog', { name: `Add products to “${name}”` });
    await join.getByLabel('Find your products').fill(free[1].name);
    await join.getByRole('checkbox').first().check();
    await join.getByRole('button', { name: 'Agree and send for approval' }).click();
    await expect(seller.getByText('Sent to IBazzzar for approval')).toBeVisible();
    await expect(card).toContainText('Waiting for approval');
    await seller.screenshot({ path: '.local/deals-seller-sale.png' });

    // 4. Staff approve it.
    await admin.reload();
    const row = admin.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText('1 waiting');
    await row.getByRole('button', { name: 'Open' }).click();
    const detail = admin.getByRole('dialog', { name });
    await detail.getByRole('button', { name: 'Approve' }).click();
    await expect(admin.getByText('Added to the sale')).toBeVisible();
    await expect(detail).toContainText('In the sale');
    await admin.screenshot({ path: '.local/deals-admin-detail.png' });

    // 5. The Deals page: the live IBazzzar sale takes the banner; every live deal is listed with filters.
    await db.query(`UPDATE promotions SET "startsAt" = now() - interval '1 minute' WHERE id = ANY($1::uuid[])`, [created]);
    const guest = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
    await expect(async () => {
      await guest.goto('/deals');
      await expect(guest.getByText('IBazzzar sale · live now')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 60_000 }); // the page caches deals for up to 30 seconds
    await expect(guest.getByRole('heading', { name, level: 1 })).toBeVisible();
    await guest.screenshot({ path: '.local/deals-page-banner.png' });
    await expect(guest.getByRole('heading', { name: 'Live deals' })).toBeVisible();
    await guest.getByRole('button', { name: '50% off or more' }).click();
    await expect(guest.getByText('No deals match')).toBeVisible();
    await guest.getByRole('button', { name: 'All deals' }).click();
    await guest.getByRole('heading', { name: 'Live deals' }).scrollIntoViewIfNeeded();
    await guest.screenshot({ path: '.local/deals-page-live.png' });
  } finally {
    // Leave prices as they were for the other specs.
    if (created.length) await db.query(`UPDATE promotions SET "stoppedAt" = now(), "stopReason" = 'End of browser test' WHERE id = ANY($1::uuid[])`, [created]);
    await db.end();
    await sellerCtx.close();
    await adminCtx.close();
  }
});
