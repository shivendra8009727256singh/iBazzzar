// Real Razorpay TEST-mode payments, end to end: the browser pays in the real Razorpay Checkout (its demo bank page),
// and every result is cross-checked against the Razorpay API. Run with: E2E_RAZORPAY=1 node scripts/e2e.mjs razorpay
// Skipped in normal runs (payments are simulated there and nothing leaves the machine).
import { createHmac } from 'node:crypto';
import { test, expect } from '@playwright/test';
import pg from 'pg';
import { resetTwoStep, signInAdminViaApi } from './two-step-helpers.js';

test.skip(!process.env.RAZORPAY_KEY_ID, 'needs E2E_RAZORPAY=1 and Razorpay test keys in .env');
test.describe.configure({ mode: 'serial' });
test.setTimeout(180_000);

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;

/** Reads from the Razorpay API with the test keys: the source of truth for what really happened. */
async function razorpay(path) {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const res = await fetch(`https://api.razorpay.com/v1${path}`, { headers: { Authorization: `Basic ${auth}` } });
  expect(res.status, `Razorpay GET ${path}`).toBe(200);
  return res.json();
}

/** Registers a shopper and places an online-payment order for one lamp; Razorpay Checkout opens. */
async function orderAndOpenCheckout(page) {
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Asha Rao');
  await page.getByLabel('Mobile number').fill(phone());
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(`asha-${unique()}@example.test`);
  await page.locator('input[autocomplete="new-password"]').first().fill('Bright sunny window 42');
  await page.getByLabel('Confirm password').fill('Bright sunny window 42');
  await page.getByRole('checkbox', { name: /I accept the Terms of Use/ }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/account/);
  await page.goto('/products/arc-desk-lamp');
  await page.getByRole('button', { name: 'Buy Now' }).first().click();
  await page.getByLabel('House, building and street').fill('22 MG Road');
  await page.getByLabel('City').fill('Bengaluru');
  await page.getByLabel('PIN code').fill('560001');
  await page.getByLabel('State or union territory').selectOption('Karnataka');
  await page.getByRole('button', { name: 'Continue to delivery' }).click();
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await page.getByRole('button', { name: 'Review order' }).click();
  await page.getByRole('button', { name: /Place order and pay/ }).click();
  const checkout = page.frameLocator('iframe.razorpay-checkout-frame');
  await expect(checkout.getByText('Netbanking', { exact: true })).toBeVisible({ timeout: 30_000 });
  return checkout;
}

/** Pays by netbanking on Razorpay's demo bank page, choosing Success or Failure there. */
async function payByNetbanking(page, checkout, outcome, { retry = false } = {}) {
  // After a failure Razorpay shows a retry sheet on top; "Show All Options" leads back to the full list of methods.
  if (retry) await checkout.getByText('Show All Options').click();
  await checkout.getByText('Netbanking', { exact: true }).first().click();
  const bankPage = page.context().waitForEvent('page');
  await checkout.getByText('Canara Bank', { exact: true }).first().click();
  const bank = await bankPage;
  await bank.getByRole('button', { name: outcome, exact: true }).click();
  await bank.waitForEvent('close', { timeout: 30_000 }).catch(() => {});
}

let db;
test.beforeAll(async () => { db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect(); });
test.afterAll(async () => { await db?.end(); });

const orderRow = async (number) => (await db.query(
  `SELECT o.id, o.status, o."paymentStatus", o."paymentRef", o."totalPaise"::int AS total, pi."providerOrderId", pi.status AS intent
     FROM orders o LEFT JOIN payment_intents pi ON pi."orderId" = o.id WHERE o.number = $1 ORDER BY pi."createdAt" DESC LIMIT 1`, [number])).rows[0];
/** The order just placed (the specs run one at a time). */
const orderNumber = async () => (await db.query(`SELECT number FROM orders ORDER BY "createdAt" DESC LIMIT 1`)).rows[0].number;

test('a successful payment confirms the order, and Razorpay holds the same captured amount', async ({ page }) => {
  const checkout = await orderAndOpenCheckout(page);
  await payByNetbanking(page, checkout, 'Success');
  await expect(page).toHaveURL(/\/account\/orders\/.+placed=1/, { timeout: 30_000 });
  await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Confirmed').first()).toBeVisible();

  const id = page.url().match(/orders\/([^/?]+)/)[1];
  const { rows: [o] } = await db.query(`SELECT number FROM orders WHERE id = $1`, [id]);
  const row = await orderRow(o.number);
  expect(row).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PAID', intent: 'CAPTURED' });
  expect(row.paymentRef).toMatch(/^pay_/);
  const remote = await razorpay(`/payments/${row.paymentRef}`);
  expect(remote).toMatchObject({ status: 'captured', order_id: row.providerOrderId, amount: row.total, currency: 'INR', method: 'netbanking' });
});

