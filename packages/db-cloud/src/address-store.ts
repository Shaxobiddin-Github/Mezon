import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgAccountContext } from './connection.js';

export interface CustomerAddressRow {
  readonly id: string;
  readonly accountId: string;
  readonly label: string | null;
  readonly regionId: string | null;
  readonly addressText: string;
  readonly landmarkId: string | null;
  readonly landmarkText: string | null;
  readonly entrance: string | null;
  readonly floor: string | null;
  readonly apartment: string | null;
  readonly courierNote: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly isDefault: boolean;
  readonly lastUsedAtMs: bigint | null;
  readonly createdAtMs: bigint;
  readonly updatedAtMs: bigint;
}

/** Everything a customer may write into an address. */
export interface CustomerAddressFields {
  readonly label: string | null;
  readonly regionId: string | null;
  readonly addressText: string;
  readonly landmarkId: string | null;
  readonly landmarkText: string | null;
  readonly entrance: string | null;
  readonly floor: string | null;
  readonly apartment: string | null;
  readonly courierNote: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
}

export type LandmarkStatus = 'active' | 'proposed' | 'hidden';

export interface LandmarkRow {
  readonly id: string;
  readonly regionId: string;
  readonly nameJson: string;
  readonly aliasesJson: string;
  readonly searchText: string;
  readonly kind: string;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly status: LandmarkStatus;
  readonly createdByAccountId: string | null;
  readonly createdAtMs: bigint;
  readonly updatedAtMs: bigint;
}

export interface LandmarkFields {
  readonly regionId: string;
  readonly nameJson: string;
  readonly aliasesJson: string;
  readonly searchText: string;
  readonly kind: string;
  readonly lat: number | null;
  readonly lon: number | null;
}

/**
 * What the address service needs from storage. The API depends on this interface, so its rules
 * are tested without a database.
 */
export interface AddressStore {
  regionExists(regionId: string): Promise<boolean>;
  listAddresses(accountId: UuidV7): Promise<CustomerAddressRow[]>;
  getAddress(accountId: UuidV7, addressId: string): Promise<CustomerAddressRow | null>;
  createAddress(params: {
    readonly accountId: UuidV7;
    readonly fields: CustomerAddressFields;
    readonly makeDefault: boolean;
    readonly nowMs: UnixMs;
  }): Promise<CustomerAddressRow>;
  updateAddress(params: {
    readonly accountId: UuidV7;
    readonly addressId: string;
    readonly fields: CustomerAddressFields;
    readonly nowMs: UnixMs;
  }): Promise<CustomerAddressRow | null>;
  setDefaultAddress(
    accountId: UuidV7,
    addressId: string,
    nowMs: UnixMs,
  ): Promise<CustomerAddressRow | null>;
  /** Archives the address; when it was the default, the most recently used one takes over. */
  archiveAddress(accountId: UuidV7, addressId: string, nowMs: UnixMs): Promise<boolean>;
  /**
   * Active landmarks of a region, of the regions below it and of the regions above it, whose
   * folded text contains every token. Candidates only: ranking is done by the caller.
   */
  findLandmarkCandidates(params: {
    readonly regionId: string;
    readonly tokens: readonly string[];
    readonly limit: number;
  }): Promise<LandmarkRow[]>;
  getLandmark(landmarkId: string): Promise<LandmarkRow | null>;
  listLandmarks(params: {
    readonly regionId: string;
    readonly status: LandmarkStatus | null;
    readonly limit: number;
    readonly offset: number;
  }): Promise<LandmarkRow[]>;
  createLandmark(params: {
    readonly fields: LandmarkFields;
    readonly status: LandmarkStatus;
    readonly createdByAccountId: string;
    readonly nowMs: UnixMs;
  }): Promise<LandmarkRow>;
  updateLandmark(params: {
    readonly landmarkId: string;
    readonly fields: LandmarkFields;
    readonly status: LandmarkStatus;
    readonly reviewedByAccountId: string;
    readonly nowMs: UnixMs;
  }): Promise<LandmarkRow | null>;
  countProposedBy(accountId: string, sinceMs: UnixMs): Promise<number>;
}

