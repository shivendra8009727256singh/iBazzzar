// Two-step sign-in helpers for browser tests. Staff and the Admin must use it, so specs that work in the console set it
// up the way a person would (or through the API for request-only contexts).
import { expect } from '@playwright/test';
import { totp } from '../../apps/api/src/lib/totp.js';

export { totp };

/** Turns two-step sign-in off for an account, so a spec starts from a known state whatever ran before it. */
export async function resetTwoStep(db, email) {
  await db.query(`DELETE FROM recovery_codes WHERE "userId" = (SELECT id FROM users WHERE email = $1)`, [email]);
  await db.query(`DELETE FROM mfa_challenges WHERE "userId" = (SELECT id FROM users WHERE email = $1)`, [email]);
  await db.query(`UPDATE users SET "totpSecretEnc" = NULL, "totpEnabledAt" = NULL, "totpLastStep" = NULL WHERE email = $1`, [email]);
}

/** Completes the console's "Two-step sign-in required" screen: reads the key shown, enters a code, saves the recovery codes. */
export async function setUpTwoStepInBrowser(page) {
  await expect(page.getByRole('heading', { name: 'Two-step sign-in required' })).toBeVisible();
  await page.getByRole('button', { name: 'Set up two-step sign-in' }).click();
  await expect(page.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
  const secret = (await page.locator('code').first().textContent()).replace(/\s/g, '');
  await page.getByLabel('Code from your app').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  await expect(page.getByText('Save your recovery codes now')).toBeVisible();
  await page.getByLabel('I have saved these codes somewhere safe').check();
  await page.getByRole('button', { name: 'Done' }).click();
  return secret;
}

/** Sets up two-step sign-in through the API for a signed-in request context (one with an Origin header). */
export async function setUpTwoStepViaApi(request) {
  const setup = await request.post('/api/auth/two-step/setup', { data: {} });
  expect(setup.status()).toBe(200);
  const { secret } = await setup.json();
  const enabled = await request.post('/api/auth/two-step/enable', { data: { code: totp(secret) } });
  expect(enabled.status()).toBe(200);
  return secret;
}
