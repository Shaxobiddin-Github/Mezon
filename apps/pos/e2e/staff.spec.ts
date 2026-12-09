import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fastHasher, loginWithPin, serveDist } from './helpers.js';

test.describe('@mezon/pos E2E — C32 staff page', () => {
  test('owner adds a cashier and changes the PIN; the cashier logs in and cannot see Staff', async ({
    browser,
  }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-staff-'));
    const web = await serveDist();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'staff.sqlite'),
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
      await page.getByTestId('open-shift-cash-input').fill('0');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      // Owner opens Staff and adds a cashier; the login is suggested from the name.
      await page.getByTestId('nav-staff').click();
      await expect(page.getByTestId('staff-page')).toBeVisible();
      await expect(page.getByTestId('staff-row-owner_sardor')).toContainText('Egasi');
      await page.getByTestId('staff-add-btn').click();
      await page.getByTestId('staff-name-input').fill('Ali Valiyev');
      await expect(page.getByTestId('staff-login-input')).toHaveValue('ali.valiyev');

      // A weak PIN is refused in the kassa with a clear reason.
      await page.getByTestId('staff-pin-input').fill('123456');
      await page.getByTestId('staff-pin-again-input').fill('123456');
      await page.getByTestId('staff-form-submit').click();
      await expect(page.getByTestId('staff-form-error')).toContainText('PIN');

      await page.getByTestId('staff-pin-input').fill('730519');
      await page.getByTestId('staff-pin-again-input').fill('730519');
      await page.getByTestId('staff-form-submit').click();
      await expect(page.getByTestId('staff-notice')).toContainText('Ali Valiyev');
      await expect(page.getByTestId('staff-row-ali.valiyev')).toContainText('Kassir');

      // The same login twice is refused by the hub, shown in Uzbek.
      await page.getByTestId('staff-add-btn').click();
      await page.getByTestId('staff-name-input').fill('Ali Valiyev');
      await page.getByTestId('staff-pin-input').fill('730519');
      await page.getByTestId('staff-pin-again-input').fill('730519');
      await page.getByTestId('staff-form-submit').click();
      await expect(page.getByTestId('staff-form-error')).toContainText('login band');
      await page.getByRole('button', { name: 'Bekor qilish' }).click();

      // New PIN for the cashier.
      await page.getByTestId('staff-pin-ali.valiyev').click();
      await page.getByTestId('staff-pin-input').fill('905172');
      await page.getByTestId('staff-pin-again-input').fill('905172');
      await page.getByTestId('staff-form-submit').click();
      await expect(page.getByTestId('staff-notice')).toContainText('yangi PIN');

      // The owner cannot switch themselves off or delete themselves.
      await expect(page.getByTestId('staff-toggle-owner_sardor')).toHaveCount(0);
      await expect(page.getByTestId('staff-delete-owner_sardor')).toHaveCount(0);

      // The cashier logs in with the new PIN and has no Staff menu.
      await page.getByTestId('topbar-logout-btn').click();
      await loginWithPin(page, 'Ali Valiyev', '905172');
      await expect(
        page.getByTestId('open-shift-screen').or(page.getByTestId('pos-workspace')),
      ).toBeVisible();
      await expect(page.getByTestId('nav-staff')).toHaveCount(0);

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
