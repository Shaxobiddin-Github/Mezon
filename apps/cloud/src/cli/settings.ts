import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { CloudSettingsStore, type SettingScope, createCloudPgPool } from '@mezon/db-cloud';
import { MonotonicUuidV7Generator, type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SecretBox } from '../settings/secret-box.js';
import { SettingsService } from '../settings/settings-service.js';

/**
 * Settings from the server's command line, for the time before the platform panel has a page
 * for them (and as a fallback afterwards). Every change is written with its author.
 *
 *   settings list                                   everything that can be changed, with values
 *   settings get     --key K [--region ID] [--org ID]
 *   settings set     --key K --value JSON [--scope S] [--from ISO-TIME] [--note TEXT] [--urgent yes]
 *   settings reset   --key K [--scope S]            remove the override of that scope
 *   settings history --key K [--scope S]
 *   settings cancel  --id ROW-ID                    cancel a change that is not in force yet
 *   settings secrets                                which credentials are set (never the values)
 *   settings secret-set   --key K --value-env VAR   read the value from an environment variable
 *   settings secret-clear --key K
 *
 * Scope S is `platform` (default), `region:<id>` or `organization:<id>`. `--by NAME` names the
 * person making the change.
 */
export async function runSettingsCommand(
  command: string,
  args: Record<string, string>,
  deps: {
    readonly pool: ReturnType<typeof createCloudPgPool>['pool'];
    readonly secretKey?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly nowMs?: () => UnixMs;
    readonly log?: (line: string) => void;
  },
): Promise<void> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const clock = { nowMs: deps.nowMs ?? (() => unixMsFromBigInt(BigInt(Date.now()))) };
  const idGen = new MonotonicUuidV7Generator({
    clock: { now: () => unixMsFromBigInt(BigInt(Date.now())) },
    random: { nextBytes: (n: number) => randomBytes(n) },
  });
  const service = new SettingsService({
    store: new CloudSettingsStore(deps.pool, () => idGen.nextId()),
    registry: createSettingsRegistry(),
    clock,
    secretBox: deps.secretKey ? new SecretBox(deps.secretKey) : null,
    cacheTtlMs: 0,
  });
  const actor = { id: 'cli', name: args.by?.trim() || 'server (CLI)' };
  const scope = parseScope(args.scope);
  const show = (value: unknown) => JSON.stringify(value);

  if (command === 'list') {
    for (const view of await service.describe()) {
      log(`${view.key} = ${show(view.value)}  [${view.source}]  ${view.title}`);
      for (const p of view.pending) {
        log(
          `    pending ${p.id}: ${show(p.value)} from ${new Date(p.effectiveFromMs).toISOString()} (${p.changedByName})`,
        );
      }
    }
    return;
  }
  if (command === 'get') {
    const key = required(args, 'key');
    const definition = service.registry.setting(key);
    if (!definition) throw new Error(`Unknown setting: ${key}`);
    const value = await service.get(definition, {
      regionId: args.region ?? null,
      organizationId: args.org ?? null,
    });
    log(show(value));
    return;
  }
  if (command === 'set' || command === 'reset') {
    const key = required(args, 'key');
    let value: unknown = null;
    if (command === 'set') {
      try {
        value = JSON.parse(required(args, 'value')) as unknown;
      } catch {
        throw new Error('--value must be JSON, e.g. 6, "text" or ["+998"]');
      }
    }
    let effectiveFromMs: UnixMs | undefined;
    if (args.from !== undefined) {
      const parsed = Date.parse(args.from);
      if (Number.isNaN(parsed))
        throw new Error('--from must be a time like 2027-01-01T00:00:00+05:00');
      effectiveFromMs = unixMsFromBigInt(BigInt(parsed));
    }
    const row = await service.set({
      key,
      scope,
      value,
      effectiveFromMs,
      actor,
      note: args.note ?? null,
      urgent: args.urgent === 'yes',
    });
    log(
      `saved ${row.key} [${scopeLabel(scope)}] = ${row.valueJson ?? '(default)'} from ${new Date(
        Number(row.effectiveFromMs),
      ).toISOString()} (id ${row.id})`,
    );
    return;
  }
  if (command === 'history') {
    const rows = await service.history(required(args, 'key'), scope);
    if (rows.length === 0) log('no changes: the default is in force');
    for (const row of rows) {
      log(
        `${new Date(Number(row.createdAtMs)).toISOString()}  ${row.valueJson ?? '(default)'}  from ${new Date(
          Number(row.effectiveFromMs),
        ).toISOString()}  by ${row.changedByName}${row.cancelledAtMs === null ? '' : '  CANCELLED'}${
          row.note ? `  "${row.note}"` : ''
        }`,
      );
    }
    return;
  }
  if (command === 'cancel') {
    await service.cancelPending(required(args, 'id'), actor);
    log('cancelled');
    return;
  }
  if (command === 'secrets') {
    for (const view of await service.describeSecrets()) {
      log(
        `${view.key} [${scopeLabel(view.scope)}]: ${view.isSet ? `set (version ${String(view.version)})` : 'not set'}  ${view.title}`,
      );
    }
    return;
  }
  if (command === 'secret-set' || command === 'secret-clear') {
    let value: string | null = null;
    if (command === 'secret-set') {
      // Never from an argument: arguments end up in the shell history and the process list.
      const name = required(args, 'value-env');
      value = (deps.env ?? process.env)[name] ?? '';
      if (value === '') throw new Error(`Environment variable ${name} is empty`);
    }
    const saved = await service.setSecret({ key: required(args, 'key'), scope, value, actor });
    log(command === 'secret-set' ? `stored (version ${String(saved.version)})` : 'removed');
    return;
  }
  throw new Error(
    `Unknown command "${command}" (list | get | set | reset | history | cancel | secrets | secret-set | secret-clear)`,
  );
}

function parseScope(raw: string | undefined): SettingScope {
  if (raw === undefined || raw === 'platform') return { kind: 'platform', id: null };
  const [kind, id] = raw.split(':');
  if ((kind === 'region' || kind === 'organization') && id) return { kind, id };
  throw new Error('--scope must be platform, region:<id> or organization:<id>');
}

function scopeLabel(scope: SettingScope): string {
  return scope.id === null ? scope.kind : `${scope.kind}:${scope.id}`;
}

function required(args: Record<string, string>, name: string): string {
  const v = args[name];
  if (!v) throw new Error(`Missing --${name}`);
  return v;
}

function parseArgs(argv: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = argv[i + 1];
    if (a?.startsWith('--') && v !== undefined) {
      out[a.slice(2)] = v;
      i += 1;
    }
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const connectionString = process.env.DATABASE_URL ?? process.env.DATABASE_ADMIN_URL;
  if (!connectionString) {
    console.error('settings needs DATABASE_URL (or DATABASE_ADMIN_URL)');
    process.exit(1);
  }
  const conn = createCloudPgPool({ connectionString });
  runSettingsCommand(process.argv[2] ?? '', parseArgs(process.argv.slice(3)), {
    pool: conn.pool,
    secretKey: process.env.SETTINGS_SECRET_KEY || undefined,
  })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    })
    .finally(() => {
      void conn.close();
    });
}
