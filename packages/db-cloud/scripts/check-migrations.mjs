import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';

const pkgRoot = path.resolve(import.meta.dirname, '..');
const drizzleKitBin = path.join(pkgRoot, 'node_modules', 'drizzle-kit', 'bin.cjs');
const migrationsDir = path.join(pkgRoot, 'drizzle');
const journalPath = path.join(migrationsDir, 'meta', '_journal.json');

if (!fs.existsSync(journalPath)) {
  throw new Error(`Missing Drizzle journal at ${journalPath}`);
}

execFileSync(process.execPath, [drizzleKitBin, 'check', '--config', 'drizzle.config.ts'], {
  cwd: pkgRoot,
  stdio: 'inherit',
});

const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
if (!Array.isArray(journal.entries) || journal.entries.length === 0) {
  throw new Error('Drizzle journal must contain at least one baseline migration entry');
}

// The migrator applies a migration only when its `when` is later than the newest one already
// applied; the file number plays no part. A migration generated early and merged late would be
// skipped on a live database without any error while its code is deployed. So the journal must
// grow strictly in both the index and the time, and a branch that fell behind main has to
// regenerate its migration instead of renumbering it by hand.
journal.entries.forEach((entry, position) => {
  const prefix = String(position).padStart(4, '0');
  if (entry.idx !== position) {
    throw new Error(
      `Drizzle journal entry "${entry.tag}" has idx ${entry.idx} at position ${position}; indexes must run 0, 1, 2, ... without gaps`,
    );
  }
  if (typeof entry.tag !== 'string' || !entry.tag.startsWith(`${prefix}_`)) {
    throw new Error(`Drizzle journal entry at position ${position} must be tagged "${prefix}_..."`);
  }
  if (!fs.existsSync(path.join(migrationsDir, `${entry.tag}.sql`))) {
    throw new Error(`Missing migration file ${entry.tag}.sql named in the Drizzle journal`);
  }
  const previous = journal.entries[position - 1];
  if (previous && !(Number(entry.when) > Number(previous.when))) {
    throw new Error(
      `Migration "${entry.tag}" (when ${entry.when}) is not later than "${previous.tag}" (when ${previous.when}). ` +
        'The migrator would skip it on a database that already has the earlier one. ' +
        'Merge main, delete this migration with its snapshot and journal entry, and generate it again.',
    );
  }
});

const lastEntry = journal.entries[journal.entries.length - 1];
const prefix = String(lastEntry.idx).padStart(4, '0');
const snapshotPath = path.join(migrationsDir, 'meta', `${prefix}_snapshot.json`);
if (!fs.existsSync(snapshotPath)) {
  throw new Error(`Missing Drizzle snapshot at ${snapshotPath}`);
}

const prevSnapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
const distPkgUrl = new URL(`file:///${path.join(pkgRoot, 'dist', 'index.js').replace(/\\/g, '/')}`);
const cloudPkg = await import(distPkgUrl.href);

const schemaTables = {};
if (cloudPkg.cloudSchemaRegistry) {
  for (const meta of cloudPkg.cloudSchemaRegistry.all()) {
    schemaTables[meta.tableName] = meta.table;
  }
  cloudPkg.assertRlsMigrationsComplete(migrationsDir, cloudPkg.cloudSchemaRegistry.all());
}
for (const [key, val] of Object.entries(cloudPkg)) {
  if (is(val, PgTable) && !Object.values(schemaTables).includes(val)) {
    schemaTables[key] = val;
  }
}

const currSnapshot = await generateDrizzleJson(schemaTables);
const diffStatements = await generateMigration(prevSnapshot, currSnapshot);

if (diffStatements.length > 0) {
  throw new Error(
    `PostgreSQL schema and migrations are out of sync (${diffStatements.length} unmigrated DDL statement(s)):\n${diffStatements.join('\n')}`,
  );
}

console.log('PostgreSQL schema matches committed migrations (0 diff statements).');
