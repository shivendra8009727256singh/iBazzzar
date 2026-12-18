// Joining a team from the emailed link, in the browser: someone new creates their account on the join page and lands in
// the Seller hub with their role; someone with an account signs in (with the emailed code) and comes back to join; a
// different signed-in account is asked to sign out; "Send again" replaces the link.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { enterEmailCode } from './two-step-helpers.js';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';
const postal = { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' };

test('people join a store team from the emailed link', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const headers = { Origin: baseURL };
  /** The join link in the latest invitation email to this address. */
  const linkFor = async (address) => {
    for (let i = 0; i < 30; i++) {
      const { rows } = await db.query(`SELECT text FROM email_outbox WHERE "to" = $1 AND kind = 'team.invitation' ORDER BY "createdAt" DESC LIMIT 1`, [address]);
      const path = rows[0]?.text.match(/\/join\/[a-f0-9]{64}/)?.[0];
      if (path) return path;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`no join link for ${address}`);
  };
  try {
    const ownerCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const reg = await ownerCtx.request.post('/api/auth/register', { data: {
      accountType: 'seller', name: 'Farah Khan', email: `link-owner-${unique()}@example.test`, phone: phone(), password: PASSWORD, acceptTerms: true,
      seller: { storeName: `Khan Textiles ${unique()}`, description: 'Handloom cotton and silk from Varanasi weavers.', legalName: 'Khan Textiles', businessType: 'PROPRIETORSHIP', gstRegistered: false, primaryCategory: 'Home & Living', contactPhone: phone(), pickupAddress: postal, acceptSellerTerms: true },
    } });
    expect(reg.status()).toBe(201);
    const store = (await reg.json()).user.stores[0];
    await db.query(`UPDATE seller_stores SET status = 'APPROVED' WHERE id = $1`, [store.id]);
    const owner = await ownerCtx.newPage();
    await owner.goto('/seller/team');
    const invite = async (address, role) => {
      await owner.getByLabel('Their email').fill(address);
      await owner.getByLabel('Role', { exact: true }).selectOption({ label: role });
      await owner.getByRole('button', { name: 'Send invitation' }).click();
      await expect(owner.getByText(`Invitation sent to ${address}`)).toBeVisible();
    };

    // 1. Someone new: the link opens the join page, they create their account there and land in the Seller hub.
    const newEmail = `new-packer-${unique()}@example.test`;
    await invite(newEmail, 'Orders & packing');
    const newcomer = await (await browser.newContext()).newPage();
    await newcomer.goto(await linkFor(newEmail));
    await expect(newcomer.getByRole('heading', { name: new RegExp(`^Join ${store.name}`) })).toBeVisible();
    await expect(newcomer.getByText('Pack and ship orders, update tracking')).toBeVisible();
    await expect(newcomer.getByRole('textbox', { name: 'Email', exact: true })).toHaveValue(newEmail);
    await newcomer.getByLabel(/^Full name/).fill('Imran Ali');
    await newcomer.getByLabel(/^Mobile number/).fill(phone());
    await newcomer.getByLabel(/^Password/).fill(PASSWORD);
    await newcomer.getByLabel(/^Confirm password/).fill(PASSWORD);
    await newcomer.getByRole('checkbox', { name: /I accept the Terms of Use/ }).check();
    await newcomer.getByRole('button', { name: `Create account and join ${store.name}` }).click();
    await expect(newcomer).toHaveURL(/\/seller$/, { timeout: 15_000 });
    await expect(newcomer.getByText(/you work here as Orders & packing/)).toBeVisible();
    await expect(newcomer.getByRole('complementary', { name: 'Seller hub menu' }).getByRole('link', { name: 'Payments' })).toHaveCount(0);

    // 2. Someone with an account, not signed in: sign in (password + emailed code), come back, join.
    const existingCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const existingEmail = `has-account-${unique()}@example.test`;
    expect((await existingCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Meena Rao', email: existingEmail, phone: phone(), password: PASSWORD, acceptTerms: true } })).status()).toBe(201);
    await existingCtx.clearCookies();
    await invite(existingEmail, 'Catalogue');
    const existing = await existingCtx.newPage();
    await existing.goto(await linkFor(existingEmail));
    await existing.getByRole('link', { name: 'Sign in to join' }).click();
    await existing.getByRole('textbox', { name: 'Email', exact: true }).fill(existingEmail);
    await existing.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await existing.getByRole('button', { name: 'Sign in', exact: true }).click();
    await enterEmailCode(existing, existingEmail);
    await expect(existing).toHaveURL(/\/join\//);
    await existing.getByRole('button', { name: `Join ${store.name}` }).click();
    await expect(existing).toHaveURL(/\/seller$/, { timeout: 15_000 });
    await expect(existing.getByText(/you work here as Catalogue/)).toBeVisible();

    // 3. A forwarded link opened by a different signed-in account: asked to sign out; nothing joins.
    const thirdEmail = `third-${unique()}@example.test`;
    await invite(thirdEmail, 'Support');
    const link = await linkFor(thirdEmail);
    await existing.goto(link);
    await expect(existing.getByText('You’re signed in to a different account')).toBeVisible();
    await expect(existing.getByRole('button', { name: `Join ${store.name}` })).toHaveCount(0);
    await existing.getByRole('button', { name: 'Sign out' }).click();
    await expect(existing.getByRole('button', { name: /Create account and join/ })).toBeVisible();

    // 4. "Send again" replaces the link: the old one no longer works, the new one does.
    await db.query(`UPDATE team_invitations SET "sentAt" = now() - interval '2 minutes' WHERE email = $1`, [thirdEmail]);
    await owner.reload();
    const row = owner.locator('li', { hasText: thirdEmail });
    await row.getByRole('button', { name: 'Send again' }).click();
    await expect(owner.getByText(`A new link was sent to ${thirdEmail}`)).toBeVisible();
    const newLink = await linkFor(thirdEmail);
    expect(newLink).not.toBe(link);
    const stale = await (await browser.newContext()).newPage();
    await stale.goto(link);
    await expect(stale.getByRole('heading', { name: 'This link doesn’t work' })).toBeVisible();
    await stale.goto(newLink);
    await expect(stale.getByRole('heading', { name: new RegExp(`^Join ${store.name}`) })).toBeVisible();

    // The owner's team list shows the two who joined, with their roles.
    await owner.reload();
    await expect(owner.getByLabel('Role for Imran Ali')).toHaveValue(/.+/);
    await expect(owner.getByLabel('Role for Meena Rao')).toBeVisible();
  } finally {
    await db.end();
  }
});
