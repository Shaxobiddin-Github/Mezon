import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  CloudLegalStore,
  CloudSettingsStore,
  type LegalVersionRow,
  createCloudPgPool,
} from '@mezon/db-cloud';
import { MonotonicUuidV7Generator, type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { type LegalDraftInput, LegalService } from '../legal/legal-service.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';

/**
 * Legal documents from the server's command line, for the time before the platform panel has a
 * page for them. Every change is written with its author (`--by NAME`).
 *
 *   legal list [--kind K]                       every version: draft, published, withdrawn
 *   legal show    --kind K [--version N]        the text of a version (default: the newest)
 *   legal seed                                  placeholder drafts for documents that have none
 *   legal draft   --file doc.json               create or replace the draft of the next version
 *   legal publish --kind K [--from ISO-TIME] [--urgent yes]
 *   legal withdraw --id VERSION-ID              take a wrongly published version out of use
 *
 * doc.json: { "kind": "public_offer", "title": { "uz-Latn": "...", "ru": "..." },
 *             "body": { "uz-Latn": "...Markdown..." }, "changeSummary": { "uz-Latn": "..." },
 *             "requiresReconsent": true }
 * Publishing freezes the text for good. People are asked to accept only while the setting
 * `legal.consent.enabled` is on (`settings set --key legal.consent.enabled --value true`).
 */
export async function runLegalCommand(
  command: string,
  args: Record<string, string>,
  deps: {
    readonly pool: ReturnType<typeof createCloudPgPool>['pool'];
    readonly nowMs?: () => UnixMs;
    readonly log?: (line: string) => void;
    readonly readFile?: (path: string) => string;
  },
): Promise<void> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const clock = { nowMs: deps.nowMs ?? (() => unixMsFromBigInt(BigInt(Date.now()))) };
  const idGen = new MonotonicUuidV7Generator({
    clock: { now: () => unixMsFromBigInt(BigInt(Date.now())) },
    random: { nextBytes: (n: number) => randomBytes(n) },
  });
  const service = new LegalService({
    store: new CloudLegalStore(deps.pool, () => idGen.nextId()),
    settings: new SettingsService({
      store: new CloudSettingsStore(deps.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock,
      secretBox: null,
      cacheTtlMs: 0,
    }),
    clock,
  });
  const actor = { id: 'cli', name: args.by?.trim() || 'server (CLI)' };
  const time = (ms: bigint | null) => (ms === null ? '-' : new Date(Number(ms)).toISOString());
  const line = (v: LegalVersionRow) =>
    `${v.kind} v${String(v.version)}  ${v.status}  in force from ${time(v.effectiveFromMs)}  ` +
    `${v.requiresReconsent ? 'asks consent again' : 'minor edit'}  by ${v.publishedByName ?? v.createdByName}  id ${v.id}`;

  if (command === 'list') {
    const versions = await service.listVersions(args.kind);
    if (versions.length === 0) log('no documents yet (try: legal seed)');
    for (const v of versions) log(line(v));
    log(`consent mechanism: ${(await service.isEnabled()) ? 'ON' : 'off'}`);
    return;
  }
  if (command === 'show') {
    const versions = await service.listVersions(required(args, 'kind'));
    const wanted = args.version === undefined ? undefined : Number(args.version);
    const found =
      wanted === undefined
        ? versions[versions.length - 1]
        : versions.find((v) => v.version === wanted);
    if (!found) throw new Error('No such version');
    log(line(found));
    log(`title: ${found.titleJson}`);
    log(`sha256: ${found.contentHash}`);
    for (const [locale, text] of Object.entries(JSON.parse(found.bodyJson) as object)) {
      log(`--- ${locale} ---`);
      log(String(text));
    }
    return;
  }
  if (command === 'seed') {
    const created = await service.seedPlaceholders(actor);
    log(
      created.length === 0
        ? 'nothing to add: every document already has a version'
        : `placeholder drafts saved: ${created.join(', ')}`,
    );
    return;
  }
  if (command === 'draft') {
    const path = required(args, 'file');
    let input: unknown;
    try {
      input = JSON.parse((deps.readFile ?? ((p) => readFileSync(p, 'utf8')))(path));
    } catch {
      throw new Error(`${path} is not a readable JSON file`);
    }
    log(`draft saved: ${line(await service.saveDraft(input as LegalDraftInput, actor))}`);
    return;
  }
  if (command === 'publish') {
    let effectiveFromMs: UnixMs | undefined;
    if (args.from !== undefined) {
      const parsed = Date.parse(args.from);
      if (Number.isNaN(parsed)) {
        throw new Error('--from must be a time like 2027-01-01T00:00:00+05:00');
      }
      effectiveFromMs = unixMsFromBigInt(BigInt(parsed));
    }
    const row = await service.publish({
      kind: required(args, 'kind'),
      ...(effectiveFromMs !== undefined ? { effectiveFromMs } : {}),
      urgent: args.urgent === 'yes',
      actor,
    });
    log(`published: ${line(row)}`);
    return;
  }
  if (command === 'withdraw') {
    log(`withdrawn: ${line(await service.withdraw(required(args, 'id'), actor))}`);
    return;
  }
  throw new Error(`Unknown command "${command}" (list | show | seed | draft | publish | withdraw)`);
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
    console.error('legal needs DATABASE_URL (or DATABASE_ADMIN_URL)');
    process.exit(1);
  }
  const conn = createCloudPgPool({ connectionString });
  runLegalCommand(process.argv[2] ?? '', parseArgs(process.argv.slice(3)), { pool: conn.pool })
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    })
    .finally(() => {
      void conn.close();
    });
}
