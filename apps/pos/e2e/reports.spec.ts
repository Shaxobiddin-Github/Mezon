import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { api, fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C36 reports', () => {
  test('day close waits for the shift, then writes a Z-report; Excel and the journal work', async ({
    browser,
  }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-reports-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'reports.sqlite'),
      port: 0,
      allowedOrigins: [web.origin],
      enableDevLoopbackCors: true,
      logLevel: 'silent',
      pinHasher: fastHasher,
    });
    const bound = await hub.listen();
    const hubUrl = `http://${bound.host}:${String(bound.port)}`;

    try {
      const context = await browser.newContext({
        viewport: { width: 1366, height: 820 },
        acceptDownloads: true,
      });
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
      await page.getByTestId('open-shift-cash-input').fill('100000');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      await page.getByTestId('nav-reports').click();
      await expect(page.getByTestId('reports-page')).toBeVisible();

      // The shift is still open: the day cannot be closed, and the kassa says why.
      await page.getByTestId('dayclose-btn').click();
      await expect(page.getByTestId('dayclose-error')).toContainText('ochiq smena');

      const { token } = await api<{ token: string }>(hubUrl, '', 'POST', '/auth/login', {
        username: 'owner_sardor',
        pin: '482910',
      });
      const current = await api<{ shift: { id: string } | null }>(
        hubUrl,
        token,
        'GET',
        '/shifts/current',
      );
      expect(current.shift).not.toBeNull();
      await api(hubUrl, token, 'POST', `/shifts/${current.shift?.id ?? ''}/close`, {
        clientRequestId: '01960000-0000-7000-8000-0000000000c1',
        countedCash: '10000000',
      });

      await page.getByTestId('dayclose-btn').click();
      await expect(page.getByTestId('dayclose-notice')).toContainText('Kun yopildi');
      await expect(page.getByTestId('dayclose-detail')).toContainText('Z-hisobot');
      await expect(page.locator('[data-testid^="dayclose-row-"]')).toHaveCount(1);

      // Excel: a real .xlsx file (a zip: starts with "PK").
      await page.getByTestId('reports-tab-excel').click();
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByTestId('excel-debts-btn').click(),
      ]);
      expect(download.suggestedFilename()).toMatch(/^qarzlar-.*\.xlsx$/);
      const file = await download.path();
      expect(fs.readFileSync(file).subarray(0, 2).toString('latin1')).toBe('PK');

      await page.getByTestId('reports-tab-debtors').click();
      await expect(page.getByTestId('debtors-empty')).toBeVisible();

      await page.getByTestId('reports-tab-audit').click();
      await page.getByTestId('audit-verify-btn').click();
      await expect(page.getByTestId('audit-verify-result')).toContainText('Jurnal butun');
      await expect(page.getByTestId('audit-table')).toContainText('Sardor Egasi');

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
