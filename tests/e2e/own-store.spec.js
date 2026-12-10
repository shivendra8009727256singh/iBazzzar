// IBazzzar's own store, end to end in the browser: the Admin sets it up in the console, publishes a product with a photo
// and its purchase cost, the site shows it as the official IBazzzar store, settings are changed later, and the profit
// page opens.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { resetTwoStep, enterEmailCode } from './two-step-helpers.js';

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
    await enterEmailCode(page);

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

    // The overview speaks for the own store: no bank-account prompt, no payable balance.
    await page.goto('/admin/store');
    await expect(page.getByText('Commission & payouts')).toBeVisible();
    await expect(page.getByText('Add your bank account')).toHaveCount(0);
    await expect(page.getByText('Payable balance')).toHaveCount(0);

    // A customer orders; the order is packed and shipped from the console.
    const { rows: [{ id: listingId }] } = await db.query('SELECT id FROM seller_listings WHERE sku = $1', [sku]);
    const buyerCtx = await browser.newContext({ extraHTTPHeaders: { Origin: new URL(page.url()).origin } });
    const buyerEmail = `own-buyer-${Date.now()}@example.test`;
    expect((await buyerCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Neha Kulkarni', email: buyerEmail, phone: `9${String(Date.now()).slice(-9)}`, password: 'Correct horse battery 9', acceptTerms: true } })).status()).toBe(201);
    const placed = await buyerCtx.request.post('/api/checkout', { headers: { 'Idempotency-Key': `own-${Date.now()}` }, data: { items: [{ listingId, quantity: 2 }], address: { name: 'Neha Kulkarni', phone: '9876543210', line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411002' }, paymentMethod: 'COD' } });
    expect(placed.status()).toBe(201);
    const orderNumber = (await placed.json()).order.number;
    await page.goto('/admin/store/orders');
    const parcel = page.locator('article').filter({ hasText: orderNumber }).first();
    await expect(parcel).toBeVisible();
    await parcel.getByRole('button', { name: 'Mark packed' }).click();
    // A packed parcel moves to the "To ship" tab.
    await expect(parcel).toHaveCount(0);
    await page.getByRole('tab', { name: 'To ship' }).click();
    await expect(parcel.getByRole('button', { name: 'Ship' })).toBeVisible();
    await parcel.getByRole('button', { name: 'Ship' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm shipment' }).click();
    await expect(page.getByText('Shipped. Invoice issued.')).toBeVisible();
    const { rows: [shipped] } = await db.query(`SELECT so.status, i.number FROM seller_orders so JOIN orders o ON o.id = so."orderId" LEFT JOIN invoices i ON i."sellerOrderId" = so.id WHERE o.number = $1`, [orderNumber]);
    expect(shipped.status).toBe('SHIPPED');
    expect(shipped.number).toMatch(/^INV\//);

    // An ordinary seller's hub is unchanged: products wait for review and there is no purchase-cost field.
    const { rows: [sellerStore] } = await db.query(`SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'`);
    const sellerCtx = await browser.newContext({ extraHTTPHeaders: { Origin: new URL(page.url()).origin } });
    const sellerEmail = `own-seller-${Date.now()}@example.test`;
    const reg = await sellerCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Store Keeper', email: sellerEmail, phone: `8${String(Date.now()).slice(-9)}`, password: 'Correct horse battery 9', acceptTerms: true } });
    await db.query(`INSERT INTO seller_members ("storeId", "userId", role) VALUES ($1, $2, 'OWNER')`, [sellerStore.id, (await reg.json()).user.id]);
    const seller = await sellerCtx.newPage();
    await seller.goto('/seller/products/new');
    await expect(seller.getByRole('button', { name: 'Submit for review' })).toBeVisible();
    await expect(seller.getByLabel('Purchase cost (₹ per unit)')).toHaveCount(0);
    await seller.goto('/seller');
    await expect(seller.getByRole('complementary', { name: 'Seller hub menu' })).toBeVisible();
    await expect(seller.getByText('Payable balance')).toBeVisible();
  } finally {
    await db.end();
  }
});
