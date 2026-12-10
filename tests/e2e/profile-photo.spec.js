// Profile photo: optional at sign-up for every account type, cropped in the browser (drag up/down/sideways, zoom),
// changeable or removable later from Profile & security, and the Admin has their own profile page in the console.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import sharp from 'sharp';
import { resetTwoStep, signInAdminViaApi } from './two-step-helpers.js';

test.describe.configure({ mode: 'serial' });

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
// A tall photo with a dark band at the top, so dragging visibly changes what ends up in the circle.
const photo = async (color = '#2f8f5b') => ({
  name: 'me.png', mimeType: 'image/png',
  buffer: await sharp({ create: { width: 600, height: 1000, channels: 3, background: color } })
    .composite([{ input: { create: { width: 600, height: 300, channels: 3, background: '#111111' } }, top: 0, left: 0 }]).png().toBuffer(),
});

async function cropAndUse(page, { dragBy = 0 } = {}) {
  const dialog = page.getByRole('dialog', { name: 'Adjust your photo' });
  await expect(dialog).toBeVisible();
  const area = dialog.getByRole('application');
  await expect(area.locator('img')).toBeVisible();
  const box = await area.boundingBox();
  if (dragBy) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + dragBy, { steps: 6 });
    await page.mouse.up();
  }
  await dialog.getByLabel('Zoom in').click();
  await page.screenshot({ path: `.local/profile-photo-crop${dragBy ? '-dragged' : ''}.png` });
  await dialog.getByRole('button', { name: 'Use this photo' }).click();
}

test('a seller adds a photo while signing up, crops it, and sees it in the menu', async ({ page }) => {
  const email = `photo-${unique()}@example.test`;
  await page.goto('/register?as=seller');
  await page.getByLabel('Full name').fill('Meera Photo');
  await page.getByTestId('profile-photo-input').setInputFiles(await photo());
  await cropAndUse(page, { dragBy: 120 });
  await expect(page.getByRole('button', { name: 'Change profile photo' }).locator('img')).toBeVisible();

  await page.getByLabel('Mobile number').fill(phone());
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
  await page.getByLabel(/^Password/).fill('Correct horse battery 9');
  await page.getByLabel('Confirm password').fill('Correct horse battery 9');
  await page.getByLabel('Store name').fill(`Photo Store ${unique()}`);
  await page.getByLabel('Main category').selectOption({ index: 1 });
  await page.getByLabel('About your store').fill('Handmade goods photographed with care.');
  await page.getByLabel('Legal business name').fill('Meera Photo Crafts');
  await page.getByLabel('Store phone').fill(phone());
  await page.getByLabel('Business type').selectOption({ index: 1 });
  await page.getByLabel('Building and street').fill('12 Commerce Street');
  await page.getByLabel('City').fill('Pune');
  await page.getByLabel('State or union territory').selectOption('Maharashtra');
  await page.getByLabel('PIN code').fill('411001');
  await page.getByLabel(/Seller Agreement/).check();
  await page.getByLabel(/Terms of Use/).check();
  await page.getByRole('button', { name: 'Create account and apply to sell' }).click();
  await expect(page).toHaveURL(/\/seller/, { timeout: 20_000 });

  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const { rows: [user] } = await db.query('SELECT "avatarUrl" FROM users WHERE email = $1', [email]);
  await db.end();
  expect(user.avatarUrl).toMatch(/^\/api\/media\/[0-9a-f-]{36}\.webp$/);
  await expect(page.getByRole('button', { name: 'Account menu' }).locator(`img[src="${user.avatarUrl}"]`)).toBeVisible();
});

test('a shopper without a photo can add, change and remove one from Profile & security', async ({ page }) => {
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Ravi Nophoto');
  await page.getByLabel('Mobile number').fill(phone());
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(`nophoto-${unique()}@example.test`);
  await page.getByLabel(/^Password/).fill('Correct horse battery 9');
  await page.getByLabel('Confirm password').fill('Correct horse battery 9');
  await page.getByLabel(/Terms of Use/).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/account/, { timeout: 20_000 });
  // No photo: initials.
  await expect(page.getByRole('button', { name: 'Account menu' })).toContainText('RN');

  await page.goto('/account/profile');
  const card = page.getByRole('region', { name: 'Profile photo' });
  await card.getByTestId('profile-photo-input').setInputFiles(await photo());
  await cropAndUse(page);
  await expect(page.getByText('Profile photo updated')).toBeVisible();
  const first = await card.locator('img').getAttribute('src');
  expect(first).toMatch(/\/api\/media\//);
  await page.screenshot({ path: '.local/profile-photo-profile.png' });

  await card.getByTestId('profile-photo-input').setInputFiles(await photo('#b5532f'));
  await cropAndUse(page);
  await expect(card.locator('img')).not.toHaveAttribute('src', first);

  await card.getByRole('button', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove photo' }).click();
  await expect(page.getByText('Profile photo removed')).toBeVisible();
  await expect(card.locator('img')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Account menu' })).toContainText('RN');
});

test('the Admin updates their own photo and name from My profile', async ({ browser, baseURL }) => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  await resetTwoStep(db, process.env.ADMIN_EMAIL);
  const { rows: [before] } = await db.query('SELECT name FROM users WHERE email = $1', [process.env.ADMIN_EMAIL]);
  const ctx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL }, viewport: { width: 1440, height: 1000 } });
  await signInAdminViaApi(ctx.request);
  const page = await ctx.newPage();
  try {
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('link', { name: 'My profile' }).click();
    await expect(page).toHaveURL(/\/admin\/profile$/);
    await expect(page.getByRole('heading', { name: 'My profile' })).toBeVisible();

    const card = page.getByRole('region', { name: 'Profile photo' });
    await card.getByTestId('profile-photo-input').setInputFiles(await photo());
    await cropAndUse(page);
    await expect(page.getByText('Profile photo updated')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Account menu' }).locator('img')).toBeVisible();

    await page.getByLabel('Full name').fill('Founder Updated');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Profile updated')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Account menu' })).toContainText('Founder Updated');
    await page.screenshot({ path: '.local/profile-photo-admin.png' });
  } finally {
    // Leave the Admin as other specs expect it.
    await db.query('UPDATE users SET name = $1 WHERE email = $2', [before.name, process.env.ADMIN_EMAIL]);
    await db.end();
    await ctx.close();
  }
});
