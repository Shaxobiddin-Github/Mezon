import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C40 batches, QR attention, shift limit', () => {
  test('a batch near its date is flagged; QR list is empty; the owner sets the cash limit', async ({
    browser,
  }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-c40-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'c40.sqlite'),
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
          name: 'Sut 1 l',
          unit: 'dona',
          unlimited: false,
          trackBatches: true,
          salePrice: '1200000',
          vatRateBp: 1200,
        },
      );
      const { supplier } = await api<{ supplier: { id: string } }>(
        hubUrl,
        token,
        'POST',
        '/suppliers',
        { name: 'Sut Zavodi' },
      );
      const inThreeDays = String(Date.now() + 3 * 24 * 60 * 60 * 1000);
      const { draft } = await api<{ draft: { id: string } }>(
        hubUrl,
        token,
        'POST',
        '/receiving-drafts',
        {
          supplierId: supplier.id,
          lines: [
            {
              productId: product.id,
              qty: '6000',
              costUnknown: false,
              totalCostValue: '6000000',
              batchNumber: 'S-12',
              expiryDateMs: inThreeDays,
            },
          ],
        },
      );
      await api(hubUrl, token, 'POST', `/receiving-drafts/${draft.id}/post`, {
        clientRequestId: '01960000-0000-7000-8000-0000000000e1',
      });

      await page.getByTestId('open-shift-cash-input').fill('0');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      await page.getByTestId('nav-stock').click();
      await page.getByTestId('ombor-tab-batches').click();
      await expect(page.getByTestId('batch-row-Sut 1 l')).toContainText('S-12');
      await expect(page.getByTestId('batch-row-Sut 1 l')).toContainText('7 kundan kam qoldi');

      await page.getByTestId('nav-reports').click();
      await page.getByTestId('reports-tab-qr').click();
      await expect(page.getByTestId('qr-attention-empty')).toBeVisible();

      await page.getByTestId('nav-settings').click();
      await page.getByTestId('settings-tab-shift').click();
      await page.getByTestId('shift-max-diff').fill('5 000');
      await page.getByTestId('shift-settings-save').click();
      await expect(page.getByTestId('shift-settings-message')).toContainText('Saqlandi');
      const current = await api<{ maxCashDiscrepancyWithoutOverride: string }>(
        hubUrl,
        token,
        'GET',
        '/shifts/current',
      );
      expect(current.maxCashDiscrepancyWithoutOverride).toBe('500000');

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
