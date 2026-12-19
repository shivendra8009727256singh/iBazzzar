// The Admin invites someone to the staff; they create their account from the link, sign in with the emailed code and see
// only their part of the console; the Admin then ends their access.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { enterEmailCode, resetTwoStep, signInAdminViaApi } from './two-step-helpers.js';

const unique = () => Math.random().toString(36).slice(2, 8);
const PASSWORD = 'Correct horse battery 9';

test('someone joins the staff from the emailed link, signs in with a code, and can be removed', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    const adminCtx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
    await resetTwoStep(db, process.env.ADMIN_EMAIL);
    await signInAdminViaApi(adminCtx.request);
    const admin = await adminCtx.newPage();
    await admin.goto('/admin/staff');
    const address = `new-agent-${unique()}@example.test`;
    await admin.getByLabel('Their email').fill(address);
    await admin.getByRole('group', { name: 'Roles' }).getByLabel(/^Support agent/).check();
    await admin.getByRole('button', { name: 'Send invitation' }).click();
    await expect(admin.getByText(`Invitation sent to ${address}`)).toBeVisible();
    await expect(admin.getByRole('region', { name: 'Invitations waiting' }).getByText(address)).toBeVisible();

    const { rows } = await db.query(`SELECT text FROM email_outbox WHERE "to" = $1 AND kind = 'staff.invitation'`, [address]);
    const link = rows[0].text.match(/\/join\/staff\/[a-f0-9]{64}/)[0];
    const page = await (await browser.newContext()).newPage();
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Join the IBazzzar team' })).toBeVisible();
    if (process.env.SHOTS) {
      await page.setViewportSize({ width: 390, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${process.env.SHOTS}/staff-join-phone.png`, fullPage: true });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    await page.getByLabel(/^Full name/).fill('Meera Nair');
    await page.getByLabel(/^Mobile number/).fill(`9${String(Math.floor(100000000 + Math.random() * 899999999))}`);
    await page.getByLabel(/^Password/).fill(PASSWORD);
    await page.getByLabel(/^Confirm password/).fill(PASSWORD);
    await page.getByRole('checkbox', { name: /I accept the Terms of Use/ }).check();
    await page.getByRole('button', { name: 'Create account and join' }).click();
    await expect(page.getByRole('heading', { name: 'You’re on the team' })).toBeVisible();
    // The link alone opened nothing.
    expect((await page.request.get('/api/admin/meta')).status()).toBe(401);

    await page.getByRole('link', { name: 'Sign in to the staff console' }).click();
    await page.waitForLoadState('networkidle');
    await page.getByRole('textbox', { name: 'Email', exact: true }).first().fill(address);
    await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await page.locator('form').filter({ has: page.locator('input[autocomplete="current-password"]') }).getByRole('button', { name: /Sign in/ }).click();
    await enterEmailCode(page, address);
    await expect(page).toHaveURL(/\/admin/, { timeout: 20_000 });

    await admin.reload();
    const row = admin.getByRole('region', { name: 'Staff', exact: true }).getByRole('listitem').filter({ hasText: address });
    await expect(row.getByText('Active now')).toBeVisible();
    await expect(admin.getByRole('region', { name: 'Invitations waiting' }).getByText(address)).toHaveCount(0);
    if (process.env.SHOTS) {
      await admin.screenshot({ path: `${process.env.SHOTS}/staff-desktop.png`, fullPage: true });
      await admin.setViewportSize({ width: 390, height: 900 });
      expect(await admin.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await admin.setViewportSize({ width: 1280, height: 720 });
    }
    await row.getByRole('button', { name: 'Remove' }).click();
    await admin.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(admin.getByText('Meera Nair is no longer on the staff')).toBeVisible();
    expect((await page.request.get('/api/admin/meta')).status()).toBe(401);
  } finally {
    await db.end();
  }
});