interface AddressSqlRow {
  id: string;
  account_id: string;
  label: string | null;
  region_id: string | null;
  address_text: string;
  landmark_id: string | null;
  landmark_text: string | null;
  entrance: string | null;
  floor: string | null;
  apartment: string | null;
  courier_note: string | null;
  lat: number | null;
  lon: number | null;
  is_default: boolean;
  last_used_at_ms: string | null;
  created_at_ms: string;
  updated_at_ms: string;
}

const ADDRESS_COLUMNS = `id, account_id, label, region_id, address_text, landmark_id, landmark_text,
  entrance, floor, apartment, courier_note, lat, lon, is_default, last_used_at_ms, created_at_ms,
  updated_at_ms`;

function toAddressRow(r: AddressSqlRow): CustomerAddressRow {
  return {
    id: r.id,
    accountId: r.account_id,
    label: r.label,
    regionId: r.region_id,
    addressText: r.address_text,
    landmarkId: r.landmark_id,
    landmarkText: r.landmark_text,
    entrance: r.entrance,
    floor: r.floor,
    apartment: r.apartment,
    courierNote: r.courier_note,
    lat: r.lat,
    lon: r.lon,
    isDefault: r.is_default,
    lastUsedAtMs: r.last_used_at_ms === null ? null : BigInt(r.last_used_at_ms),
    createdAtMs: BigInt(r.created_at_ms),
    updatedAtMs: BigInt(r.updated_at_ms),
  };
}

interface LandmarkSqlRow {
  id: string;
  region_id: string;
  name_json: string;
  aliases_json: string;
  search_text: string;
  kind: string;
  lat: number | null;
  lon: number | null;
  status: LandmarkStatus;
  created_by_account_id: string | null;
  created_at_ms: string;
  updated_at_ms: string;
}

const LANDMARK_COLUMNS = `id, region_id, name_json, aliases_json, search_text, kind, lat, lon, status,
  created_by_account_id, created_at_ms, updated_at_ms`;

function toLandmarkRow(r: LandmarkSqlRow): LandmarkRow {
  return {
    id: r.id,
    regionId: r.region_id,
    nameJson: r.name_json,
    aliasesJson: r.aliases_json,
    searchText: r.search_text,
    kind: r.kind,
    lat: r.lat,
    lon: r.lon,
    status: r.status,
    createdByAccountId: r.created_by_account_id,
    createdAtMs: BigInt(r.created_at_ms),
    updatedAtMs: BigInt(r.updated_at_ms),
  };
}

async function readAddress(
  client: pg.PoolClient,
  accountId: UuidV7,
  addressId: string,
): Promise<CustomerAddressRow | null> {
  const res = await client.query<AddressSqlRow>(
    `SELECT ${ADDRESS_COLUMNS} FROM customer_addresses
      WHERE account_id = $1 AND id = $2::uuid AND archived_at_ms IS NULL`,
    [accountId, addressId],
  );
  return res.rows[0] ? toAddressRow(res.rows[0]) : null;
}

function fieldValues(f: CustomerAddressFields): unknown[] {
  return [
    f.label,
    f.regionId,
    f.addressText,
    f.landmarkId,
    f.landmarkText,
    f.entrance,
    f.floor,
    f.apartment,
    f.courierNote,
    f.lat,
    f.lon,
  ];
}

/**
 * Storage of customer addresses (per account, under `withPgAccountContext`) and of the shared
 * landmark list (platform data, guarded by the API).
 */
