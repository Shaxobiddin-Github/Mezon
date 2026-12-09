import type { PinHasher } from '@mezon/domain';
import { type Page, expect } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Shared by the kassa page e2e specs (C32–C35): static POS server, PIN login, hub calls. */
const posDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');

export const fastHasher: PinHasher = {
  hash: (pin) => Promise.resolve(`fast-stub-hash:${pin}`),
  verify: (stored, pin) => Promise.resolve(stored === `fast-stub-hash:${pin}`),
};

export async function serveDist(): Promise<{ origin: string; close: () => Promise<void> }> {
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

export async function loginWithPin(page: Page, name: string, pin: string): Promise<void> {
  await expect(page.getByTestId('login-screen')).toBeVisible();
  await page.locator('[data-testid^="login-option-"]', { hasText: name }).click();
  for (const digit of pin) await page.getByTestId(`login-numpad-${digit}`).click();
  await page.getByTestId('login-submit-btn').click();
}

export async function api<T>(
  hubUrl: string,
  token: string,
  method: string,
  p: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${hubUrl}${p}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return (await res.json()) as T;
}
