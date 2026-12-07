// Sign-in helpers for browser tests. The Admin and staff sign in with their password and then a 6-digit code emailed to
// them; the e2e stack writes every email to MAIL_FILE (one JSON line each), so specs read the code from there.
import fs from 'node:fs';
import { expect } from '@playwright/test';
import { totp } from '../../apps/api/src/lib/totp.js';

export { totp };

/** Turns a customer's authenticator app off, so a spec starts from a known state whatever ran before it. */
export async function resetTwoStep(db, email) {
  await db.query(`DELETE FROM recovery_codes WHERE "userId" = (SELECT id FROM users WHERE email = $1)`, [email]);
  await db.query(`DELETE FROM mfa_challenges WHERE "userId" = (SELECT id FROM users WHERE email = $1)`, [email]);
  await db.query(`UPDATE users SET "totpSecretEnc" = NULL, "totpEnabledAt" = NULL, "totpLastStep" = NULL WHERE email = $1`, [email]);
}

/** Every email sent so far (newest last). */
export function sentEmails() {
  const file = process.env.MAIL_FILE;
  if (!file || !fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** The 6-digit code in the newest sign-in email to this address sent after `since` emails (waits briefly for it). */
export async function emailCode(email, since = 0) {
  for (let i = 0; i < 50; i++) {
    const mail = sentEmails().slice(since).filter((m) => m.to === email && /is your IBazzzar sign-in code$/.test(m.subject)).at(-1);
    if (mail) return mail.subject.slice(0, 6);
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`no sign-in code emailed to ${email}`);
}

/** Signs a request context in (it needs an Origin header): password, then the emailed code. */
export async function signInViaApi(request, path, email, password) {
  const since = sentEmails().length;
  const res = await request.post(path, { data: { email, password } });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body).toMatchObject({ mfaRequired: true, method: 'email' });
  const ok = await request.post('/api/auth/two-step/verify', { data: { challenge: body.challenge, code: await emailCode(email, since) } });
  expect(ok.status()).toBe(200);
}

/** The Admin, through the API. */
export const signInAdminViaApi = (request) => signInViaApi(request, '/api/auth/admin/login', process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD);

/** On the code screen after the password: enters the code from the email and signs in. */
export async function enterEmailCode(page, email = process.env.ADMIN_EMAIL) {
  await expect(page.getByLabel('Code from your email')).toBeVisible();
  await page.getByLabel('Code from your email').fill(await emailCode(email));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  // Signed in once the page leaves the sign-in screen.
  await expect(page).not.toHaveURL(/\/login/, { timeout: 15_000 });
}

/** The Admin, in the browser: the sign-in form, then the code from the email. */
export async function signInAdminInBrowser(page) {
  await page.goto('/admin/login');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(process.env.ADMIN_EMAIL);
  await page.locator('input[autocomplete="current-password"]').fill(process.env.ADMIN_PASSWORD);
  await page.getByRole('button', { name: /Sign in to the console/ }).click();
  await enterEmailCode(page);
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)/ })).toBeVisible();
}
