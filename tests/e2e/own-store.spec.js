// IBazzzar's own store, end to end in the browser: the Admin sets it up in the console, publishes a product with a photo
// and its purchase cost, the site shows it as the official IBazzzar store, settings are changed later, and the profit
// page opens.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { resetTwoStep, setUpTwoStepInBrowser } from './two-step-helpers.js';

const SHOTS = process.env.E2E_SHOTS;

test('the Admin runs IBazzzar’s own store from the console', async ({ browser }) => {
  test.setTimeout(240_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    // Start without an own store (a previous run's store becomes an ordinary one).
    await db.query('UPDATE seller_stores SET "platformStore" = NULL WHERE "platformStore" = true');
    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    const photo = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#2f7d5d' } }).png().toBuffer();
    const sku = `IMS-${Date.now().toString(36).toUpperCase()}`;

    const page = await (await browser.newContext()).newPage();
    await page.goto('/admin/login');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(process.env.ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(process.env.ADMIN_PASSWORD);
    await page.getByRole('button', { name: /Sign in to the console/ }).click();
    await setUpTwoStepInBrowser(page);

    // Setup.
    await page.goto('/admin/store');
    await expect(page.getByRole('heading', { name: 'Set up IBazzzar’s own store' })).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/own-store-setup.png`, fullPage: true });
    await page.getByLabel('Store name').fill('Instamart Sell');
    await page.getByLabel('Main category').selectOption({ index: 1 });
    await page.getByLabel('About the store').fill('Everyday essentials sold and shipped by IBazzzar itself.');
    await page.getByLabel('Legal name of the company').fill('Opas Bizz Private Limited');
    await page.getByLabel('Contact phone').fill('9876501234');
    await page.getByLabel('Business type').selectOption('PRIVATE_LIMITED');
    await page.getByLabel('Warehouse name').fill('Opas bizz');
    await page.getByLabel('Building and street').fill('Plot 7, MIDC Bhosari');
    await page.getByLabel('City').fill('Pune');
    await page.getByLabel('PIN code').fill('411026');
    await page.getByLabel('State or union territory').selectOption('Maharashtra');
    await page.getByRole('button', { name: 'Create the store' }).click();
    await expect(page.getByText('Instamart Sell').first()).toBeVisible();
    await expect(page.getByText('No GSTIN yet')).toBeVisible();

    // A product with a photo and its purchase cost, published at once.
    await page.goto('/admin/store/products/new');
    await page.getByLabel('Product name').fill('Insulated steel bottle');
    await page.getByLabel('Brand').fill('Instamart Basics');
    await page.getByLabel('Category').selectOption({ index: 1 });
    await page.getByLabel('Description').fill('A one-litre insulated steel bottle that keeps water cold for a whole day.');
    await page.locator('input[type="file"]').setInputFiles({ name: 'bottle.png', mimeType: 'image/png', buffer: photo });
    await expect(page.locator('img[src^="/api/media/"]').first()).toBeVisible();
    await page.getByLabel('SKU').fill(sku);
    await page.getByLabel('Selling price (₹, incl. GST)').fill('599');
    await page.getByLabel('MRP (₹)').fill('799');
    await page.getByLabel('Purchase cost (₹ per unit)').fill('320');
    await page.getByLabel('Opening stock').fill('40');
    await page.getByRole('button', { name: 'Publish' }).click();
    await expect(page).toHaveURL(/\/admin\/store\/products$/);
    await expect(page.getByText('Insulated steel bottle').first()).toBeVisible();
    const { rows: [listing] } = await db.query(`SELECT l.status, l."costPaise", p.status AS product, p.slug FROM seller_listings l JOIN product_variants v ON v.id = l."variantId" JOIN catalog_products p ON p.id = v."catalogProductId" WHERE l.sku = $1`, [sku]);
    expect(listing).toMatchObject({ status: 'APPROVED', product: 'APPROVED', costPaise: '32000' });

    // The site shows it as the official store.
    const shopper = await (await browser.newContext()).newPage();
    await shopper.goto(`/products/${listing.slug}`);
    await expect(shopper.getByRole('heading', { level: 1, name: 'Insulated steel bottle' })).toBeVisible();
    await expect(shopper.getByText('Official IBazzzar store')).toBeVisible();
    await expect(shopper.getByRole('link', { name: /Instamart Sell/ })).toBeVisible();

    // Everything can be changed later: name, warehouse, GSTIN.
    await page.goto('/admin/store/settings');
    await expect(page.getByRole('heading', { name: 'Store settings' })).toBeVisible();
    await page.getByLabel('Store name').fill('Instamart Sell Plus');
    await page.getByLabel('Warehouse name').fill('Opas bizz — Bhosari');
    await page.getByLabel('Registered under GST').check();
    await page.getByRole('textbox', { name: /^GSTIN/ }).fill('27AABCU9603R1ZN');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/own-store-settings.png`, fullPage: true });
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Store updated')).toBeVisible();
    await expect(page.getByText('No GSTIN yet')).toHaveCount(0);
    const { rows: [store] } = await db.query(`SELECT s.name, s.gstin, w.name AS warehouse FROM seller_stores s JOIN warehouses w ON w."storeId" = s.id AND w."isDefault" WHERE s."platformStore" = true`);
    expect(store).toEqual({ name: 'Instamart Sell Plus', gstin: '27AABCU9603R1ZN', warehouse: 'Opas bizz — Bhosari' });

    // The other screens open: overview, orders, profit.
    for (const [path, text] of [['/admin/store', 'Instamart Sell Plus'], ['/admin/store/orders', 'Orders'], ['/admin/store/profit', 'Gross profit']]) {
      await page.goto(path);
      await expect(page.getByText(text).first()).toBeVisible();
    }
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/own-store-profit.png`, fullPage: true });
  } finally {
    await db.end();
  }
});
