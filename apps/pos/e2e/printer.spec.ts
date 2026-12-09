import { createHubServer } from '@mezon/hub';
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fastHasher, loginWithPin, serveDist } from './helpers.js';

async function fakeNetworkPrinter(): Promise<{
  port: number;
  received: () => Buffer;
  close: () => Promise<void>;
}> {
  const chunks: Buffer[] = [];
  const server = net.createServer((socket) => {
    socket.on('data', (d: Buffer) => chunks.push(d));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('no port');
  return {
    port: addr.port,
    received: () => Buffer.concat(chunks),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

test.describe('@mezon/pos E2E — C35 printer setup', () => {
  test('owner sets a network printer, prints a test receipt and opens the drawer', async ({
    browser,
  }) => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mezon-pos-printer-'));
    const web = await serveDist();
    const printer = await fakeNetworkPrinter();
    const hub = await createHubServer({
      dbPath: path.join(tempDir, 'printer.sqlite'),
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
      await page.getByTestId('open-shift-cash-input').fill('0');
      await page.getByTestId('open-shift-reason-input').fill('Sinov');
      await page.getByTestId('open-shift-submit-btn').click();
      await expect(page.getByTestId('pos-workspace')).toBeVisible();

      await page.getByTestId('nav-settings').click();
      await page.getByTestId('settings-tab-printer').click();
      await expect(page.getByTestId('printer-panel')).toBeVisible();

      await page.getByTestId('printer-mode').selectOption('network_tcp');
      // A public address is refused in the kassa before it reaches the hub.
      await page.getByTestId('printer-host').fill('8.8.8.8');
      await page.getByTestId('printer-save-btn').click();
      await expect(page.getByTestId('printer-error')).toContainText('IP');

      await page.getByTestId('printer-host').fill('127.0.0.1');
      await page.getByTestId('printer-port').fill(String(printer.port));
      await page.getByTestId('printer-paper').selectOption('58');
      await page.getByTestId('printer-header').fill('MAHALLA DOKONI');
      await page.getByTestId('printer-test-btn').click();
      await expect(page.getByTestId('printer-message')).toContainText('Sinov cheki yuborildi');
      await expect(page.getByTestId('printer-preview')).toContainText('MAHALLA DOKONI');
      await expect.poll(() => printer.received().toString('latin1')).toContain('MAHALLA DOKONI');

      // Saved: a reload shows the same settings.
      await page.reload();
      await loginWithPin(page, 'Sardor Egasi', '482910');
      await page.getByTestId('nav-settings').click();
      await page.getByTestId('settings-tab-printer').click();
      await expect(page.getByTestId('printer-host')).toHaveValue('127.0.0.1');
      await expect(page.getByTestId('printer-paper')).toHaveValue('58');

      const before = printer.received().length;
      await page.getByTestId('printer-drawer-btn').click();
      await expect(page.getByTestId('printer-message')).toContainText('Pul qutisi');
      // ESC p — the drawer kick command.
      await expect
        .poll(() =>
          printer
            .received()
            .subarray(before)
            .includes(Buffer.from([0x1b, 0x70])),
        )
        .toBe(true);

      await context.close();
    } finally {
      await hub.close();
      await web.close();
      await printer.close();
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
