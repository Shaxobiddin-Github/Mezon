import { DomainError, type UnixMs, type UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export interface BusinessTypeRow {
  readonly key: string;
  readonly nameJson: string;
  readonly modulesJson: string;
  readonly requiredDocumentsJson: string;
  readonly settingsPresetJson: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export type MerchantProfileStatus = 'application' | 'approved' | 'suspended';

export interface MerchantProfileRow {
  readonly organizationId: string;
  readonly businessTypeKey: string;
  readonly status: MerchantProfileStatus;
  readonly modulesJson: string;
  readonly updatedAtMs: bigint;
}

/** A store joined with its marketplace profile; profile columns are null until first saved. */
export interface BranchRow {
  readonly storeId: string;
  readonly organizationId: string;
  readonly storeName: string;
  readonly storeIsActive: boolean;
  readonly storeCreatedAtMs: bigint;
  readonly storeUpdatedAtMs: bigint;
  readonly hasProfile: boolean;
  readonly regionId: string | null;
  readonly displayName: string | null;
  readonly address: string | null;
  readonly landmark: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly phone: string | null;
  readonly descriptionJson: string | null;
  readonly isListed: boolean | null;
  readonly temporarilyClosed: boolean | null;
  readonly hoursJson: string | null;
  readonly profileUpdatedAtMs: bigint | null;
}

export interface SaveBranchProfileParams {
  readonly organizationId: UuidV7;
  readonly storeId: UuidV7;
  readonly regionId: string | null;
  readonly displayName: string;
  readonly address: string | null;
  readonly landmark: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly phone: string | null;
  readonly descriptionJson: string | null;
  readonly isListed: boolean;
  readonly temporarilyClosed: boolean;
  readonly nowMs: UnixMs;
}

interface BranchSqlRow {
  store_id: string;
  organization_id: string;
  store_name: string;
  store_is_active: boolean;
  store_created_at_ms: string;
  store_updated_at_ms: string;
  profile_id: string | null;
  region_id: string | null;
  display_name: string | null;
  address: string | null;
  landmark: string | null;
  lat: number | null;
  lon: number | null;
  phone: string | null;
  description_json: string | null;
  is_listed: boolean | null;
  temporarily_closed: boolean | null;
  hours_json: string | null;
  profile_updated_at_ms: string | null;
}

const BRANCH_SELECT = `
  SELECT s.id AS store_id, s.organization_id, s.name AS store_name, s.is_active AS store_is_active,
         s.created_at_ms AS store_created_at_ms, s.updated_at_ms AS store_updated_at_ms,
         b.id AS profile_id, b.region_id, b.display_name, b.address, b.landmark, b.lat, b.lon,
         b.phone, b.description_json, b.is_listed, b.temporarily_closed, b.hours_json,
         b.updated_at_ms AS profile_updated_at_ms
    FROM cloud_stores s
    LEFT JOIN branch_profiles b ON b.organization_id = s.organization_id AND b.store_id = s.id
   WHERE s.organization_id = $1`;

function toBranchRow(r: BranchSqlRow): BranchRow {
  return {
    storeId: r.store_id,
    organizationId: r.organization_id,
    storeName: r.store_name,
    storeIsActive: r.store_is_active,
    storeCreatedAtMs: BigInt(r.store_created_at_ms),
    storeUpdatedAtMs: BigInt(r.store_updated_at_ms),
    hasProfile: r.profile_id !== null,
    regionId: r.region_id,
    displayName: r.display_name,
    address: r.address,
    landmark: r.landmark,
    lat: r.lat,
    lon: r.lon,
    phone: r.phone,
    descriptionJson: r.description_json,
    isListed: r.is_listed,
    temporarilyClosed: r.temporarily_closed,
    hoursJson: r.hours_json,
    profileUpdatedAtMs: r.profile_updated_at_ms === null ? null : BigInt(r.profile_updated_at_ms),
  };
}

async function readBranch(
  client: pg.PoolClient,
  organizationId: UuidV7,
  storeId: UuidV7,
): Promise<BranchRow | null> {
  const res = await client.query<BranchSqlRow>(`${BRANCH_SELECT} AND s.id = $2`, [
    organizationId,
    storeId,
  ]);
  return res.rows[0] ? toBranchRow(res.rows[0]) : null;
}

interface BusinessTypeSqlRow {
  key: string;
  name_json: string;
  modules_json: string;
  required_documents_json: string;
  settings_preset_json: string;
  sort_order: number;
  is_active: boolean;
}

const BUSINESS_TYPE_COLUMNS = `key, name_json, modules_json, required_documents_json,
       settings_preset_json, sort_order, is_active`;

function toBusinessTypeRow(r: BusinessTypeSqlRow): BusinessTypeRow {
  return {
    key: r.key,
    nameJson: r.name_json,
    modulesJson: r.modules_json,
    requiredDocumentsJson: r.required_documents_json,
    settingsPresetJson: r.settings_preset_json,
    sortOrder: r.sort_order,
    isActive: r.is_active,
  };
}

/**
 * Phase 0 business core storage: business types (platform data, read-only here), the
 * organization's merchant profile, and the marketplace profile of each store. Everything that
 * belongs to an organization runs under `withPgTenantContext` (RLS).
 */
export class CloudBusinessStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async listBusinessTypes(onlyActive: boolean): Promise<BusinessTypeRow[]> {
    const res = await this.pool.query<BusinessTypeSqlRow>(
      `SELECT ${BUSINESS_TYPE_COLUMNS}
         FROM business_types WHERE ($1::boolean = false OR is_active)
        ORDER BY sort_order, created_at_ms, key`,
      [onlyActive],
    );
    return res.rows.map(toBusinessTypeRow);
  }

  /**
   * Stage 10: creates or changes a business type by its key. Needs a pool whose role may write
   * the table (the platform panel's `mezon_platform`); the cabinet's role only reads it.
   */
  async saveBusinessType(params: {
    readonly key: string;
    readonly nameJson: string;
    readonly modulesJson: string;
    readonly requiredDocumentsJson: string;
    readonly settingsPresetJson: string;
    readonly sortOrder: number;
    readonly isActive: boolean;
    readonly nowMs: UnixMs;
  }): Promise<{ row: BusinessTypeRow; created: boolean }> {
    const res = await this.pool.query<BusinessTypeSqlRow & { created: boolean }>(
      `INSERT INTO business_types (id, created_at_ms, updated_at_ms, key, name_json, modules_json,
              required_documents_json, settings_preset_json, sort_order, is_active)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (key) DO UPDATE SET
              name_json = EXCLUDED.name_json, modules_json = EXCLUDED.modules_json,
              required_documents_json = EXCLUDED.required_documents_json,
              settings_preset_json = EXCLUDED.settings_preset_json,
              sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active,
              updated_at_ms = EXCLUDED.updated_at_ms
       RETURNING ${BUSINESS_TYPE_COLUMNS}, (xmax = 0) AS created`,
      [
        this.nextId(),
        params.nowMs,
        params.key,
        params.nameJson,
        params.modulesJson,
        params.requiredDocumentsJson,
        params.settingsPresetJson,
        params.sortOrder,
        params.isActive,
      ],
    );
    const row = res.rows[0];
    return { row: toBusinessTypeRow(row), created: row.created };
  }

  async regionExists(regionId: string): Promise<boolean> {
    const res = await this.pool.query('SELECT 1 FROM platform_regions WHERE id = $1::uuid', [
      regionId,
    ]);
    return res.rows.length > 0;
  }

  async getMerchantProfile(organizationId: UuidV7): Promise<MerchantProfileRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readMerchantProfile(client, organizationId),
    );
  }

  /**
   * Creates the profile or changes its type and modules. `statusIfNew` is used only on the
   * first save; an existing profile keeps its status (only the platform changes it).
   */
  async saveMerchantProfile(params: {
    readonly organizationId: UuidV7;
    readonly businessTypeKey: string;
    readonly modulesJson: string;
    readonly statusIfNew: MerchantProfileStatus;
    readonly nowMs: UnixMs;
  }): Promise<MerchantProfileRow> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      await client.query(
        `INSERT INTO merchant_profiles (id, organization_id, created_at_ms, updated_at_ms,
                business_type_key, status, modules_json)
         VALUES ($1, $2, $3, $3, $4, $5, $6)
         ON CONFLICT (organization_id) DO UPDATE
            SET business_type_key = EXCLUDED.business_type_key,
                modules_json = EXCLUDED.modules_json,
                updated_at_ms = EXCLUDED.updated_at_ms`,
        [
          this.nextId(),
          params.organizationId,
          params.nowMs,
          params.businessTypeKey,
          params.statusIfNew,
          params.modulesJson,
        ],
      );
      const saved = await readMerchantProfile(client, params.organizationId);
      if (!saved) throw new Error('merchant profile not saved');
      return saved;
    });
  }

  async listBranches(organizationId: UuidV7): Promise<BranchRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<BranchSqlRow>(
        `${BRANCH_SELECT} ORDER BY s.created_at_ms, s.id`,
        [organizationId],
      );
      return res.rows.map(toBranchRow);
    });
  }

  async getBranch(organizationId: UuidV7, storeId: UuidV7): Promise<BranchRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readBranch(client, organizationId, storeId),
    );
  }

  /** Saves everything except working hours. The store itself (kassa side) is not changed. */
  async saveBranchProfile(params: SaveBranchProfileParams): Promise<BranchRow> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      await ensureStore(client, params.organizationId, params.storeId);
      await client.query(
        `INSERT INTO branch_profiles (id, organization_id, created_at_ms, updated_at_ms, store_id,
                region_id, display_name, address, landmark, lat, lon, phone, description_json,
                is_listed, temporarily_closed)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (organization_id, store_id) DO UPDATE
            SET region_id = EXCLUDED.region_id, display_name = EXCLUDED.display_name,
                address = EXCLUDED.address, landmark = EXCLUDED.landmark, lat = EXCLUDED.lat,
                lon = EXCLUDED.lon, phone = EXCLUDED.phone,
                description_json = EXCLUDED.description_json, is_listed = EXCLUDED.is_listed,
                temporarily_closed = EXCLUDED.temporarily_closed,
                updated_at_ms = EXCLUDED.updated_at_ms`,
        [
          this.nextId(),
          params.organizationId,
          params.nowMs,
          params.storeId,
          params.regionId,
          params.displayName,
          params.address,
          params.landmark,
          params.lat,
          params.lon,
          params.phone,
          params.descriptionJson,
          params.isListed,
          params.temporarilyClosed,
        ],
      );
      const saved = await readBranch(client, params.organizationId, params.storeId);
      if (!saved) throw new Error('branch profile not saved');
      return saved;
    });
  }

  /** Replaces the whole schedule in one write, so a reader never sees half of it. */
  async saveBranchHours(params: {
    readonly organizationId: UuidV7;
    readonly storeId: UuidV7;
    readonly hoursJson: string;
    readonly nowMs: UnixMs;
  }): Promise<BranchRow> {
    return withPgTenantContext(this.pool, params.organizationId, async (_tx, client) => {
      const store = await ensureStore(client, params.organizationId, params.storeId);
      await client.query(
        `INSERT INTO branch_profiles (id, organization_id, created_at_ms, updated_at_ms, store_id,
                display_name, hours_json, hours_updated_at_ms)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $3)
         ON CONFLICT (organization_id, store_id) DO UPDATE
            SET hours_json = EXCLUDED.hours_json,
                hours_updated_at_ms = EXCLUDED.hours_updated_at_ms,
                updated_at_ms = EXCLUDED.updated_at_ms`,
        [
          this.nextId(),
          params.organizationId,
          params.nowMs,
          params.storeId,
          store.name,
          params.hoursJson,
        ],
      );
      const saved = await readBranch(client, params.organizationId, params.storeId);
      if (!saved) throw new Error('branch hours not saved');
      return saved;
    });
  }
}

async function ensureStore(
  client: pg.PoolClient,
  organizationId: UuidV7,
  storeId: UuidV7,
): Promise<{ name: string }> {
  const res = await client.query<{ name: string }>(
    'SELECT name FROM cloud_stores WHERE organization_id = $1 AND id = $2',
    [organizationId, storeId],
  );
  const row = res.rows[0];
  if (!row) throw new DomainError('STORE_NOT_FOUND', 'Store not found');
  return row;
}

async function readMerchantProfile(
  client: pg.PoolClient,
  organizationId: UuidV7,
): Promise<MerchantProfileRow | null> {
  const res = await client.query<{
    organization_id: string;
    business_type_key: string;
    status: MerchantProfileStatus;
    modules_json: string;
    updated_at_ms: string;
  }>(
    `SELECT organization_id, business_type_key, status, modules_json, updated_at_ms
       FROM merchant_profiles WHERE organization_id = $1`,
    [organizationId],
  );
  const r = res.rows[0];
  return r
    ? {
        organizationId: r.organization_id,
        businessTypeKey: r.business_type_key,
        status: r.status,
        modulesJson: r.modules_json,
        updatedAtMs: BigInt(r.updated_at_ms),
      }
    : null;
}
