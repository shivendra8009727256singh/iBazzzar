// Problems are shown calmly and with a way forward: cart items that need attention keep their place with a one-tap fix,
// pages that can't load offer "Try again", and form messages are readable cards rather than red text.
import { test, expect } from '@playwright/test';
import pg from 'pg';

test.describe.configure({ mode: 'serial' });

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;

test('a business cart below the minimum keeps the item, explains it and offers the fix', async ({ page }) => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const { rows: [item] } = await db.query(`
    SELECT p.slug FROM seller_listings l
      JOIN product_variants v ON v.id = l."variantId" JOIN catalog_products p ON p.id = v."catalogProductId"
     WHERE l.moq > 1 AND l.status = 'APPROVED' AND p.status = 'APPROVED' ORDER BY l.moq LIMIT 1`);
  await db.end();
  expect(item, 'a listing with a business minimum').toBeTruthy();

  await page.goto(`/products/${item.slug}`);
  await page.getByRole('button', { name: 'Add to Cart' }).first().click();
  await expect(page.getByText('Added to cart')).toBeVisible();
  await page.goto('/cart');
  await page.getByRole('radio', { name: 'Business prices' }).click();

  const attention = page.getByRole('region', { name: /Needs your attention/ });
  await expect(attention).toBeVisible();
  await expect(attention).toContainText('minimum order');
  await expect(page.getByText('Your total will appear here')).toBeVisible();
  await expect(page.locator('.bg-danger-bg')).toHaveCount(0); // no red error box
  await page.screenshot({ path: '.local/messages-cart-attention.png' });

  await attention.getByRole('button', { name: /^Change to \d+ units$/ }).click();
  await expect(attention).toBeHidden();
  await expect(page.getByRole('region', { name: 'Price details' })).toContainText('Total amount');
  await expect(page.getByRole('link', { name: /Proceed to checkout/ })).toBeVisible();
});

test('a page that can’t load says what happened, with a way forward', async ({ page }) => {
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Mira Shah');
  await page.getByLabel('Mobile number').fill(phone());
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(`mira-${unique()}@example.test`);
  await page.locator('input[autocomplete="new-password"]').first().fill('Bright sunny window 42');
  await page.getByLabel('Confirm password').fill('Bright sunny window 42');
  await page.getByRole('checkbox', { name: /I accept the Terms of Use/ }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/account/);

  await page.goto('/account/orders/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading', { name: 'We couldn’t find this' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'All orders' })).toBeVisible();
  await page.screenshot({ path: '.local/messages-not-found.png' });
});

test('form messages are readable cards', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(`nobody-${unique()}@example.test`);
  await page.locator('input[autocomplete="current-password"]').fill('Not the right password 1');
  await page.getByRole('button', { name: /Sign in/ }).first().click();
  const message = page.getByRole('alert').filter({ hasText: /password|email/i }).first();
  await expect(message).toBeVisible();
  // Text in the normal ink colour, not red.
  const color = await message.evaluate((el) => getComputedStyle(el.querySelector('div') ?? el).color);
  expect(color).not.toBe('rgb(180, 35, 24)');
  await page.screenshot({ path: '.local/messages-login.png' });
});