export class CloudAddressStore implements AddressStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async regionExists(regionId: string): Promise<boolean> {
    const res = await this.pool.query('SELECT 1 FROM platform_regions WHERE id = $1::uuid', [
      regionId,
    ]);
    return res.rows.length > 0;
  }

  async listAddresses(accountId: UuidV7): Promise<CustomerAddressRow[]> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const res = await client.query<AddressSqlRow>(
        `SELECT ${ADDRESS_COLUMNS} FROM customer_addresses
          WHERE account_id = $1 AND archived_at_ms IS NULL
          ORDER BY is_default DESC, coalesce(last_used_at_ms, created_at_ms) DESC, id`,
        [accountId],
      );
      return res.rows.map(toAddressRow);
    });
  }

  async getAddress(accountId: UuidV7, addressId: string): Promise<CustomerAddressRow | null> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) =>
      readAddress(client, accountId, addressId),
    );
  }

  async createAddress(params: {
    readonly accountId: UuidV7;
    readonly fields: CustomerAddressFields;
    readonly makeDefault: boolean;
    readonly nowMs: UnixMs;
  }): Promise<CustomerAddressRow> {
    const id = this.nextId();
    return withPgAccountContext(this.pool, params.accountId, async (_tx, client) => {
      const existing = await client.query(
        `SELECT 1 FROM customer_addresses WHERE account_id = $1 AND archived_at_ms IS NULL LIMIT 1`,
        [params.accountId],
      );
      // The first address is the default one: there is nothing else to choose from.
      const makeDefault = params.makeDefault || existing.rows.length === 0;
      if (makeDefault) {
        await clearDefault(client, params.accountId, params.nowMs);
      }
      await client.query(
        `INSERT INTO customer_addresses (id, created_at_ms, updated_at_ms, account_id, label,
                region_id, address_text, landmark_id, landmark_text, entrance, floor, apartment,
                courier_note, lat, lon, is_default)
         VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
        [id, params.nowMs, params.accountId, ...fieldValues(params.fields), makeDefault],
      );
      const saved = await readAddress(client, params.accountId, id);
      if (!saved) throw new Error('customer address not saved');
      return saved;
    });
  }

  async updateAddress(params: {
    readonly accountId: UuidV7;
    readonly addressId: string;
    readonly fields: CustomerAddressFields;
    readonly nowMs: UnixMs;
  }): Promise<CustomerAddressRow | null> {
    return withPgAccountContext(this.pool, params.accountId, async (_tx, client) => {
      await client.query(
        `UPDATE customer_addresses
            SET label = $3, region_id = $4, address_text = $5, landmark_id = $6,
                landmark_text = $7, entrance = $8, floor = $9, apartment = $10,
                courier_note = $11, lat = $12, lon = $13, updated_at_ms = $14
          WHERE account_id = $1 AND id = $2::uuid AND archived_at_ms IS NULL`,
        [params.accountId, params.addressId, ...fieldValues(params.fields), params.nowMs],
      );
      return readAddress(client, params.accountId, params.addressId);
    });
  }

  async setDefaultAddress(
    accountId: UuidV7,
    addressId: string,
    nowMs: UnixMs,
  ): Promise<CustomerAddressRow | null> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const current = await readAddress(client, accountId, addressId);
      if (!current) return null;
      if (current.isDefault) return current;
      await clearDefault(client, accountId, nowMs);
      await client.query(
        `UPDATE customer_addresses SET is_default = true, updated_at_ms = $3
          WHERE account_id = $1 AND id = $2::uuid`,
        [accountId, addressId, nowMs],
      );
      return readAddress(client, accountId, addressId);
    });
  }

  async archiveAddress(accountId: UuidV7, addressId: string, nowMs: UnixMs): Promise<boolean> {
    return withPgAccountContext(this.pool, accountId, async (_tx, client) => {
      const current = await readAddress(client, accountId, addressId);
      if (!current) return false;
      await client.query(
        `UPDATE customer_addresses
            SET archived_at_ms = $3, is_default = false, updated_at_ms = $3
          WHERE account_id = $1 AND id = $2::uuid`,
        [accountId, addressId, nowMs],
      );
      if (current.isDefault) {
        await client.query(
          `UPDATE customer_addresses SET is_default = true, updated_at_ms = $2
            WHERE id = (SELECT id FROM customer_addresses
                         WHERE account_id = $1 AND archived_at_ms IS NULL
                         ORDER BY coalesce(last_used_at_ms, created_at_ms) DESC, id LIMIT 1)`,
          [accountId, nowMs],
        );
      }
      return true;
    });
  }

  async findLandmarkCandidates(params: {
    readonly regionId: string;
    readonly tokens: readonly string[];
    readonly limit: number;
  }): Promise<LandmarkRow[]> {
    // Tokens are folded to [a-z0-9] by the caller, so they carry no LIKE wildcard.
    const patterns = params.tokens.map((t) => `%${t.replace(/[^a-z0-9]/g, '')}%`);
    const res = await this.pool.query<LandmarkSqlRow>(
      `WITH RECURSIVE below AS (
         SELECT id, parent_id FROM platform_regions WHERE id = $1::uuid
         UNION ALL
         SELECT r.id, r.parent_id FROM platform_regions r JOIN below b ON r.parent_id = b.id
       ), above AS (
         SELECT id, parent_id FROM platform_regions WHERE id = $1::uuid
         UNION ALL
         SELECT r.id, r.parent_id FROM platform_regions r JOIN above a ON r.id = a.parent_id
       )
       SELECT ${LANDMARK_COLUMNS} FROM region_landmarks
        WHERE status = 'active'
          AND region_id IN (SELECT id FROM below UNION SELECT id FROM above)
          AND search_text LIKE ALL ($2::text[])
        ORDER BY length(search_text), id
        LIMIT $3`,
      [params.regionId, patterns, params.limit],
    );
    return res.rows.map(toLandmarkRow);
  }

  async getLandmark(landmarkId: string): Promise<LandmarkRow | null> {
    const res = await this.pool.query<LandmarkSqlRow>(
      `SELECT ${LANDMARK_COLUMNS} FROM region_landmarks WHERE id = $1::uuid`,
      [landmarkId],
    );
    return res.rows[0] ? toLandmarkRow(res.rows[0]) : null;
  }

  async listLandmarks(params: {
    readonly regionId: string;
    readonly status: LandmarkStatus | null;
    readonly limit: number;
    readonly offset: number;
  }): Promise<LandmarkRow[]> {
    const res = await this.pool.query<LandmarkSqlRow>(
      `SELECT ${LANDMARK_COLUMNS} FROM region_landmarks
        WHERE region_id = $1::uuid AND ($2::text IS NULL OR status = $2)
        ORDER BY created_at_ms DESC, id LIMIT $3 OFFSET $4`,
      [params.regionId, params.status, params.limit, params.offset],
    );
    return res.rows.map(toLandmarkRow);
  }

  async createLandmark(params: {
    readonly fields: LandmarkFields;
    readonly status: LandmarkStatus;
    readonly createdByAccountId: string;
    readonly nowMs: UnixMs;
  }): Promise<LandmarkRow> {
    const f = params.fields;
    const res = await this.pool.query<LandmarkSqlRow>(
      `INSERT INTO region_landmarks (id, created_at_ms, updated_at_ms, region_id, name_json,
              aliases_json, search_text, kind, lat, lon, status, created_by_account_id)
       VALUES ($1, $2, $2, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11::uuid)
       RETURNING ${LANDMARK_COLUMNS}`,
      [
        this.nextId(),
        params.nowMs,
        f.regionId,
        f.nameJson,
        f.aliasesJson,
        f.searchText,
        f.kind,
        f.lat,
        f.lon,
        params.status,
        params.createdByAccountId,
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('landmark not saved');
    return toLandmarkRow(row);
  }

  async updateLandmark(params: {
    readonly landmarkId: string;
    readonly fields: LandmarkFields;
    readonly status: LandmarkStatus;
    readonly reviewedByAccountId: string;
    readonly nowMs: UnixMs;
  }): Promise<LandmarkRow | null> {
    const f = params.fields;
    const res = await this.pool.query<LandmarkSqlRow>(
      `UPDATE region_landmarks
          SET region_id = $2::uuid, name_json = $3, aliases_json = $4, search_text = $5,
              kind = $6, lat = $7, lon = $8, status = $9, reviewed_by_account_id = $10::uuid,
              reviewed_at_ms = $11, updated_at_ms = $11
        WHERE id = $1::uuid
        RETURNING ${LANDMARK_COLUMNS}`,
      [
        params.landmarkId,
        f.regionId,
        f.nameJson,
        f.aliasesJson,
        f.searchText,
        f.kind,
        f.lat,
        f.lon,
        params.status,
        params.reviewedByAccountId,
        params.nowMs,
      ],
    );
    return res.rows[0] ? toLandmarkRow(res.rows[0]) : null;
  }

  async countProposedBy(accountId: string, sinceMs: UnixMs): Promise<number> {
    const res = await this.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM region_landmarks
        WHERE created_by_account_id = $1::uuid AND created_at_ms >= $2`,
      [accountId, sinceMs],
    );
    return Number(res.rows[0]?.n ?? 0);
  }
}

async function clearDefault(
  client: pg.PoolClient,
  accountId: UuidV7,
  nowMs: UnixMs,
): Promise<void> {
  await client.query(
    `UPDATE customer_addresses SET is_default = false, updated_at_ms = $2
      WHERE account_id = $1 AND is_default AND archived_at_ms IS NULL`,
    [accountId, nowMs],
  );
}
