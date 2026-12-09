import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C39 orders with an advance', () => {
  test('order → advance → ready → handed over as a sale; another order is cancelled', async ({
    browser,
  }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-buyurtma-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'buyurtma.sqlite'),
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
        name: 'Tort Napoleon',
        unit: 'dona',
        unlimited: true,
        salePrice: '12000000',
        vatRateBp: 1200,
      });

      await page.getByTestId('open-shift-cash-input').fill('0');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      const newOrder = async (customer: string) => {
        await page.getByTestId('buyurtma-new-btn').click();
        await page.getByTestId('buyurtma-customer').fill(customer);
        await page.getByTestId('buyurtma-product-search').fill('Tort');
        await page.getByTestId('buyurtma-pick-Tort Napoleon').click();
        await page.getByTestId('buyurtma-submit').click();
        await expect(page.getByTestId('buyurtma-notice')).toContainText('qabul qilindi');
      };

      await page.getByTestId('nav-orders').click();
      await expect(page.getByTestId('buyurtma-empty')).toBeVisible();
      await newOrder('Dilnoza');
      await expect(page.getByTestId('buyurtma-left')).toContainText('120 000');

      // More than is left is refused; 50 000 cash is taken.
      await page.getByTestId('buyurtma-advance-amount').fill('200 000');
      await page.getByTestId('buyurtma-advance-btn').click();
      await expect(page.getByTestId('buyurtma-error')).toContainText('Summa');
      await page.getByTestId('buyurtma-advance-amount').fill('50 000');
      await page.getByTestId('buyurtma-advance-btn').click();
      await expect(page.getByTestId('buyurtma-advance')).toContainText('50 000');
      await expect(page.getByTestId('buyurtma-left')).toContainText('70 000');

      await page.getByTestId('buyurtma-ready-btn').click();
      await expect(page.getByTestId('buyurtma-row-Dilnoza')).toContainText('Tayyor');

      await page.getByTestId('buyurtma-deliver-btn').click();
      await expect(page.getByTestId('buyurtma-notice')).toContainText('berildi');

      // The handed-over order became one receipt of 120 000 (50 000 advance + 70 000 cash).
      await page.getByTestId('nav-receipts').click();
      await expect(page.locator('[data-testid^="receipts-row-"]')).toHaveCount(1);
      await expect(page.getByTestId('receipts-table')).toContainText('120 000');
      await page.getByTestId('nav-orders').click();

      // A second order with an advance is cancelled: the advance goes back.
      await newOrder('Anvar');
      await page.getByTestId('buyurtma-advance-amount').fill('30 000');
      await page.getByTestId('buyurtma-advance-btn').click();
      await expect(page.getByTestId('buyurtma-advance')).toContainText('30 000');
      await page.getByTestId('buyurtma-cancel-btn').click();
      await expect(page.getByTestId('buyurtma-error')).toContainText('sabab');
      await page.getByTestId('buyurtma-cancel-reason').fill('Mijoz fikridan qaytdi');
      await page.getByTestId('buyurtma-cancel-btn').click();
      await expect(page.getByTestId('buyurtma-notice')).toContainText('bekor qilindi');

      await page.getByTestId('buyurtma-tab-done').click();
      await expect(page.getByTestId('buyurtma-row-Dilnoza')).toContainText('Berildi');
      await expect(page.getByTestId('buyurtma-row-Anvar')).toContainText('Bekor qilindi');

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
