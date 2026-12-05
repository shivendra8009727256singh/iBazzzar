// Moderation in the browser: a seller submits a product; the Admin asks for changes from the Moderation page; the seller
// sees the note, fixes the product page with "Edit product page" and sends it back; the Admin approves it and it is live.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { resetTwoStep, setUpTwoStepViaApi } from './two-step-helpers.js';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;

test('a product sent back by the Admin is fixed by the seller and approved', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    // A seller: a verified business that owns the seeded demo store.
    const sellerCtx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
    const email = `mod-${unique()}@example.test`;
    expect((await sellerCtx.request.post('/api/auth/register', { data: { accountType: 'business', name: 'Mod Seller', email, phone: phone(), password: 'Correct horse battery 9', acceptTerms: true, business: { legalName: `Mod ${unique()} Private Limited`, businessType: 'PRIVATE_LIMITED', gstRegistered: false, contactPhone: phone(), address: { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' } } } })).status()).toBe(201);
    const { rows: [store] } = await db.query(`SELECT id FROM seller_stores WHERE slug = 'the-everyday-collective'`);
    const { rows: [user] } = await db.query('SELECT id FROM users WHERE email = $1', [email]);
    await db.query(`INSERT INTO seller_members ("storeId", "userId", role) VALUES ($1, $2, 'OWNER') ON CONFLICT DO NOTHING`, [store.id, user.id]);
    const photo = async (bg) => {
      const png = await sharp({ create: { width: 600, height: 600, channels: 3, background: bg } }).png().toBuffer();
      const res = await sellerCtx.request.post('/api/seller/media', { headers: { 'Content-Type': 'image/png' }, data: png });
      expect(res.status()).toBe(201);
      return (await res.json()).media.url;
    };
    const name = `Moderated lamp ${unique()}`;
    const created = await sellerCtx.request.post('/api/seller/products', { data: { name, brand: 'Lumen', category: 'Home & Living', description: 'A solid brass table lamp with a linen shade.', images: [await photo('#2b6')], sku: `MOD-${unique()}`, pricePaise: 118000, mrpPaise: 150000, stock: 10 } });
    expect(created.status()).toBe(201);
    const { productId } = await created.json();

    // The Admin asks for changes from the Moderation page.
    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    const adminCtx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
    expect((await adminCtx.request.post('/api/auth/admin/login', { data: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } })).status()).toBe(200);
    await setUpTwoStepViaApi(adminCtx.request);
    const admin = await adminCtx.newPage();
    await admin.goto('/admin/moderation');
    const card = admin.locator('article').filter({ hasText: name });
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Request changes' }).click();
    await admin.getByLabel('What should the seller fix?').fill('Describe the bulb type and the cable length');
    await admin.getByRole('button', { name: 'Send' }).click();
    await expect(card).toBeHidden();

    // The seller sees the note, opens "Edit product page" and sends it back.
    const seller = await sellerCtx.newPage();
    await seller.goto('/seller/products');
    const row = seller.locator('article').filter({ hasText: name });
    await expect(row.getByText('Reviewer: Describe the bulb type and the cable length')).toBeVisible();
    await row.getByRole('link', { name: 'Edit product page' }).click();
    await expect(seller).toHaveURL(new RegExp(`/seller/products/${productId}/edit`));
    await expect(seller.getByRole('heading', { name: 'Edit product page' })).toBeVisible();
    await expect(seller.getByText('Describe the bulb type and the cable length')).toBeVisible();
    const description = seller.getByLabel('Description');
    await expect(description).toHaveValue('A solid brass table lamp with a linen shade.');
    await description.fill('A solid brass table lamp with a linen shade. Takes one E27 LED bulb (9 W, included); 1.8 m braided cable.');
    await seller.getByRole('button', { name: 'Send for review' }).click();
    await expect(seller).toHaveURL(/\/seller\/products$/);
    await expect(row.getByText('Reviewer:')).toBeHidden();

    // Back in the queue with the new text; the Admin approves it and it is live.
    await admin.reload();
    await expect(card.getByText('Takes one E27 LED bulb')).toBeVisible();
    await card.getByRole('button', { name: 'Approve' }).click();
    await expect(card).toBeHidden();
    const { rows: [p] } = await db.query('SELECT slug, status FROM catalog_products WHERE id = $1', [productId]);
    expect(p.status).toBe('APPROVED');
    const guest = await browser.newPage();
    await guest.goto(`/products/${p.slug}`);
    await expect(guest.getByRole('heading', { level: 1, name })).toBeVisible();
  } finally {
    await db.end();
  }
});
