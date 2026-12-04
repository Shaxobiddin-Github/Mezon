import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { BusinessModuleSchema } from '@mezon/contracts';
import { describe, expect, it } from 'vitest';
import { createSettingsRegistry } from '../settings/definitions.js';
import { MODULE_CATALOG } from './module-catalog.js';

describe('stage 10: module catalog and business type presets', () => {
  it('every module the contract knows is described once, with the cabinet sections it opens', () => {
    const keys = MODULE_CATALOG.map((m) => m.key);
    expect([...keys].sort()).toEqual([...BusinessModuleSchema.options].sort());
    expect(new Set(keys).size).toBe(keys.length);
    const tabs = new Set(['shop', 'kitchen', 'booking', 'stock', 'customers']);
    for (const m of MODULE_CATALOG) {
      expect(m.cabinetTabs.length).toBeGreaterThan(0);
      for (const tab of m.cabinetTabs) expect(tabs.has(tab)).toBe(true);
    }
  });

  it('the presets seeded by the migration name merchant settings with values that fit', () => {
    const require = createRequire(import.meta.url);
    const dir = path.join(path.dirname(require.resolve('@mezon/db-cloud/package.json')), 'drizzle');
    const sql = fs.readFileSync(path.join(dir, '0031_business_types_platform.sql'), 'utf8');
    const presets = [...sql.matchAll(/'(\{"[a-z0-9_.]+":[^']*\})'/g)].map(
      (m) => JSON.parse(m[1] ?? '{}') as Record<string, unknown>,
    );
    expect(presets.length).toBeGreaterThanOrEqual(5);
    const registry = createSettingsRegistry();
    for (const preset of presets) {
      for (const [key, value] of Object.entries(preset)) {
        const def = registry.setting(key);
        expect(def?.merchantEditable, key).toBe(true);
        expect(def?.scopes.includes('organization'), key).toBe(true);
        expect(def?.schema.safeParse(value).success, key).toBe(true);
      }
    }
  });
});
