// The platform fee in the browser: shoppers see "Platform fee ⓘ" in the price details; finance changes it in Admin → Settings.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { resetTwoStep, signInAdminViaApi } from './two-step-helpers.js';

test.describe.configure({ mode: 'serial' });

const priceDetails = (page) => page.getByRole('region', { name: 'Price details' });
/** Saves the form and waits until the server has stored it (the shopper's page is reloaded right after). */
async function saveFees(admin, form) {
  const saved = admin.waitForResponse((r) => r.url().endsWith('/api/admin/settings/fees') && r.request().method() === 'PUT');
  await form.getByRole('button', { name: 'Save platform fee' }).click();
  expect((await saved).status()).toBe(200);
}
const feeRow = (page) => priceDetails(page).locator('div').filter({ has: page.getByText('Platform fee', { exact: true }) }).last();

test('shoppers see the platform fee with its explanation, and finance can change it', async ({ page, browser, baseURL }) => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await page.goto('/products/everyday-canvas-tote');
    await page.getByRole('button', { name: 'Add to Cart' }).first().click();
    await expect(page.getByText('Added to cart')).toBeVisible();
    await page.goto('/cart');
    await expect(feeRow(page)).toContainText('₹15');
    await page.getByRole('button', { name: 'What is the platform fee?' }).click();
    const note = page.getByRole('dialog');
    await expect(note).toContainText('secure payments');
    await expect(note).toContainText('Includes GST');
    await page.screenshot({ path: '.local/platform-fee-cart.png' });
    await page.keyboard.press('Escape');
    await expect(note).toBeHidden();

    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    const adminCtx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL }, viewport: { width: 1440, height: 1000 } });
    await signInAdminViaApi(adminCtx.request);
    const admin = await adminCtx.newPage();
    await admin.goto('/admin/settings');
    const form = admin.getByRole('region', { name: 'Platform fee' });
    await expect(form.getByLabel('Fee per order (₹)')).toHaveValue('15');
    await form.getByLabel('Fee per order (₹)').fill('20');
    await expect(form.getByText('Shoppers will see:')).toContainText('Platform fee ₹20');
    await form.scrollIntoViewIfNeeded();
    await admin.screenshot({ path: '.local/platform-fee-admin.png' });
    await saveFees(admin, form);

    await page.reload();
    await expect(feeRow(page)).toContainText('₹20');

    // Switched off: the row disappears.
    await form.getByLabel('Charge a platform fee').uncheck();
    await saveFees(admin, form);
    await page.reload();
    await expect(priceDetails(page)).toBeVisible();
    await expect(priceDetails(page).getByText('Platform fee', { exact: true })).toHaveCount(0);

    // Back to the default for the other specs.
    await form.getByLabel('Charge a platform fee').check();
    await form.getByLabel('Fee per order (₹)').fill('15');
    await saveFees(admin, form);
    await expect.poll(async () => (await db.query(`SELECT value FROM settings WHERE key = 'fees'`)).rows[0]?.value?.platformFeePaise).toBe(1500);
    await adminCtx.close();
  } finally {
    await db.end();
  }
});