test('a failed payment leaves the order waiting; retrying in the same window then succeeds', async ({ page }) => {
  const checkout = await orderAndOpenCheckout(page);
  const number = await orderNumber();
  await payByNetbanking(page, checkout, 'Failure');
  // Razorpay keeps its window open after a failure so the shopper can try again; the order is untouched meanwhile.
  await expect(checkout.getByText('Payment could not be completed')).toBeVisible({ timeout: 30_000 });
  expect(await orderRow(number)).toMatchObject({ status: 'AWAITING_PAYMENT', paymentStatus: 'UNPAID' });
  await payByNetbanking(page, checkout, 'Success', { retry: true });
  await expect(page).toHaveURL(/\/account\/orders\/.+placed=1/, { timeout: 30_000 });
  const row = await orderRow(number);
  expect(row).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PAID' });
  expect((await razorpay(`/payments/${row.paymentRef}`)).status).toBe('captured');
});

test('if the browser never reports back, the Razorpay webhook confirms the order (once)', async ({ page, request }) => {
  // The shopper's connection drops right after paying: the browser's confirmation never reaches IBazzzar.
  await page.route('**/payment/verify', (route) => route.abort());
  const checkout = await orderAndOpenCheckout(page);
  const number = await orderNumber();
  await payByNetbanking(page, checkout, 'Success');
  await expect.poll(async () => (await razorpay(`/orders/${(await orderRow(number)).providerOrderId}/payments`)).items.some((p) => p.status === 'captured'), { timeout: 30_000 }).toBe(true);
  expect(await orderRow(number)).toMatchObject({ status: 'AWAITING_PAYMENT' });

  // Razorpay then delivers payment.captured. The payload is the real payment as Razorpay reports it, signed the way
  // Razorpay signs webhooks (HMAC-SHA256 of the raw body with the webhook secret).
  const row = await orderRow(number);
  const payment = (await razorpay(`/orders/${row.providerOrderId}/payments`)).items.find((p) => p.status === 'captured');
  const body = JSON.stringify({ entity: 'event', event: 'payment.captured', contains: ['payment'], payload: { payment: { entity: payment } }, created_at: Math.floor(Date.now() / 1000) });
  const send = (signature) => request.post('/api/payments/webhook', {
    headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signature, 'X-Razorpay-Event-Id': `evt_${payment.id}` }, data: body,
  });
  expect((await send('0'.repeat(64))).status()).toBe(400); // forged
  const sign = createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(body).digest('hex');
  expect((await send(sign)).status()).toBe(200);
  expect(await (await send(sign)).json()).toMatchObject({ duplicate: true }); // Razorpay retries deliveries
  expect(await orderRow(number)).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PAID', paymentRef: payment.id });
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM payment_transactions WHERE "providerPaymentId" = $1`, [payment.id]);
  expect(rows[0].n).toBe(1);
});

test('cancelling a paid order refunds it through Razorpay', async ({ page, browser, baseURL }) => {
  const checkout = await orderAndOpenCheckout(page);
  await payByNetbanking(page, checkout, 'Success');
  await expect(page).toHaveURL(/\/account\/orders\/.+placed=1/, { timeout: 30_000 });
  const id = page.url().match(/orders\/([^/?]+)/)[1];
  const cancel = await page.request.post(`/api/orders/${id}/cancel`, { headers: { Origin: baseURL }, data: { reason: 'Changed my mind' } });
  expect(cancel.status(), await cancel.text()).toBeLessThan(300);
  const { rows: [refund] } = await db.query(`SELECT id, status, "amountPaise"::int AS amount FROM refunds WHERE "orderId" = $1`, [id]);
  expect(refund.status).toBe('PENDING_PROVIDER');

  await resetTwoStep(db, process.env.ADMIN_EMAIL);
  const adminCtx = await browser.newContext({ extraHTTPHeaders: { Origin: baseURL } });
  await signInAdminViaApi(adminCtx.request);
  const done = await adminCtx.request.post(`/api/admin/refunds/${refund.id}/process`, { data: { mode: 'PROVIDER' } });
  expect(done.status(), await done.text()).toBe(200);
  const { reference } = await done.json();
  expect(reference).toMatch(/^rfnd_/);
  await adminCtx.close();

  const { rows: [order] } = await db.query(`SELECT "paymentRef" FROM orders WHERE id = $1`, [id]);
  const remote = await razorpay(`/refunds/${reference}`);
  expect(remote).toMatchObject({ payment_id: order.paymentRef, amount: refund.amount, currency: 'INR' });
  expect(['processed', 'pending']).toContain(remote.status);
  expect((await db.query(`SELECT status FROM refunds WHERE id = $1`, [refund.id])).rows[0].status).toBe('PROCESSED');
});
