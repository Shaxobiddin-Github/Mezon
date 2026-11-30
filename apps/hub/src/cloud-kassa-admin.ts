/**
 * C26 cloud kassa admin, run inside the kassa container (talks to the loopback hub):
 *
 *   HUB_OWNER_NAME="Ali Valiyev" HUB_OWNER_USERNAME=owner HUB_OWNER_PIN=****** \
 *     node dist/cloud-kassa-admin.js setup
 *       first run only: creates the shop's owner (the PIN is read from the environment so it
 *       never lands in shell history or the process list)
 *
 *   HUB_ADMIN_USERNAME=owner HUB_ADMIN_PIN=****** node dist/cloud-kassa-admin.js pairing-code
 *       prints a one-time code (valid 10 minutes) to connect a phone
 *
 *   HUB_ADMIN_USERNAME=owner HUB_ADMIN_PIN=****** node dist/cloud-kassa-admin.js backup
 *       a consistent copy of the database into /data/backups (the hub's own backup service)
 */
const hubPort = Number(process.env.HUB_PORT ?? '47800');
const base = `http://127.0.0.1:${String(hubPort)}`;
const headers = { host: `127.0.0.1:${String(hubPort)}`, 'content-type': 'application/json' };

function need(name: string): string {
  const v = (process.env[name] ?? '').trim();
  if (v === '') {
    process.stderr.write(`${name} is required\n`);
    process.exit(2);
  }
  return v;
}

async function call(pathname: string, body: unknown, token?: string): Promise<unknown> {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: token ? { ...headers, authorization: `Bearer ${token}` } : headers,
    body: JSON.stringify(body),
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: { code?: string; message?: string } } | null)?.error;
    throw new Error(`${pathname}: ${String(res.status)} ${err?.code ?? ''} ${err?.message ?? ''}`);
  }
  return json;
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd === 'setup') {
    await call('/setup', {
      owner: {
        fullName: need('HUB_OWNER_NAME'),
        username: need('HUB_OWNER_USERNAME'),
        pin: need('HUB_OWNER_PIN'),
      },
    });
    process.stdout.write('Owner created. Next: pairing-code, then connect the phone.\n');
    return;
  }
  if (cmd === 'pairing-code') {
    const login = (await call('/auth/login', {
      username: need('HUB_ADMIN_USERNAME'),
      pin: need('HUB_ADMIN_PIN'),
    })) as { token: string };
    const code = (await call('/lan/pairing-codes', {}, login.token)) as {
      code: string;
      expiresAtMs: string;
    };
    const minutes = Math.max(0, Math.round((Number(code.expiresAtMs) - Date.now()) / 60_000));
    process.stdout.write(`Pairing code: ${code.code} (valid about ${String(minutes)} min)\n`);
    return;
  }
  if (cmd === 'backup') {
    const login = (await call('/auth/login', {
      username: need('HUB_ADMIN_USERNAME'),
      pin: need('HUB_ADMIN_PIN'),
    })) as { token: string };
    const res = (await call('/backups/create', { reason: 'Cloud kassa backup' }, login.token)) as {
      backup: { filename: string; sizeBytes: number };
    };
    process.stdout.write(
      `Backup: /data/backups/${res.backup.filename} (${String(res.backup.sizeBytes)} bytes)\n`,
    );
    return;
  }
  process.stderr.write('usage: cloud-kassa-admin.js setup | pairing-code | backup\n');
  process.exit(2);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
