import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C37 write-off and supplier return', () => {
  test('spoiled goods are written off; part of a receiving goes back to the supplier', async ({
    browser,
  }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-chiqarish-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'chiqarish.sqlite'),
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
      const { product } = await api<{ product: { id: string } }>(
        hubUrl,
        token,
        'POST',
        '/products',
        {
          name: 'Qatiq 1 l',
          unit: 'dona',
          unlimited: false,
          salePrice: '1500000',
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
      const { draft } = await api<{ draft: { id: string } }>(
        hubUrl,
        token,
        'POST',
        '/receiving-drafts',
        {
          supplierId: supplier.id,
          lines: [
            { productId: product.id, qty: '10000', costUnknown: false, totalCostValue: '12000000' },
          ],
        },
      );
      await api(hubUrl, token, 'POST', `/receiving-drafts/${draft.id}/post`, {
        clientRequestId: '01960000-0000-7000-8000-0000000000d1',
      });

      await page.getByTestId('open-shift-cash-input').fill('0');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      // Write off 2 spoiled bottles; more than on the shelf is refused.
      await page.getByTestId('nav-stock').click();
      await page.getByTestId('ombor-tab-writeoff').click();
      await page.getByTestId('writeoff-search').fill('Qatiq');
      await page.getByTestId('writeoff-pick-Qatiq 1 l').click();
      await page.getByTestId('writeoff-qty').fill('11');
      await page.getByTestId('writeoff-submit').click();
      await expect(page.getByTestId('writeoff-error')).toContainText('qoldiqdan koʻp');
      await page.getByTestId('writeoff-qty').fill('2');
      await page.getByTestId('writeoff-submit').click();
      await expect(page.getByTestId('ombor-notice')).toContainText('hisobdan chiqarildi');

      // Return 3 to the supplier from the receiving.
      await page.getByTestId('nav-receivings').click();
      await page.locator('[data-testid^="kirim-row-"]').first().click();
      await page.getByTestId('kirim-return-btn').click();
      await page.getByTestId('kirim-return-qty-Qatiq 1 l').fill('3');
      await page.getByTestId('kirim-return-reason').fill('Muddati yaqin');
      await page.getByTestId('kirim-return-submit').click();
      await expect(page.getByTestId('kirim-notice')).toContainText('qaytarildi');

      const balances = await api<{ balances: { productId: string; qtyOnHand: string | null }[] }>(
        hubUrl,
        token,
        'GET',
        '/stock/balances',
      );
      expect(balances.balances.find((b) => b.productId === product.id)?.qtyOnHand).toBe('5000');
      const sup = await api<{ supplier: { debtBalance: string } }>(
        hubUrl,
        token,
        'GET',
        `/suppliers/${supplier.id}`,
      );
      // 120 000 − 3 × 12 000 = 84 000 so'm
      expect(sup.supplier.debtBalance).toBe('8400000');

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
