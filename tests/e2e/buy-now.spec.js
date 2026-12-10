// "Buy now" on a product page checks out only that product; the cart keeps its items. Checking out from the cart
// still orders everything in it.
import { test, expect } from '@playwright/test';

const unique = () => Math.random().toString(36).slice(2, 8);
const phone = () => `9${String(Math.floor(100000000 + Math.random() * 899999999))}`;

test('Buy now orders only the product being bought; the cart stays as it was', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Ravi Buyer');
  await page.getByLabel('Mobile number').fill(phone());
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(`buynow-${unique()}@example.test`);
  await page.locator('input[autocomplete="new-password"]').first().fill('Bright sunny window 42');
  await page.getByLabel('Confirm password').fill('Bright sunny window 42');
  await page.getByRole('checkbox', { name: /I accept the Terms of Use/ }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/account/);

  // Two products already in the cart.
  for (const slug of ['everyday-canvas-tote', 'aura-wireless-headphones']) {
    await page.goto(`/products/${slug}`);
    await page.getByRole('button', { name: 'Add to Cart' }).first().click();
    await expect(page.getByText('Added to cart')).toBeVisible();
  }
  await page.goto('/cart');
  const cartItems = page.getByRole('region', { name: /Price details/ });
  await expect(cartItems).toContainText('Price (2 items)');

  // Buy now on a third product.
  await page.goto('/products/arc-desk-lamp');
  await page.getByRole('button', { name: 'Buy Now' }).first().click();
  await expect(page).toHaveURL(/\/checkout\?buy=/);
  await expect(page.getByText('Buying just this item')).toBeVisible();
  await expect(page.getByText('The 2 items in your cart stay there for later.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Items (1)' })).toBeVisible();
  await page.screenshot({ path: '.local/buy-now-checkout.png' });

  // Placing the order leaves the cart alone too (tests/buy-now.test.js checks the order and the saved cart).
  // The cart still has its two items (Buy now never added the lamp), and checking out from it takes both.
  await page.goto('/cart');
  await expect(cartItems).toContainText('Price (2 items)');
  await page.getByRole('link', { name: /Proceed to checkout/ }).click();
  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByText('Buying just this item')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Items (2)' })).toBeVisible();
});
