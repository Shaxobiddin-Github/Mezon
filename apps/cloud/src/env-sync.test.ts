import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Forward slashes: bash on Windows (Git Bash) does not take backslash paths.
const posix = (p: string) => p.replaceAll('\\', '/');
const repoRoot = posix(path.resolve(import.meta.dirname, '../../..'));
const script = `${repoRoot}/deploy/scripts/env-sync.sh`;
const example = `${repoRoot}/.env.example`;
// The script runs on the Linux server. On Windows `bash` is often WSL, which cannot open C:/ paths,
// so the suite runs there only when MEZON_BASH points at a Git Bash.
const bash = process.env.MEZON_BASH ?? 'bash';
const hasBash =
  (process.platform !== 'win32' || process.env.MEZON_BASH !== undefined) &&
  spawnSync(bash, ['--version']).status === 0;

/** deploy/scripts/env-sync.sh: the server's .env follows .env.example without hand edits. */
describe.skipIf(!hasBash)('deploy/scripts/env-sync.sh', () => {
  let dir: string;
  let envFile: string;

  const run = (...args: string[]) => {
    const res = spawnSync(bash, [script, '--env', envFile, '--example', example, ...args], {
      encoding: 'utf8',
    });
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  };
  const read = () => fs.readFileSync(envFile, 'utf8');
  const valueOf = (key: string) =>
    read()
      .split('\n')
      .filter((l) => l.startsWith(`${key}=`))
      .at(-1)
      ?.slice(key.length + 1);

  const serverEnv = [
    'JWT_SECRET=a-real-secret-of-the-server-0123456789abcdef',
    'MEZON_POSTGRES_ADMIN_PASSWORD=admin-pass-of-the-server',
    'MEZON_APP_DB_PASSWORD=app-pass-of-the-server',
    'CLOUD_DOMAIN=guzar.example.uz',
    'ACME_EMAIL=owner@example.uz',
    'CORS_ORIGINS=https://guzar.example.uz',
    'MEZON_BACKUP_DIR=/www/backup/guzar',
    '',
  ].join('\n');

  beforeEach(() => {
    dir = posix(fs.mkdtempSync(path.join(os.tmpdir(), 'env-sync-')));
    envFile = `${dir}/.env`;
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('adds missing defaults, keeps every existing value, never prints a value', () => {
    fs.writeFileSync(envFile, serverEnv);
    const res = run();
    expect(res.code, res.out).toBe(0);
    expect(res.out).toContain('ENV_SYNC status=changed');
    // Existing values are untouched, defaults from the example are appended.
    expect(read().startsWith(serverEnv)).toBe(true);
    expect(valueOf('PORT')).toBe('4000');
    expect(valueOf('NODE_ENV')).toBe('production');
    expect(valueOf('POSTGRES_DB')).toBe('mezon_cloud');
    // Optional settings are reported, not invented.
    expect(res.out).toContain('MEZON_BACKUP_AGE_RECIPIENT');
    expect(valueOf('MEZON_BACKUP_AGE_RECIPIENT')).toBeUndefined();
    // The connection strings of the example are never copied (compose builds its own).
    expect(read()).not.toContain('change_this');
    expect(res.out).not.toContain('a-real-secret-of-the-server');
    expect(res.out).not.toContain('admin-pass-of-the-server');
    // One backup of the old file.
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith('.env.bak.'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(dir, backups[0]), 'utf8')).toBe(serverEnv);

    // A second run has nothing to do and writes nothing.
    const before = read();
    const again = run();
    expect(again.code, again.out).toBe(0);
    expect(again.out).toContain('ENV_SYNC status=ok added=0');
    expect(read()).toBe(before);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('.env.bak.'))).toHaveLength(1);
  });

  it('--check changes nothing', () => {
    fs.writeFileSync(envFile, serverEnv);
    const res = run('--check');
    expect(res.code, res.out).toBe(0);
    expect(res.out).toContain('Would add');
    expect(read()).toBe(serverEnv);
    expect(fs.readdirSync(dir)).toEqual(['.env']);
  });

  it('reports secrets and human settings instead of inventing them (exit 2)', () => {
    fs.writeFileSync(
      envFile,
      'MEZON_APP_DB_PASSWORD=change_this_app_password_in_production\nCLOUD_DOMAIN=\n',
    );
    const res = run();
    expect(res.code, res.out).toBe(2);
    expect(res.out).toContain('ENV_SYNC status=attention');
    for (const key of [
      'JWT_SECRET',
      'MEZON_POSTGRES_ADMIN_PASSWORD',
      'ACME_EMAIL',
      'CLOUD_DOMAIN',
    ]) {
      expect(res.out).toContain(key);
    }
    expect(res.out).toMatch(/placeholder[^\n]*\n\s+MEZON_APP_DB_PASSWORD/);
    expect(valueOf('JWT_SECRET')).toBeUndefined();
    expect(valueOf('MEZON_POSTGRES_ADMIN_PASSWORD')).toBeUndefined();
  });

  it('--set writes a new setting, refuses to overwrite without --replace', () => {
    fs.writeFileSync(envFile, serverEnv);
    const recipient = `age1${'q'.repeat(58)}`;
    const set = run('--set', `MEZON_BACKUP_AGE_RECIPIENT=${recipient}`);
    expect(set.code, set.out).toBe(0);
    expect(valueOf('MEZON_BACKUP_AGE_RECIPIENT')).toBe(recipient);
    expect(set.out).not.toContain(recipient);

    const refused = run('--set', 'CLOUD_DOMAIN=other.example.uz');
    expect(refused.code, refused.out).toBe(2);
    expect(valueOf('CLOUD_DOMAIN')).toBe('guzar.example.uz');

    const replaced = run('--set', 'CLOUD_DOMAIN=other.example.uz', '--replace');
    expect(replaced.code, replaced.out).toBe(0);
    expect(valueOf('CLOUD_DOMAIN')).toBe('other.example.uz');
    expect(read().match(/^CLOUD_DOMAIN=/gm)).toHaveLength(1);
    expect(valueOf('JWT_SECRET')).toBe('a-real-secret-of-the-server-0123456789abcdef');
  });

  it('refuses an age private key anywhere', () => {
    fs.writeFileSync(envFile, serverEnv);
    const secret = `AGE-SECRET-KEY-1${'Q'.repeat(58)}`;
    const res = run('--set', `MEZON_BACKUP_AGE_RECIPIENT=${secret}`);
    expect(res.code, res.out).toBe(1);
    expect(read()).toBe(serverEnv);
    expect(res.out).not.toContain(secret);
  });

  it('--init creates the file with generated secrets, and only when there is none', () => {
    const missing = run();
    expect(missing.code).toBe(1);
    expect(fs.existsSync(envFile)).toBe(false);

    const res = run(
      '--init',
      '--set',
      'CLOUD_DOMAIN=guzar.example.uz',
      '--set',
      'ACME_EMAIL=owner@example.uz',
      '--set',
      'CORS_ORIGINS=https://guzar.example.uz',
    );
    expect(res.code, res.out).toBe(0);
    const jwt = valueOf('JWT_SECRET') ?? '';
    const admin = valueOf('MEZON_POSTGRES_ADMIN_PASSWORD') ?? '';
    const app = valueOf('MEZON_APP_DB_PASSWORD') ?? '';
    expect(jwt).toMatch(/^[0-9a-f]{64}$/);
    expect(admin).toMatch(/^[0-9a-f]{48}$/);
    expect(app).toMatch(/^[0-9a-f]{48}$/);
    expect(new Set([jwt, admin, app]).size).toBe(3);
    for (const secret of [jwt, admin, app]) expect(res.out).not.toContain(secret);
    expect(valueOf('CLOUD_DOMAIN')).toBe('guzar.example.uz');

    const second = run('--init');
    expect(second.code).toBe(1);
    expect(valueOf('JWT_SECRET')).toBe(jwt);
  });
});
