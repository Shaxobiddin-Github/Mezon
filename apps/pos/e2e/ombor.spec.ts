import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C34 stock and inventory count', () => {
  test('stock shows what is on hand and a count writes off the shortage', async ({ browser }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-ombor-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'ombor.sqlite'),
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
      const mk = async (name: string, minStock: string | null) =>
        (
          await api<{ product: { id: string } }>(hubUrl, token, 'POST', '/products', {
            name,
            unit: 'dona',
            unlimited: false,
            salePrice: '1000000',
            vatRateBp: 1200,
            ...(minStock === null ? {} : { minStock }),
          })
        ).product.id;
      const shakar = await mk('Shakar 1 kg', '5000');
      const tuz = await mk('Tuz 1 kg', null);
      const { supplier } = await api<{ supplier: { id: string } }>(
        hubUrl,
        token,
        'POST',
        '/suppliers',
        { name: 'Ulgurji Baza' },
      );
      const { draft } = await api<{ draft: { id: string } }>(
        hubUrl,
        token,
        'POST',
        '/receiving-drafts',
        {
          supplierId: supplier.id,
          lines: [
            { productId: shakar, qty: '10000', costUnknown: false, totalCostValue: '9000000' },
            { productId: tuz, qty: '3000', costUnknown: false, totalCostValue: '600000' },
          ],
        },
      );
      await api(hubUrl, token, 'POST', `/receiving-drafts/${draft.id}/post`, {
        clientRequestId: '01960000-0000-7000-8000-0000000000aa',
      });

      await page.getByTestId('open-shift-cash-input').fill('0');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      await page.getByTestId('nav-stock').click();
      await expect(page.getByTestId('stock-page')).toBeVisible();
      await expect(page.getByTestId('ombor-row-Shakar 1 kg')).toContainText('10');
      await expect(page.getByTestId('ombor-row-Tuz 1 kg')).toContainText('3');
      await expect(page.getByTestId('ombor-total-value')).toContainText('96');

      // Count: 7 sugar on the shelf (3 missing), salt left uncounted.
      await page.getByTestId('ombor-tab-count').click();
      await page.getByTestId('ombor-count-start-btn').click();
      await page.getByTestId('ombor-count-input-Shakar 1 kg').fill('7');
      await expect(page.getByTestId('ombor-count-row-Shakar 1 kg')).toContainText('−3');
      await page.getByTestId('ombor-count-finish-btn').click();
      await expect(page.getByTestId('ombor-notice')).toContainText('yakunlandi');

      await expect(page.getByTestId('ombor-row-Shakar 1 kg')).toContainText('7');
      await expect(page.getByTestId('ombor-row-Tuz 1 kg')).toContainText('3');

      const balances = await api<{ balances: { productId: string; qtyOnHand: string | null }[] }>(
        hubUrl,
        token,
        'GET',
        '/stock/balances',
      );
      expect(balances.balances.find((b) => b.productId === shakar)?.qtyOnHand).toBe('7000');
      expect(balances.balances.find((b) => b.productId === tuz)?.qtyOnHand).toBe('3000');

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
