import {
  CloudSettingsStore,
  CloudTenantStore,
  PG_APP_ROLE_NAME,
  createCloudPgPool,
  migrateCloudDatabase,
  shouldRunPgTests,
  withPgTenantContext,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import * as argon2 from '@node-rs/argon2';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { provisionAppRole } from '../../../../packages/db-cloud/ops/provision-app-role.mjs';
import { loadCloudConfig } from '../config.js';
import { buildCloudServer } from '../server.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import { SettingsService } from '../settings/settings-service.js';
import {
  CATALOG_CONTROL_SETTINGS,
  type CatalogControlProduct,
  type CatalogControlRules,
  catalogFlags,
  categoryPath,
  fiscalFieldFlags,
  matchesTerm,
} from './catalog-control.js';

const RULES: CatalogControlRules = {
  forbiddenCategoryTerms: ['tamaki', 'spirtli ichimlik'],
  forbiddenProductTerms: ['sigaret'],
  requirePhoto: true,
  requirePrice: true,
  fiscalRequired: false,
  mxikPattern: /^[0-9]{17}$/,
  packageCodePattern: /^[0-9]{1,20}$/,
  allowedVatRatesBp: [0, 1200],
};

const product = (over: Partial<CatalogControlProduct> = {}): CatalogControlProduct => ({
  name: 'Non',
  categoryPath: ['Non mahsulotlari'],
  hasPrice: true,
  hasPhoto: true,
  mxik: null,
  packageCode: null,
  vatRateBp: 1200,
  ...over,
});

describe('@mezon/cloud - catalog control rules', () => {
  it('matches a term at a word start, not inside a word', () => {
    expect(matchesTerm('Tamaki mahsulotlari', 'tamaki')).toBe(true);
    expect(matchesTerm('SIGARETALAR', 'sigaret')).toBe(true);
    expect(matchesTerm('Spirtli  ichimliklar', 'spirtli ichimlik')).toBe(true);
    expect(matchesTerm('Spirtli emas ichimlik', 'spirtli ichimlik')).toBe(false);
    expect(matchesTerm('Ananas sharbati', 'nas')).toBe(false);
    expect(matchesTerm("Qo'l soati", 'qol')).toBe(true);
    expect(matchesTerm('Non', '  ')).toBe(false);
  });

  it('leaves a complete product without flags', () => {
    expect(catalogFlags(product(), RULES)).toEqual([]);
  });

  it('flags a forbidden category anywhere up the tree, and a forbidden product name', () => {
    expect(
      catalogFlags(product({ categoryPath: ['Elektron', 'Tamaki mahsulotlari'] }), RULES),
    ).toEqual(['FORBIDDEN_CATEGORY']);
    expect(catalogFlags(product({ name: 'Sigaret Pine' }), RULES)).toEqual(['FORBIDDEN_PRODUCT']);
  });

  it('flags a missing photo or price only while that rule is on', () => {
    const bare = product({ hasPhoto: false, hasPrice: false });
    expect(catalogFlags(bare, RULES)).toEqual(['PHOTO_MISSING', 'PRICE_MISSING']);
    expect(catalogFlags(bare, { ...RULES, requirePhoto: false, requirePrice: false })).toEqual([]);
  });

  it('checks fiscal fields by format only until they are required', () => {
    const empty = { mxik: null, packageCode: ' ', vatRateBp: 0 };
    expect(fiscalFieldFlags(empty, RULES)).toEqual([]);
    expect(fiscalFieldFlags(empty, { ...RULES, fiscalRequired: true })).toEqual([
      'MXIK_MISSING',
      'PACKAGE_CODE_MISSING',
    ]);
    expect(
      fiscalFieldFlags(
        { mxik: '02202001001000001', packageCode: '1234567', vatRateBp: 1200 },
        RULES,
      ),
    ).toEqual([]);
    expect(
      fiscalFieldFlags({ mxik: '0220200100100000', packageCode: 'AB-1', vatRateBp: 1500 }, RULES),
    ).toEqual(['MXIK_FORMAT', 'PACKAGE_CODE_FORMAT', 'VAT_RATE_NOT_ALLOWED']);
    expect(fiscalFieldFlags({ mxik: null, packageCode: null, vatRateBp: null }, RULES)).toEqual([]);
  });

  it('walks the category tree and stops on a loop', () => {
    const categories = new Map([
      ['a', { name: 'A', parentId: 'b' }],
      ['b', { name: 'B', parentId: 'a' }],
      ['c', { name: 'C', parentId: 'missing' }],
    ]);
    expect(categoryPath('a', categories)).toEqual(['A', 'B']);
    expect(categoryPath('c', categories)).toEqual(['C']);
    expect(categoryPath(null, categories)).toEqual([]);
  });

  it('registers defaults that pass their own schemas, with the control off', () => {
    const registry = createSettingsRegistry();
    for (const definition of Object.values(CATALOG_CONTROL_SETTINGS)) {
      expect(registry.setting(definition.key)).toBeDefined();
    }
    expect(CATALOG_CONTROL_SETTINGS.enabled.defaultValue).toBe(false);
    expect(CATALOG_CONTROL_SETTINGS.fiscalRequired.defaultValue).toBe(false);
    expect(CATALOG_CONTROL_SETTINGS.mxikPattern.schema.safeParse('[').success).toBe(false);
  });
});

const describePg = shouldRunPgTests() ? describe : describe.skip;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return */
type Json = Record<string, any>;

describePg('@mezon/cloud - catalog control routes', () => {
  let container: StartedPostgreSqlContainer;
  let adminConn: ReturnType<typeof createCloudPgPool>;
  let appConn: ReturnType<typeof createCloudPgPool>;
  let server: FastifyInstance;
  let settings: SettingsService;
  const idGen = new DeterministicUuidV7Generator();
  const orgA = idGen.nextId();
  const orgB = idGen.nextId();
  const device = idGen.nextId();
  const hlc = '000173177280000:00001:018f23a0-1234-7123-8123-123456789abc';
  const now = 1_796_000_000_000n;
  const nowMs = unixMsFromBigInt(now);
  const clock = { nowMs: (): UnixMs => nowMs };
  const password = 'Kabinet2026!';
  const actor = { id: 'test', name: 'Test' };
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const get = async (path: string, who: string | null) => {
    const res = await server.inject({
      method: 'GET',
      url: `/api/v1/catalog/control${path}`,
      headers: who ? { authorization: `Bearer ${tokens[who] ?? ''}` } : {},
    });
    return { status: res.statusCode, body: JSON.parse(res.payload) as Json };
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:18-alpine').start();
    adminConn = createCloudPgPool({ connectionString: container.getConnectionUri() });
    const appPw = 'test-catalog-app-password-123456789';
    process.env.MEZON_APP_DB_PASSWORD = appPw;
    await provisionAppRole({ pool: adminConn.pool });
    await migrateCloudDatabase(adminConn.db);
    const appUri = new URL(container.getConnectionUri());
    appUri.username = PG_APP_ROLE_NAME;
    appUri.password = appPw;
    appConn = createCloudPgPool({ connectionString: appUri.toString() });
    const hash = await argon2.hash(password);
    const tenants = new CloudTenantStore(adminConn.pool);
    for (const [org, login] of [
      [orgA, 'cat_a'],
      [orgB, 'cat_b'],
    ] as const) {
      await tenants.createOrganizationWithStoreAndOwner({
        organizationId: org,
        storeId: idGen.nextId(),
        ownerUserId: idGen.nextId(),
        loginIdentityId: idGen.nextId(),
        organizationName: `Org ${login}`,
        storeName: 'Bosh',
        storeCode: 'main',
        ownerUsername: login,
        ownerLogin: `${login}@guzar.uz`,
        passwordHash: hash,
        nowMs,
      });
    }
    await withPgTenantContext(adminConn.pool, orgA, async (_tx, c) => {
      const base = [orgA, device, hlc, now.toString()];
      const category = async (key: string, name: string, parent: string | null) => {
        ids[key] = idGen.nextId();
        await c.query(
          `INSERT INTO categories (id, organization_id, device_id, hlc, created_at_ms, updated_at_ms,
                                   name, name_search, parent_id)
           VALUES ($5, $1, $2, $3, $4, $4, $6, lower($6), $7)`,
          [...base, ids[key], name, parent],
        );
      };
      await category('food', 'Oziq-ovqat', null);
      await category('tobacco', 'Tamaki mahsulotlari', null);
      await category('cigars', 'Sigaralar', ids.tobacco);
      const add = async (
        key: string,
        name: string,
        over: {
          category?: string;
          price?: number;
          mxik?: string | null;
          packageCode?: string | null;
          vat?: number;
          deleted?: boolean;
        } = {},
      ) => {
        ids[key] = idGen.nextId();
        await c.query(
          `INSERT INTO products (id, organization_id, device_id, hlc, created_at_ms, updated_at_ms,
                                 name, name_search, unit, sale_price, category_id, mxik, package_code,
                                 vat_rate_bp, deleted_at_ms)
           VALUES ($5, $1, $2, $3, $4, $4, $6, lower($6), 'dona', $7, $8, $9, $10, $11, $12)`,
          [
            ...base,
            ids[key],
            name,
            over.price ?? 500_000,
            ids[over.category ?? 'food'],
            over.mxik ?? null,
            over.packageCode ?? null,
            over.vat ?? 1200,
            over.deleted ? now.toString() : null,
          ],
        );
      };
      const photo = async (productKey: string) => {
        await c.query(
          `INSERT INTO product_images (id, organization_id, device_id, hlc, created_at_ms, updated_at_ms,
                                       product_id, mime, data_base64, byte_size)
           VALUES ($5, $1, $2, $3, $4, $4, $6, 'image/jpeg', 'AAAA', 3)`,
          [...base, idGen.nextId(), ids[productKey]],
        );
      };
      await add('ok', 'A non', { mxik: '02202001001000001', packageCode: '1234567' });
      await photo('ok');
      await add('noPhoto', 'B sut');
      await add('noPrice', 'C tuz', { price: 0 });
      await photo('noPrice');
      await add('variantPrice', 'D futbolka', { price: 0 });
      await photo('variantPrice');
      await c.query(
        `INSERT INTO product_variants (id, organization_id, device_id, hlc, created_at_ms, updated_at_ms,
                                       product_id, name, name_search, attributes_json, sale_price)
         VALUES ($5, $1, $2, $3, $4, $4, $6, 'L', 'l', '{}', 900000)`,
        [...base, idGen.nextId(), ids.variantPrice],
      );
      await add('cigar', 'E sigara', { category: 'cigars' });
      await photo('cigar');
      await add('badFiscal', 'F choy', { mxik: '123', packageCode: 'AB', vat: 1500 });
      await photo('badFiscal');
      await add('deleted', 'G eski', { price: 0, deleted: true });
    });
    settings = new SettingsService({
      store: new CloudSettingsStore(appConn.pool, () => idGen.nextId()),
      registry: createSettingsRegistry(),
      clock,
      secretBox: null,
      cacheTtlMs: 0,
    });
    server = await buildCloudServer({
      config: loadCloudConfig({
        DATABASE_URL: appUri.toString(),
        JWT_SECRET: 'test-jwt-secret-that-is-long-enough-123456',
        NODE_ENV: 'test',
      }),
      conn: appConn,
      idGen,
      clock,
      settingsCacheTtlMs: 0,
    });
    for (const login of ['cat_a', 'cat_b']) {
      const res = await server.inject({
        method: 'POST',
        url: '/api/v1/admin/auth/login',
        payload: { login: `${login}@guzar.uz`, password },
      });
      expect(res.statusCode, res.payload).toBe(200);
      tokens[login] = (JSON.parse(res.payload) as { accessToken: string }).accessToken;
    }
  }, 180_000);

  afterAll(async () => {
    await server?.close();
    await appConn?.pool.end();
    await adminConn?.pool.end();
    await container?.stop();
  });

  it('needs a cabinet sign-in', async () => {
    expect((await get('/summary', null)).status).toBe(401);
    expect((await get('/products', null)).status).toBe(401);
  });

  it('answers "off" until the control is switched on', async () => {
    const summary = await get('/summary', 'cat_a');
    expect(summary.status).toBe(200);
    expect(summary.body).toMatchObject({ enabled: false, flaggedProducts: 0 });
    expect((await get('/products', 'cat_a')).body).toEqual({ enabled: false, total: 0, items: [] });
  });

  it('counts and lists flagged products once switched on for the organization', async () => {
    await settings.set({
      key: CATALOG_CONTROL_SETTINGS.enabled.key,
      scope: { kind: 'organization', id: orgA },
      value: true,
      actor,
    });
    const summary = await get('/summary', 'cat_a');
    expect(summary.body).toMatchObject({
      enabled: true,
      totalProducts: 6,
      flaggedProducts: 4,
      blockedProducts: 1,
    });
    expect(summary.body.byFlag).toMatchObject({
      FORBIDDEN_CATEGORY: 1,
      PHOTO_MISSING: 1,
      PRICE_MISSING: 1,
      MXIK_FORMAT: 1,
      PACKAGE_CODE_FORMAT: 1,
      VAT_RATE_NOT_ALLOWED: 1,
      MXIK_MISSING: 0,
    });

    const all = await get('/products', 'cat_a');
    expect(all.body.total).toBe(4);
    expect((all.body.items as Json[]).map((i) => i.productId)).toEqual([
      ids.noPhoto,
      ids.noPrice,
      ids.cigar,
      ids.badFiscal,
    ]);
    const blocked = await get('/products?severity=block', 'cat_a');
    expect(blocked.body.items).toEqual([
      {
        productId: ids.cigar,
        name: 'E sigara',
        sku: null,
        categoryName: 'Sigaralar',
        flags: [{ code: 'FORBIDDEN_CATEGORY', severity: 'block' }],
      },
    ]);
    const paged = await get('/products?limit=1&offset=1', 'cat_a');
    expect(paged.body.total).toBe(4);
    expect((paged.body.items as Json[]).map((i) => i.productId)).toEqual([ids.noPrice]);
    expect((await get('/products?flag=NOPE', 'cat_a')).status).toBe(400);
  });

  it('follows the settings: required fiscal fields, photo rule off', async () => {
    const org = { kind: 'organization', id: orgA } as const;
    await settings.set({
      key: CATALOG_CONTROL_SETTINGS.fiscalRequired.key,
      scope: org,
      value: true,
      actor,
    });
    await settings.set({
      key: CATALOG_CONTROL_SETTINGS.requirePhoto.key,
      scope: org,
      value: false,
      actor,
    });
    const summary = await get('/summary', 'cat_a');
    expect(summary.body.byFlag).toMatchObject({
      PHOTO_MISSING: 0,
      MXIK_MISSING: 4,
      PACKAGE_CODE_MISSING: 4,
    });
    const missing = await get('/products?flag=MXIK_MISSING', 'cat_a');
    expect((missing.body.items as Json[]).map((i) => i.productId)).toEqual([
      ids.noPhoto,
      ids.noPrice,
      ids.variantPrice,
      ids.cigar,
    ]);
  });

  it('keeps another organization out: its own switch, its own (empty) catalog', async () => {
    expect((await get('/summary', 'cat_b')).body).toMatchObject({ enabled: false });
    await settings.set({
      key: CATALOG_CONTROL_SETTINGS.enabled.key,
      scope: { kind: 'organization', id: orgB },
      value: true,
      actor,
    });
    expect((await get('/summary', 'cat_b')).body).toMatchObject({
      enabled: true,
      totalProducts: 0,
      flaggedProducts: 0,
    });
  });
});
