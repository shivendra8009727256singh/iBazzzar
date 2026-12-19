// A store owner invites someone with a role; once they accept, they see only the pages their role allows. The owner
// then widens the role with a tick, gives them another role, and creates a custom role.
import { test, expect } from '@playwright/test';
import pg from 'pg';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';
const postal = { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' };

test('a store team member sees only what their role allows, and the owner controls the roles', async ({ browser, baseURL }) => {
  test.setTimeout(150_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const headers = { Origin: baseURL };
  try {
    // An approved store and its owner.
    const ownerCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const ownerEmail = `store-owner-${unique()}@example.test`;
    const reg = await ownerCtx.request.post('/api/auth/register', { data: {
      accountType: 'seller', name: 'Neha Kapoor', email: ownerEmail, phone: phone(), password: PASSWORD, acceptTerms: true,
      seller: { storeName: `Kapoor Kitchenware ${unique()}`, description: 'Steel and copper kitchenware from Moradabad workshops.', legalName: 'Kapoor Kitchenware', businessType: 'PROPRIETORSHIP', gstRegistered: false, primaryCategory: 'Home & Living', contactPhone: phone(), pickupAddress: postal, acceptSellerTerms: true },
    } });
    expect(reg.status()).toBe(201);
    await db.query(`UPDATE seller_stores SET status = 'APPROVED' WHERE id = $1`, [(await reg.json()).user.stores[0].id]);

    const mateCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const mateEmail = `packer-${unique()}@example.test`;
    expect((await mateCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Arjun Mehta', email: mateEmail, phone: phone(), password: PASSWORD, acceptTerms: true } })).status()).toBe(201);
    await db.query(`UPDATE users SET "emailVerifiedAt" = now() WHERE email = $1`, [mateEmail]);

    // The owner invites them as "Orders & packing" from Team & roles.
    const owner = await ownerCtx.newPage();
    await owner.goto('/seller/team');
    await expect(owner.getByRole('heading', { name: 'Team & roles' })).toBeVisible();
    await owner.getByLabel('Their email').fill(mateEmail);
    await owner.getByLabel('Role', { exact: true }).selectOption({ label: 'Orders & packing' });
    await owner.getByRole('button', { name: 'Send invitation' }).click();
    await expect(owner.getByText(`Invitation sent to ${mateEmail}`)).toBeVisible();

    // They accept from their account.
    const mate = await mateCtx.newPage();
    await mate.goto('/account');
    const card = mate.locator('#invitations');
    await expect(card.getByText(/invited you as/)).toContainText('orders & packing');
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(card).toHaveCount(0);

    // Their menu has only their pages, and a page outside their role says so instead of failing.
    await mate.goto('/seller');
    const menu = mate.getByRole('complementary', { name: 'Seller hub menu' });
    await expect(menu.getByRole('link', { name: 'Orders', exact: true })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Returns', exact: true })).toBeVisible();
    for (const hidden of ['Payments', 'Deals', 'Reviews', 'Team & roles', 'Quotation requests']) await expect(menu.getByRole('link', { name: hidden })).toHaveCount(0);
    await expect(mate.getByText(/you work here as Orders & packing/)).toBeVisible();
    await expect(mate.getByText('Sales, last 30 days')).toHaveCount(0);
    await mate.goto('/seller/payments');
    await expect(mate.getByText('This page isn’t part of your role')).toBeVisible();
    await mate.goto('/seller/products');
    await expect(mate.getByRole('link', { name: 'Add product' })).toHaveCount(0);

    // The owner lets the role see reviews: one tick, saved; the member's menu gains Reviews.
    await owner.goto('/seller/team');
    await owner.getByRole('tab', { name: /Roles & permissions/ }).click();
    const ordersRole = owner.locator('article', { has: owner.getByRole('heading', { name: /^Orders & packing/ }) });
    await ordersRole.getByLabel('See product reviews').check();
    await ordersRole.getByRole('button', { name: 'Save changes' }).click();
    await expect(owner.getByText(/Orders & packing saved/)).toBeVisible();
    await mate.goto('/seller');
    await expect(mate.getByRole('complementary', { name: 'Seller hub menu' }).getByRole('link', { name: 'Reviews' })).toBeVisible();

    // A custom role, then the member moved to it from the team list.
    await owner.getByRole('button', { name: 'New role' }).click();
    const dialog = owner.getByRole('dialog');
    await dialog.getByLabel(/^Role name/).fill('Quotes desk');
    await dialog.getByLabel('Send quotations, reply to buyers and confirm purchase orders').check();
    // What that needs is ticked and locked on.
    await expect(dialog.getByLabel('See quotation requests and purchase orders')).toBeChecked();
    await expect(dialog.getByLabel('See quotation requests and purchase orders')).toBeDisabled();
    await dialog.getByRole('button', { name: 'Create role' }).click();
    await expect(owner.getByText('Quotes desk role created')).toBeVisible();
    await owner.getByRole('tab', { name: /^Team/ }).click();
    await owner.getByLabel('Role for Arjun Mehta').selectOption({ label: 'Quotes desk' });
    await expect(owner.getByText('Arjun Mehta’s role changed')).toBeVisible();

    await mate.goto('/seller');
    const after = mate.getByRole('complementary', { name: 'Seller hub menu' });
    await expect(after.getByRole('link', { name: 'Quotation requests' })).toBeVisible();
    await expect(after.getByRole('link', { name: 'Orders', exact: true })).toHaveCount(0);

    // The owner sees when they were last here and opens their details.
    await owner.reload();
    const row = owner.getByRole('listitem').filter({ hasText: 'Arjun Mehta' });
    await expect(row.getByText(/^Active now$/)).toBeVisible();
    await row.getByRole('button', { name: 'Details' }).click();
    const details = owner.getByRole('dialog');
    await expect(details.getByText('As Quotes desk they can:')).toBeVisible();
    await expect(details.getByText('Send quotations, reply to buyers and confirm purchase orders')).toBeVisible();
    await expect(details.getByText(`invited by Neha Kapoor`)).toBeVisible();
    await owner.keyboard.press('Escape');

    // Paused: the member is told and can't open the store; resumed: back with the same role.
    await row.getByRole('button', { name: 'Pause' }).click();
    await owner.getByRole('dialog').getByRole('button', { name: 'Pause' }).click();
    await expect(owner.getByText('Arjun Mehta is paused')).toBeVisible();
    await expect(row.getByText('Paused', { exact: true })).toBeVisible();
    await mate.goto('/seller');
    await expect(mate.getByText('Your team access is paused')).toBeVisible();
    await expect(mate.getByRole('complementary', { name: 'Seller hub menu' }).getByRole('link', { name: 'Quotation requests' })).toHaveCount(0);
    await mate.goto('/account');
    await expect(mate.getByText(/paused your access on/)).toBeVisible();
    await row.getByRole('button', { name: 'Resume' }).click();
    await owner.getByRole('dialog').getByRole('button', { name: 'Resume' }).click();
    await expect(owner.getByText('Arjun Mehta can work in the store again')).toBeVisible();
    await mate.goto('/seller');
    await expect(mate.getByRole('complementary', { name: 'Seller hub menu' }).getByRole('link', { name: 'Quotation requests' })).toBeVisible();

    // The activity log: from the member's details to what they did, then everyone's, filtered and downloaded.
    await row.getByRole('button', { name: 'Details' }).click();
    await owner.getByRole('dialog').getByRole('button', { name: 'See what they did' }).click();
    await expect(owner.getByRole('tab', { name: 'Activity log' })).toHaveAttribute('aria-selected', 'true');
    const list = owner.getByRole('region', { name: 'Activity', exact: true });
    await expect(list.getByText('Joined the team')).toBeVisible();
    await expect(list.getByText(/Paused Arjun Mehta/)).toHaveCount(0);
    await owner.getByRole('button', { name: 'Clear filters' }).click();
    await expect(list.getByText(/Paused Arjun Mehta/)).toBeVisible();
    await expect(list.getByText('Quotes desk', { exact: true }).first()).toBeVisible();
    if (process.env.SHOTS) {
      await owner.screenshot({ path: `${process.env.SHOTS}/activity-desktop.png` });
      await owner.setViewportSize({ width: 390, height: 900 });
      expect(await owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await list.scrollIntoViewIfNeeded();
      await owner.screenshot({ path: `${process.env.SHOTS}/activity-phone.png`, fullPage: true });
      await owner.setViewportSize({ width: 1280, height: 720 });
    }
    const saved = owner.waitForEvent('download');
    await owner.getByRole('button', { name: 'Download (CSV)' }).click();
    expect((await saved).suggestedFilename()).toMatch(/^team-activity-.*\.csv$/);
    await owner.getByRole('combobox', { name: 'Activity' }).selectOption({ label: 'Stock' });
    await expect(owner.getByText('Nothing matches these filters')).toBeVisible();

    await ownerCtx.close();
    await mateCtx.close();
  } finally {
    await db.end();
  }
});
