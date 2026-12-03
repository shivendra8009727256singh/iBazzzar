// The Admin gives a brand a logo and a description; the storefront shows them on the brands page and on the brand's
// product listing; without a logo the brand's initials are shown.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { resetTwoStep, setUpTwoStepInBrowser } from './two-step-helpers.js';

const SHOTS = process.env.E2E_SHOTS;

test('a brand logo and description added in the console appear on the site, and can be removed', async ({ browser }) => {
  test.setTimeout(180_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const { rows: [brand] } = await db.query(`SELECT b.name, b.slug FROM brands b WHERE EXISTS (SELECT 1 FROM catalog_products p WHERE p."brandId" = b.id AND p.status = 'APPROVED') ORDER BY b.name LIMIT 1`);
    await db.query(`UPDATE brands SET "logoUrl" = NULL, description = NULL WHERE slug = $1`, [brand.slug]);
    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    const logo = await sharp({ create: { width: 256, height: 256, channels: 4, background: { r: 196, g: 150, b: 60, alpha: 1 } } }).png().toBuffer();
    const description = `${brand.name} makes everyday essentials with care, sourced from small Indian workshops.`;

    const page = await (await browser.newContext()).newPage();
    await page.goto('/admin/login');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(process.env.ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(process.env.ADMIN_PASSWORD);
    await page.getByRole('button', { name: /Sign in to the console/ }).click();
    await setUpTwoStepInBrowser(page);

    // Console: edit the brand, upload a logo, write a description.
    await page.goto(`/admin/brands?q=${encodeURIComponent(brand.name)}`);
    const row = page.getByRole('row').filter({ hasText: brand.name }).first();
    await row.getByRole('button', { name: 'Edit' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Without a logo the site shows the brand’s initials.')).toBeVisible();
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: logo });
    await expect(dialog.getByRole('img', { name: `${brand.name} logo` })).toBeVisible();
    await expect(dialog.getByText('Replace logo')).toBeVisible();
    await dialog.getByLabel('Description').fill(description);
    if (SHOTS) await page.screenshot({ path: SHOTS + '/brand-editor.png' });
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('row').filter({ hasText: description.slice(0, 30) })).toBeVisible();

    // Storefront: brands page and the brand's own listing.
    const shopper = await (await browser.newContext()).newPage();
    await shopper.goto('/brands');
    await expect(shopper.getByRole('img', { name: `${brand.name} logo` }).first()).toBeVisible();
    await expect(shopper.getByText(description).first()).toBeVisible();
    if (SHOTS) await shopper.screenshot({ path: SHOTS + '/brands-page.png', fullPage: true });
    await shopper.goto(`/products?brand=${brand.slug}`);
    await expect(shopper.getByRole('heading', { level: 1, name: brand.name })).toBeVisible();
    await expect(shopper.getByRole('img', { name: `${brand.name} logo` })).toBeVisible();
    await expect(shopper.getByText(description)).toBeVisible();
    if (SHOTS) await shopper.screenshot({ path: SHOTS + '/brand-listing.png' });

    // Remove the logo and clear the description: the site falls back to initials.
    await row.getByRole('button', { name: 'Edit' }).click();
    await dialog.getByRole('button', { name: 'Remove' }).click();
    await dialog.getByLabel('Description').fill('');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).toHaveCount(0);
    const { rows: [after] } = await db.query('SELECT "logoUrl", description FROM brands WHERE slug = $1', [brand.slug]);
    expect(after).toEqual({ logoUrl: null, description: null });
    // The storefront caches the brand list for a few minutes; the API answers straight away.
    const api = await shopper.request.get('/api/brands');
    const listed = (await api.json()).brands.find((b) => b.slug === brand.slug);
    expect(listed).toMatchObject({ logoUrl: null, description: null });
  } finally {
    await db.end();
  }
});
