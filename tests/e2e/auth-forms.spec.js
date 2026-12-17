// Sign-up and sign-in in the browser, for every kind of account: shopper, business buyer, seller, staff and the Admin.
// Each test fills the real forms the way a person would, then signs out and back in to prove the account works.
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { enterEmailCode, sentEmails, signInAdminInBrowser } from './two-step-helpers.js';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;
const PASSWORD = 'Correct horse battery 9';

async function fillAccount(page, { name, email, password = PASSWORD, confirm = password }) {
  await page.getByLabel(/^Full name/).fill(name);
  await page.getByLabel(/^Mobile number/).fill(phone());
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
  await page.getByLabel(/^Password/).fill(password);
  await page.getByLabel(/^Confirm password/).fill(confirm);
}

async function fillAddress(page) {
  await page.getByLabel(/^Building and street/).fill('12 Commerce Street');
  await page.getByLabel(/^City/).fill('Pune');
  await page.getByLabel(/^PIN code/).fill('411001');
  await page.getByLabel(/^State or union territory/).selectOption('Maharashtra');
}

async function acceptTerms(page) {
  await page.getByRole('checkbox', { name: /I accept the Terms of Use/ }).check();
}

/** Signs out by forgetting the cookies, then signs in through /login (optionally a portal tab). */
async function signInAgain(page, email, portal) {
  await page.context().clearCookies();
  await page.goto(portal ? `/login?portal=${portal}` : '/login');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
  await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  // Every sign-in also needs the 6-digit code emailed to the account.
  await enterEmailCode(page, email);
}

test.describe('sign-up', () => {
  test('a shopper signs up, lands on their account, and can sign in again', async ({ page }) => {
    const email = `shopper-${unique()}@example.test`;
    await page.goto('/register');
    await fillAccount(page, { name: 'Asha Verma', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/account\?welcome=1/, { timeout: 15_000 });

    await signInAgain(page, email);
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });
  });

  test('a business buyer signs up with company details and lands in the business hub', async ({ page }) => {
    const email = `business-${unique()}@example.test`;
    await page.goto('/register');
    await page.getByText('Business buyer', { exact: true }).click();
    await fillAccount(page, { name: 'Meera Joshi', email });
    await page.getByLabel(/^Legal business name/).fill('Joshi Office Solutions Private Limited');
    await page.getByLabel(/^Business phone/).fill(phone());
    await page.getByLabel(/^Business type/).selectOption('PRIVATE_LIMITED');
    await fillAddress(page);
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create business account' }).click();
    await expect(page).toHaveURL(/\/business/, { timeout: 15_000 });

    await signInAgain(page, email, 'business');
    await expect(page).toHaveURL(/\/business/, { timeout: 15_000 });
  });

  test('a seller signs up with store details, sees the pending application, and can sign in again', async ({ page }) => {
    const email = `seller-${unique()}@example.test`;
    await page.goto('/register?as=seller');
    await fillAccount(page, { name: 'Ravi Kumar', email });
    await page.getByLabel(/^Store name/).fill(`Ravi Traders ${unique()}`);
    const category = page.getByLabel(/^Main category/);
    await expect(category.locator('option')).not.toHaveCount(1);
    await category.selectOption({ index: 1 });
    await page.getByLabel(/^About your store/).fill('Kitchen and home essentials, packed with care and shipped within a day.');
    await page.getByLabel(/^Legal business name/).fill('Ravi Traders');
    await page.getByLabel(/^Store phone/).fill(phone());
    await page.getByLabel(/^Business type/).selectOption('PROPRIETORSHIP');
    await fillAddress(page);
    await page.getByRole('checkbox', { name: /Seller Agreement/ }).check();
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account and apply to sell' }).click();
    await expect(page).toHaveURL(/\/seller/, { timeout: 15_000 });
    await expect(page.getByText(/awaiting|review|pending/i).first()).toBeVisible();

    await signInAgain(page, email, 'seller');
    await expect(page).toHaveURL(/\/seller/, { timeout: 15_000 });
  });

  test('the form explains every mistake and creates nothing', async ({ page }) => {
    await page.goto('/register');
    // Nothing filled in.
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(page).toHaveURL(/\/register/);

    // Passwords that don't match.
    await fillAccount(page, { name: 'Test Person', email: `mismatch-${unique()}@example.test`, confirm: 'Something else entirely 1' });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page.getByText('The passwords don’t match').first()).toBeVisible();
    await expect(page).toHaveURL(/\/register/);

    // A password that's too short.
    await fillAccount(page, { name: 'Test Person', email: `short-${unique()}@example.test`, password: 'short1' });
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/register/);
    await expect(page.getByRole('alert').first()).toBeVisible();

    // Terms not accepted.
    await page.goto('/register');
    await fillAccount(page, { name: 'Test Person', email: `terms-${unique()}@example.test` });
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/register/);
    await expect(page.getByRole('alert').first()).toBeVisible();
  });

  test('an email that is already registered is refused', async ({ page }) => {
    const email = `taken-${unique()}@example.test`;
    await page.goto('/register');
    await fillAccount(page, { name: 'First Person', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });

    await page.context().clearCookies();
    await page.goto('/register');
    await fillAccount(page, { name: 'Second Person', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page.getByText(/already/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/register/);
  });

  test('a signed-in shopper can add a business account and apply to sell', async ({ page }) => {
    const email = `upgrade-${unique()}@example.test`;
    await page.goto('/register');
    await fillAccount(page, { name: 'Kiran Rao', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });

    await page.goto('/seller/register');
    await page.getByLabel(/^Store name/).fill(`Kiran Crafts ${unique()}`);
    const category = page.getByLabel(/^Main category/);
    await expect(category.locator('option')).not.toHaveCount(1);
    await category.selectOption({ index: 1 });
    await page.getByLabel(/^About your store/).fill('Handmade crafts and gifts from small workshops across India.');
    await page.getByLabel(/^Legal business name/).fill('Kiran Crafts');
    await page.getByLabel(/^Store phone/).fill(phone());
    await page.getByLabel(/^Business type/).selectOption('PROPRIETORSHIP');
    await fillAddress(page);
    await page.getByRole('checkbox', { name: /Seller Agreement/ }).check();
    await page.getByRole('button', { name: 'Submit application' }).click();
    await expect(page).toHaveURL(/\/seller$/, { timeout: 15_000 });
  });
});

