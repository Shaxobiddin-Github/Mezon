import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C33 goods receiving', () => {
  test('owner adds a supplier, receives goods into stock, and pays part of the debt', async ({
    browser,
  }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-kirim-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'kirim.sqlite'),
      port: 0,
      allowedOrigins: [web.origin],
      enableDevLoopbackCors: true,
      logLevel: 'silent',
      pinHasher: fastHasher,
    });
    const bound = await hub.listen();
    const hubUrl = `http://${bound.host}:${String(bound.port)}`;

    try {
      const context = await browser.newContext({ viewport: { width: 1366, height: 820 } });
      const page = await context.newPage();
      await page.addInitScript((url) => {
        (window as unknown as { __MEZON_HUB_URL__: string }).__MEZON_HUB_URL__ = url;
      }, hubUrl);
      await page.goto(web.origin);

      await expect(page.getByTestId('setup-screen')).toBeVisible();
      await page.getByTestId('setup-fullname-input').fill('Sardor Egasi');
      await page.getByTestId('setup-username-input').fill('owner_sardor');
      await page.getByTestId('setup-pin-input').fill('482910');
      await page.getByTestId('setup-submit-btn').click();
      await loginWithPin(page, 'Sardor Egasi', '482910');
      await expect(page.getByTestId('open-shift-screen')).toBeVisible();

      const { token } = await api<{ token: string }>(hubUrl, '', 'POST', '/auth/login', {
        username: 'owner_sardor',
        pin: '482910',
      });
      const { product } = await api<{ product: { id: string } }>(
        hubUrl,
        token,
        'POST',
        '/products',
        {
          name: 'Un Oltin 1 kg',
          sku: 'UN-1',
          unit: 'dona',
          unlimited: false,
          salePrice: '1500000',
          vatRateBp: 1200,
        },
      );

      await page.getByTestId('open-shift-cash-input').fill('500000');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      await page.getByTestId('nav-receivings').click();
      await expect(page.getByTestId('receivings-page')).toBeVisible();
      await expect(page.getByTestId('kirim-empty')).toBeVisible();

      // New receiving: add the supplier from inside the form.
      await page.getByTestId('kirim-new-btn').click();
      await page.getByTestId('kirim-add-supplier-btn').click();
      await page.getByTestId('supplier-name-input').fill('Oltin Don MChJ');
      await page.getByTestId('supplier-phone-input').fill('+998 90 123 45 67');
      await page.getByTestId('kirim-dialog-submit').click();
      await expect(page.getByTestId('kirim-supplier-select')).toContainText('Oltin Don MChJ');

      await page.getByTestId('kirim-invoice-input').fill('NK-77');
      await page.getByTestId('kirim-product-search').fill('Un Oltin');
      await page.getByTestId(`kirim-pick-${product.id}`).click();
      await page.getByTestId('kirim-qty-0').fill('20');
      await page.getByTestId('kirim-cost-0').fill('12 000');
      await expect(page.getByTestId('kirim-total')).toContainText('240');

      // A fractional count of a piece good is refused in the kassa.
      await page.getByTestId('kirim-qty-0').fill('2.5');
      await page.getByTestId('kirim-submit').click();
      await expect(page.getByTestId('kirim-error')).toContainText('Soni');
      await page.getByTestId('kirim-qty-0').fill('20');

      await page.getByTestId('kirim-submit').click();
      await expect(page.getByTestId('kirim-notice')).toContainText('kirim qilindi');
      await expect(page.locator('[data-testid^="kirim-row-"]')).toHaveCount(1);

      const balances = await api<{ balances: { productId: string; qtyOnHand: string | null }[] }>(
        hubUrl,
        token,
        'GET',
        '/stock/balances',
      );
      expect(balances.balances.find((b) => b.productId === product.id)?.qtyOnHand).toBe('20000');

      // The supplier now has our debt; pay part of it in cash from the drawer.
      await page.getByTestId('kirim-tab-suppliers').click();
      await expect(page.getByTestId('supplier-row-Oltin Don MChJ')).toContainText('240');
      await page.getByTestId('supplier-pay-Oltin Don MChJ').click();
      await page.getByTestId('supplier-pay-amount').fill('100 000');
      await page.getByTestId('kirim-dialog-submit').click();
      await expect(page.getByTestId('kirim-notice')).toContainText('toʻlandi');
      await expect(page.getByTestId('supplier-row-Oltin Don MChJ')).toContainText('140');

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
