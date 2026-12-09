import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C38 promotions', () => {
  test('a 10% promotion made on the page is applied in the cart by itself', async ({ browser }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-aksiya-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'aksiya.sqlite'),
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
      page.on('dialog', (d) => void d.accept());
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
      await api(hubUrl, token, 'POST', '/products', {
        name: 'Shokolad Alpen',
        unit: 'dona',
        unlimited: true,
        salePrice: '1000000',
        vatRateBp: 1200,
      });

      await page.getByTestId('open-shift-cash-input').fill('0');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      await page.getByTestId('nav-promotions').click();
      await expect(page.getByTestId('aksiya-empty')).toBeVisible();
      await page.getByTestId('aksiya-new-btn').click();
      await page.getByTestId('aksiya-name').fill('Shokolad haftaligi');
      await page.getByTestId('aksiya-percent').fill('10');
      // No product yet: refused with a clear reason.
      await page.getByTestId('aksiya-submit').click();
      await expect(page.getByTestId('aksiya-error')).toContainText('Tovar');
      await page.getByTestId('aksiya-product-search').fill('Shokolad');
      await page.getByTestId('aksiya-pick-Shokolad Alpen').click();
      await page.getByTestId('aksiya-submit').click();
      await expect(page.getByTestId('aksiya-notice')).toContainText('yaratildi');
      await expect(page.getByTestId('aksiya-row-Shokolad haftaligi')).toContainText('10% chegirma');
      await expect(page.getByTestId('aksiya-row-Shokolad haftaligi')).toContainText('Ishlayapti');

      // In the sale the cart takes 10% off by itself: 10 000 → 9 000.
      await page.getByTestId('nav-sale').click();
      await page.getByTestId('catalog-search-input').fill('Shokolad');
      await page.getByTestId('catalog-result-0').click();
      await expect(page.getByTestId('cart-line-row-0')).toBeVisible();
      await expect(page.getByTestId('cart-promo-discount')).toContainText('1 000');
      await expect(page.getByTestId('cart-total-final')).toContainText('9 000');

      // The owner can stop it again.
      await page.getByTestId('nav-promotions').click();
      await page.getByTestId('aksiya-toggle-Shokolad haftaligi').click();
      await expect(page.getByTestId('aksiya-row-Shokolad haftaligi')).toContainText('Toʻxtatilgan');

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