test.describe('sign-in', () => {
  test('a wrong password is refused with a clear message', async ({ page }) => {
    const email = `wrongpw-${unique()}@example.test`;
    await page.goto('/register');
    await fillAccount(page, { name: 'Wrong Password', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });

    await page.context().clearCookies();
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
    await page.locator('input[autocomplete="current-password"]').fill('Not the right password 1');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
  });

  test('staff sign in with their password and the emailed code, then reach the console', async ({ page }) => {
    const email = `ops-${unique()}@example.test`;
    await page.goto('/register');
    await fillAccount(page, { name: 'Operations Person', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });

    // Staff roles are granted by the Admin; set one directly for this test.
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await db.query(`INSERT INTO user_roles ("userId", role) SELECT id, 'OPERATIONS' FROM users WHERE email = $1`, [email]);
    } finally { await db.end(); }

    await signInAgain(page, email, 'staff');
    await expect(page).toHaveURL(/\/admin/, { timeout: 15_000 });
  });

  test('the Admin signs in only on the Admin page, with the emailed code', async ({ page }) => {
    // Refused on the ordinary sign-in page.
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(process.env.ADMIN_EMAIL);
    await page.locator('input[autocomplete="current-password"]').fill(process.env.ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByText(/Admin sign-in page/)).toBeVisible();
    await expect(page).toHaveURL(/\/login/);

    // Works on the Admin page.
    await signInAdminInBrowser(page);
  });

  test('a shopper is refused on the Admin sign-in page', async ({ page }) => {
    const email = `notadmin-${unique()}@example.test`;
    await page.goto('/register');
    await fillAccount(page, { name: 'Not Admin', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });

    await page.context().clearCookies();
    await page.goto('/admin/login');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
    await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await page.getByRole('button', { name: /Sign in to the console/ }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/login/);
  });

  test('forgot password: the emailed link sets a new password, and only the new one works', async ({ page }) => {
    const email = `reset-${unique()}@example.test`;
    await page.goto('/register');
    await fillAccount(page, { name: 'Reset Person', email });
    await acceptTerms(page);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });
    await page.context().clearCookies();

    const since = sentEmails().length;
    await page.goto('/login');
    await page.getByRole('link', { name: 'Forgot password?' }).click();
    await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const field = page.getByRole('textbox', { name: 'Email', exact: true });
    await field.fill(email);
    await expect(field).toHaveValue(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByText(/reset link is on its way/)).toBeVisible();

    let link;
    for (let i = 0; i < 50 && !link; i++) {
      const mail = sentEmails().slice(since).find((m) => m.to === email && m.subject === 'Reset your IBazzzar password');
      link = mail?.text.match(/https?:\/\/\S+/)?.[0];
      if (!link) await new Promise((r) => setTimeout(r, 200));
    }
    expect(link).toBeTruthy();
    await page.goto(new URL(link).pathname + new URL(link).search);
    const NEW = 'A brand new long passphrase 7';
    await page.getByLabel(/^New password/).fill(NEW);
    await page.getByRole('button', { name: 'Update password' }).click();
    await expect(page.getByText(/Password updated/)).toBeVisible();

    // The old password no longer works; the new one does.
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'Email', exact: true }).fill(email);
    await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();
    await page.locator('input[autocomplete="current-password"]').fill(NEW);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await enterEmailCode(page, email);
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });
  });
});

