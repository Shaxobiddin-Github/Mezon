import type { PinHasher } from '@mezon/domain';
import { createHubServer } from '@mezon/hub';
import { type Page, expect, test } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const posDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');

const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};

async function serveDist(): Promise<{ origin: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
  };
  const server = http.createServer((req, res) => {
    const clean = (req.url ?? '/').split('?')[0] ?? '/';
    const file =
      clean === '/' ? path.join(posDistDir, 'index.html') : path.join(posDistDir, clean.slice(1));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': types[path.extname(file)] ?? 'application/octet-stream',
    });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no port');
  return {
    origin: `http://127.0.0.1:${String(addr.port)}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function loginWithPin(page: Page, name: string, pin: string): Promise<void> {
  await expect(page.getByTestId('login-screen')).toBeVisible();
  await page.locator('[data-testid^="login-option-"]', { hasText: name }).click();
  for (const digit of pin) await page.getByTestId(`login-numpad-${digit}`).click();
  await page.getByTestId('login-submit-btn').click();
}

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
