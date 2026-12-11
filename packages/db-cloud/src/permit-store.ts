import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export interface TradePermitRow {
  readonly id: string;
  readonly kind: string;
  readonly number: string;
  readonly issuedBy: string | null;
  /** Null = every branch. */
  readonly storeId: string | null;
  readonly validFromMs: bigint;
  readonly validUntilMs: bigint | null;
  readonly note: string | null;
  readonly isRevoked: boolean;
  readonly createdAtMs: bigint;
}

/** Whether a permit is in force at `nowMs` for the branch. */
export function permitInForce(p: TradePermitRow, storeId: string, nowMs: bigint): boolean {
  return (
    !p.isRevoked &&
    (p.storeId === null || p.storeId === storeId) &&
    p.validFromMs <= nowMs &&
    (p.validUntilMs === null || p.validUntilMs > nowMs)
  );
}

/** Stage 8: the merchant's trade permits register (RLS, tenant context). */
export class CloudPermitStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async list(organizationId: UuidV7): Promise<TradePermitRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readPermits(client, organizationId),
    );
  }

  /** Licence kinds with a permit in force for the branch now. */
  async kindsInForce(organizationId: UuidV7, storeId: string, nowMs: bigint): Promise<Set<string>> {
    const rows = await this.list(organizationId);
    return new Set(rows.filter((p) => permitInForce(p, storeId, nowMs)).map((p) => p.kind));
  }

  /** Licence kinds named on the merchant's live products, with how many products each. */
  async productKinds(organizationId: UuidV7): Promise<{ kind: string; products: number }[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<{ kind: string; n: string }>(
        `SELECT psr.licence_kind AS kind, COUNT(*)::text AS n
           FROM product_sale_rules psr
           JOIN products p ON p.organization_id = psr.organization_id AND p.id = psr.product_id
          WHERE psr.organization_id = $1 AND psr.deleted_at_ms IS NULL
            AND p.deleted_at_ms IS NULL AND psr.licence_kind IS NOT NULL
          GROUP BY psr.licence_kind ORDER BY psr.licence_kind`,
        [organizationId],
      );
      return res.rows.map((r) => ({ kind: r.kind, products: Number(r.n) }));
    });
  }

  /** Creates (id null) or updates a permit; null when the id is not this organization's. */
  async save(p: {
    readonly organizationId: UuidV7;
    readonly id: string | null;
    readonly kind: string;
    readonly number: string;
    readonly issuedBy: string | null;
    readonly storeId: string | null;
    readonly validFromMs: bigint;
    readonly validUntilMs: bigint | null;
    readonly note: string | null;
    readonly isRevoked: boolean;
    readonly nowMs: UnixMs;
  }): Promise<TradePermitRow | null> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const values = [
        p.kind,
        p.number,
        p.issuedBy,
        p.storeId,
        p.validFromMs.toString(),
        p.validUntilMs === null ? null : p.validUntilMs.toString(),
        p.note,
        p.isRevoked,
        p.nowMs,
      ];
      let id = p.id;
      if (id === null) {
        id = this.nextId();
        await client.query(
          `INSERT INTO cloud_trade_permits (id, organization_id, created_at_ms, updated_at_ms, kind,
                  number, issued_by, store_id, valid_from_ms, valid_until_ms, note, is_revoked)
           VALUES ($10, $11, $9, $9, $1, $2, $3, $4, $5, $6, $7, $8)`,
          [...values, id, p.organizationId],
        );
      } else {
        const res = await client.query(
          `UPDATE cloud_trade_permits SET kind = $1, number = $2, issued_by = $3, store_id = $4,
                  valid_from_ms = $5, valid_until_ms = $6, note = $7, is_revoked = $8,
                  updated_at_ms = $9
            WHERE organization_id = $11 AND id = $10`,
          [...values, id, p.organizationId],
        );
        if (res.rowCount === 0) return null;
      }
      return (await readPermits(client, p.organizationId)).find((r) => r.id === id) ?? null;
    });
  }
}

async function readPermits(
  client: pg.PoolClient,
  organizationId: UuidV7,
): Promise<TradePermitRow[]> {
  const res = await client.query<{
    id: string;
    kind: string;
    number: string;
    issued_by: string | null;
    store_id: string | null;
    valid_from_ms: string;
    valid_until_ms: string | null;
    note: string | null;
    is_revoked: boolean;
    created_at_ms: string;
  }>(
    `SELECT id, kind, number, issued_by, store_id, valid_from_ms, valid_until_ms, note, is_revoked,
            created_at_ms
       FROM cloud_trade_permits WHERE organization_id = $1
      ORDER BY kind, valid_until_ms NULLS LAST, created_at_ms`,
    [organizationId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    number: r.number,
    issuedBy: r.issued_by,
    storeId: r.store_id,
    validFromMs: BigInt(r.valid_from_ms),
    validUntilMs: r.valid_until_ms === null ? null : BigInt(r.valid_until_ms),
    note: r.note,
    isRevoked: r.is_revoked,
    createdAtMs: BigInt(r.created_at_ms),
  }));
}
