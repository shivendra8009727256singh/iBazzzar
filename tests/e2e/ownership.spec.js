// The owner makes someone a co-owner, then hands the store over: password, emailed code, and the other person accepts.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { sentEmails } from './two-step-helpers.js';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';
const postal = { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' };

test('a store gets a co-owner, then a new owner', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const headers = { Origin: baseURL };
  try {
    const ownerCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const ownerEmail = `handover-${unique()}@example.test`;
    const reg = await ownerCtx.request.post('/api/auth/register', { data: {
      accountType: 'seller', name: 'Neha Kapoor', email: ownerEmail, phone: phone(), password: PASSWORD, acceptTerms: true,
      seller: { storeName: `Kapoor Crafts ${unique()}`, description: 'Steel and copper kitchenware from Moradabad workshops.', legalName: 'Kapoor Crafts', businessType: 'PROPRIETORSHIP', gstRegistered: false, primaryCategory: 'Home & Living', contactPhone: phone(), pickupAddress: postal, acceptSellerTerms: true },
    } });
    expect(reg.status()).toBe(201);
    const store = (await reg.json()).user.stores[0];
    await db.query(`UPDATE seller_stores SET status = 'APPROVED' WHERE id = $1`, [store.id]);
    const mateCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const mateReg = await mateCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Arjun Mehta', email: `mate-${unique()}@example.test`, phone: phone(), password: PASSWORD, acceptTerms: true } });
    const mateId = (await mateReg.json()).user.id;
    await db.query(`UPDATE users SET "emailVerifiedAt" = now() WHERE id = $1`, [mateId]);
    await db.query(`INSERT INTO seller_members ("storeId", "userId", role, "storeRoleId") VALUES ($1, $2, 'STAFF', (SELECT id FROM store_roles WHERE "storeId" = $1 AND key = 'ORDERS'))`, [store.id, mateId]);

    // Co-owner, from the member's details.
    const owner = await ownerCtx.newPage();
    await owner.goto('/seller/team');
    const row = owner.getByRole('listitem').filter({ hasText: 'Arjun Mehta' });
    await row.getByRole('button', { name: 'Details' }).click();
    const details = owner.getByRole('dialog');
    await details.getByRole('button', { name: 'Make co-owner' }).click();
    await details.getByLabel('Your password').fill(PASSWORD);
    await details.getByRole('button', { name: 'Make co-owner' }).click();
    await expect(details.getByRole('button', { name: 'End co-owner' })).toBeVisible();
    await owner.keyboard.press('Escape');
    await expect(row.getByText('Co-owner', { exact: true })).toBeVisible();
    const mate = await mateCtx.newPage();
    await mate.goto('/seller/team');
    await expect(mate.getByRole('heading', { name: 'Invite someone' })).toBeVisible();
    await expect(mate.getByRole('heading', { name: 'Hand over ownership' })).toHaveCount(0);
    await mate.goto('/seller/settings');
    await expect(mate.getByRole('heading', { name: 'Store profile' })).toBeVisible();
    await expect(mate.getByRole('heading', { name: 'Payout bank account' })).toHaveCount(0);

    // Hand over: password, code from the email, then waiting.
    const panel = owner.getByRole('region', { name: 'Hand over ownership' });
    await panel.getByRole('button', { name: 'Choose a new owner' }).click();
    const dialog = owner.getByRole('dialog');
    await dialog.getByLabel('New owner').selectOption(mateId);
    await dialog.getByLabel('Your password').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Email me a code' }).click();
    await expect(dialog.getByLabel('Code from your email')).toBeVisible();
    const mail = sentEmails().filter((m) => JSON.stringify(m).includes(ownerEmail) && /is your code to hand over/.test(m.subject)).at(-1);
    await dialog.getByLabel('Code from your email').fill(mail.subject.slice(0, 6));
    if (process.env.SHOTS) await owner.screenshot({ path: `${process.env.SHOTS}/handover-code.png` });
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(panel.getByText('Waiting for Arjun Mehta to accept')).toBeVisible();

    // The other person accepts in My account and becomes the owner.
    await mate.goto('/account');
    const offer = mate.getByRole('region', { name: 'Ownership offers' });
    await expect(offer.getByText(/wants to make you the owner of/)).toBeVisible();
    if (process.env.SHOTS) {
      await mate.setViewportSize({ width: 390, height: 900 });
      expect(await mate.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await offer.screenshot({ path: `${process.env.SHOTS}/offer-phone.png` });
      await mate.setViewportSize({ width: 1280, height: 720 });
    }
    await offer.getByRole('button', { name: 'Accept' }).click();
    await mate.getByRole('dialog').getByLabel('Your password').fill(PASSWORD);
    await mate.getByRole('dialog').getByRole('button', { name: 'Become the owner' }).click();
    await expect(mate).toHaveURL(/\/seller\/settings/);
    await expect(mate.getByRole('heading', { name: 'Payout bank account' })).toBeVisible();
    await expect(mate.getByText('Payouts are waiting')).toBeVisible();
    await owner.goto('/seller/team');
    await expect(owner.getByText('This page isn’t part of your role').first()).toBeVisible();
  } finally {
    await db.end();
  }
});
