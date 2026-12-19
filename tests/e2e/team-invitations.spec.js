// An owner invites a colleague; the colleague sees the invitation in their account, accepts, works in the business
// area, and can leave again. Nobody joins without accepting.
import { test, expect } from '@playwright/test';
import pg from 'pg';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';
const postal = { line1: '12 Commerce Street', city: 'Pune', state: 'Maharashtra', pincode: '411001' };

test('a colleague joins a business team only by accepting the invitation, and can leave', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const headers = { Origin: baseURL };
  try {
    const ownerCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const ownerEmail = `owner-${unique()}@example.test`;
    const reg = await ownerCtx.request.post('/api/auth/register', { data: {
      accountType: 'business', name: 'Kavya Iyer', email: ownerEmail, phone: phone(), password: PASSWORD, acceptTerms: true,
      business: { legalName: `Iyer Interiors ${unique()} Private Limited`, businessType: 'PRIVATE_LIMITED', gstRegistered: false, contactPhone: phone(), address: postal },
    } });
    expect(reg.status()).toBe(201);
    await db.query(`UPDATE organizations SET status = 'APPROVED' WHERE id = (SELECT "organizationId" FROM organization_members m JOIN users u ON u.id = m."userId" WHERE u.email = $1)`, [ownerEmail]);

    const mateCtx = await browser.newContext({ extraHTTPHeaders: headers });
    const mateEmail = `mate-${unique()}@example.test`;
    expect((await mateCtx.request.post('/api/auth/register', { data: { accountType: 'customer', name: 'Rohan Das', email: mateEmail, phone: phone(), password: PASSWORD, acceptTerms: true } })).status()).toBe(201);

    // The owner sends the invitation from Team & settings and sees it waiting.
    const owner = await ownerCtx.newPage();
    await owner.goto('/business/team');
    await owner.getByLabel('Their email').fill(mateEmail);
    await owner.getByLabel('Role').selectOption('APPROVER');
    await owner.getByRole('button', { name: 'Send invitation' }).click();
    await expect(owner.getByText(`Invitation sent to ${mateEmail}`)).toBeVisible();
    await expect(owner.getByText('Waiting for a reply')).toBeVisible();
    await expect(owner.locator('table').getByText(mateEmail)).toHaveCount(0);

    // The colleague sees it, must confirm their email first, then accepts.
    const mate = await mateCtx.newPage();
    await mate.goto('/account');
    const card = mate.locator('#invitations');
    await expect(card.getByText('Team invitations')).toBeVisible();
    await expect(card.getByText(/Kavya Iyer invited you as/)).toBeVisible();
    await expect(card.getByRole('button', { name: 'Accept' })).toBeDisabled();
    await db.query(`UPDATE users SET "emailVerifiedAt" = now() WHERE email = $1`, [mateEmail]);
    await mate.reload();
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(mate.getByText(/You joined Iyer Interiors/)).toBeVisible();
    await expect(card).toHaveCount(0);

    // Now on the team: the business area opens and the owner sees them as an approver.
    await mate.goto('/business/team');
    await expect(mate.getByRole('heading', { name: 'Team & settings' })).toBeVisible();
    await owner.reload();
    await expect(owner.locator('table').getByText(mateEmail)).toBeVisible();

    // The owner sets a spending limit; the colleague sees it on their overview.
    const row = owner.locator('tr', { hasText: mateEmail });
    await expect(row.getByText('No spending limit')).toBeVisible();
    await row.getByRole('button', { name: 'Change the spending limit of Rohan Das' }).click();
    const dialog = owner.getByRole('dialog');
    await dialog.getByLabel('Limit per order (₹)').fill('5000');
    await dialog.getByLabel('Limit per month (₹)').fill('50000');
    if (process.env.SHOTS) await owner.screenshot({ path: `${process.env.SHOTS}/limit-dialog.png` });
    await dialog.getByRole('button', { name: 'Save limit' }).click();
    await expect(owner.getByText('Rohan Das’s spending limit saved')).toBeVisible();
    await expect(row.getByText(/₹5,000.* per order · ₹0.* of ₹50,000.* used this month/)).toBeVisible();
    if (process.env.SHOTS) {
      await owner.screenshot({ path: `${process.env.SHOTS}/biz-team-desktop.png` });
      await owner.setViewportSize({ width: 390, height: 900 });
      expect(await owner.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await owner.screenshot({ path: `${process.env.SHOTS}/biz-team-phone.png`, fullPage: true });
      await owner.setViewportSize({ width: 1280, height: 720 });
    }
    await mate.goto('/business');
    await expect(mate.getByText('Your spending limit:')).toBeVisible();

    // As Finance they can look but not buy; as Admin they manage the team but not the approval limit or the log.
    await row.getByLabel('Role for Rohan Das').selectOption('FINANCE');
    await expect(owner.getByText('Rohan Das’s role changed')).toBeVisible();
    await mate.goto('/business');
    await expect(mate.getByText('you work here as Finance')).toBeVisible();
    await expect(mate.getByRole('link', { name: 'Request a quote' }).and(mate.locator('[data-workspace-pane] a'))).toHaveCount(0);
    await mate.goto('/business/rfqs/new');
    await expect(mate.getByText('This page isn’t part of your role')).toBeVisible();
    await row.getByLabel('Role for Rohan Das').selectOption('ADMIN');
    await expect(row.getByLabel('Role for Rohan Das')).toHaveValue('ADMIN');
    await mate.goto('/business/team');
    await expect(mate.getByRole('heading', { name: 'Invite a colleague' })).toBeVisible();
    await expect(mate.getByRole('tab', { name: 'Activity log' })).toHaveCount(0);
    await expect(mate.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await expect(mate.getByLabel('Role', { exact: true }).locator('option', { hasText: 'Admin' })).toHaveCount(0);

    // The colleague leaves.
    await mate.getByRole('button', { name: 'Leave' }).click();
    await mate.getByRole('dialog').getByRole('button', { name: 'Leave' }).click();
    await expect(mate).toHaveURL(/\/account/);
    const { rows } = await db.query(`SELECT 1 FROM organization_members m JOIN users u ON u.id = m."userId" WHERE u.email = $1`, [mateEmail]);
    expect(rows).toHaveLength(0);
    await ownerCtx.close();
    await mateCtx.close();
  } finally {
    await db.end();
  }
});
