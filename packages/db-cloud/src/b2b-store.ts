import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export interface B2bCredit {
  /** The customer's credit limit (tiyin); null = no credit. */
  readonly limitTiyin: bigint | null;
  /** Debt on the kassa ledger now. */
  readonly debtTiyin: bigint;
  /** Part of the debt past its due date (oldest debts are paid first). */
  readonly overdueTiyin: bigint;
  /** Online credit orders not yet handed over (not on the ledger yet). */
  readonly openOrdersTiyin: bigint;
}

export interface B2bBuyerRow {
  readonly id: string;
  readonly customerId: string;
  readonly customerName: string;
  readonly customerPhone: string | null;
  readonly companyName: string;
  readonly tin: string | null;
  readonly discountBp: number;
  readonly creditAllowed: boolean;
  readonly isActive: boolean;
  readonly note: string | null;
  readonly credit: B2bCredit;
}

export interface B2bCustomerPick {
  readonly id: string;
  readonly fullName: string;
  readonly phone: string | null;
  readonly creditLimitTiyin: bigint | null;
}

/** Credit the buyer may still use for an online order (never below zero). */
export function creditLeft(c: B2bCredit): bigint {
  if (c.limitTiyin === null) return 0n;
  const left = c.limitTiyin - c.debtTiyin - c.openOrdersTiyin;
  return left > 0n ? left : 0n;
}

/** Stage 9 storage: approved wholesale buyers over the synced kassa customers (RLS). */
export class CloudB2bStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async list(organizationId: UuidV7, nowMs: UnixMs): Promise<B2bBuyerRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) =>
      readBuyers(client, organizationId, nowMs, null),
    );
  }

  /** The active buyer behind a link token, with its credit now; null if none. */
  async findByToken(
    organizationId: UuidV7,
    accessTokenHash: string,
    nowMs: UnixMs,
  ): Promise<B2bBuyerRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const rows = await readBuyers(client, organizationId, nowMs, accessTokenHash);
      return rows.find((r) => r.isActive) ?? null;
    });
  }

  /** Kassa customers to pick a buyer from (active, by name or phone). */
  async searchCustomers(organizationId: UuidV7, query: string): Promise<B2bCustomerPick[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const q = query.trim().toLowerCase();
      const res = await client.query<{
        id: string;
        full_name: string;
        phone_normalized: string | null;
        credit_limit: string | null;
      }>(
        `SELECT id, full_name, phone_normalized, credit_limit FROM customers
          WHERE organization_id = $1 AND deleted_at_ms IS NULL AND is_active
            AND ($2 = '' OR name_search LIKE '%' || $2 || '%' OR phone_digits LIKE '%' || $3 || '%')
          ORDER BY name_search LIMIT 50`,
        [organizationId, q, q.replace(/\D/g, '') || '-'],
      );
      return res.rows.map((r) => ({
        id: r.id,
        fullName: r.full_name,
        phone: r.phone_normalized,
        creditLimitTiyin: r.credit_limit === null ? null : BigInt(r.credit_limit),
      }));
    });
  }

  /**
   * Creates (id null; needs `accessTokenHash`) or updates a buyer. A new `accessTokenHash`
   * replaces the link (the old one stops working). Null when the customer or the id is not found.
   */
  async save(p: {
    readonly organizationId: UuidV7;
    readonly id: string | null;
    readonly customerId: string;
    readonly companyName: string;
    readonly tin: string | null;
    readonly discountBp: number;
    readonly creditAllowed: boolean;
    readonly isActive: boolean;
    readonly note: string | null;
    readonly accessTokenHash: string | null;
    readonly nowMs: UnixMs;
  }): Promise<B2bBuyerRow | null> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const customer = await client.query(
        'SELECT 1 FROM customers WHERE organization_id = $1 AND id::text = $2 AND deleted_at_ms IS NULL',
        [p.organizationId, p.customerId],
      );
      if (customer.rowCount === 0) return null;
      let id = p.id;
      if (id === null) {
        if (p.accessTokenHash === null) throw new Error('a new buyer needs a link token');
        id = this.nextId();
        await client.query(
          `INSERT INTO cloud_b2b_buyers (id, organization_id, created_at_ms, updated_at_ms,
                  customer_id, company_name, tin, discount_bp, credit_allowed, access_token_hash,
                  is_active, note)
           VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (organization_id, customer_id) DO UPDATE
              SET company_name = EXCLUDED.company_name, tin = EXCLUDED.tin,
                  discount_bp = EXCLUDED.discount_bp, credit_allowed = EXCLUDED.credit_allowed,
                  access_token_hash = EXCLUDED.access_token_hash, is_active = EXCLUDED.is_active,
                  note = EXCLUDED.note, updated_at_ms = EXCLUDED.updated_at_ms`,
          [
            id,
            p.organizationId,
            p.nowMs,
            p.customerId,
            p.companyName,
            p.tin,
            p.discountBp,
            p.creditAllowed,
            p.accessTokenHash,
            p.isActive,
            p.note,
          ],
        );
        const real = await client.query<{ id: string }>(
          'SELECT id FROM cloud_b2b_buyers WHERE organization_id = $1 AND customer_id = $2',
          [p.organizationId, p.customerId],
        );
        id = real.rows[0]?.id ?? id;
      } else {
        const res = await client.query(
          `UPDATE cloud_b2b_buyers SET customer_id = $3, company_name = $4, tin = $5,
                  discount_bp = $6, credit_allowed = $7, is_active = $8, note = $9,
                  access_token_hash = COALESCE($10, access_token_hash), updated_at_ms = $11
            WHERE organization_id = $1 AND id = $2`,
          [
            p.organizationId,
            id,
            p.customerId,
            p.companyName,
            p.tin,
            p.discountBp,
            p.creditAllowed,
            p.isActive,
            p.note,
            p.accessTokenHash,
            p.nowMs,
          ],
        );
        if (res.rowCount === 0) return null;
      }
      const rows = await readBuyers(client, p.organizationId, p.nowMs, null);
      return rows.find((r) => r.id === id) ?? null;
    });
  }
}

async function readBuyers(
  client: pg.PoolClient,
  organizationId: UuidV7,
  nowMs: UnixMs,
  accessTokenHash: string | null,
): Promise<B2bBuyerRow[]> {
  const res = await client.query<{
    id: string;
    customer_id: string;
    full_name: string | null;
    phone_normalized: string | null;
    credit_limit: string | null;
    company_name: string;
    tin: string | null;
    discount_bp: number;
    credit_allowed: boolean;
    is_active: boolean;
    note: string | null;
    debt: string;
    not_overdue: string;
    open_orders: string;
  }>(
    `SELECT b.id, b.customer_id, c.full_name, c.phone_normalized, c.credit_limit, b.company_name,
            b.tin, b.discount_bp, b.credit_allowed, b.is_active, b.note,
            COALESCE(l.debt, 0)::text AS debt, COALESCE(l.not_overdue, 0)::text AS not_overdue,
            COALESCE((SELECT SUM(o.total_tiyin) FROM cloud_shop_orders o
                       WHERE o.organization_id = b.organization_id AND o.customer_id = b.customer_id
                         AND o.payment_method = 'credit'
                         AND o.status NOT IN ('done', 'cancelled')), 0)::text AS open_orders
       FROM cloud_b2b_buyers b
       LEFT JOIN customers c ON c.organization_id = b.organization_id AND c.id::text = b.customer_id
       LEFT JOIN LATERAL (
         SELECT SUM(cl.amount_delta) AS debt,
                SUM(cl.amount_delta) FILTER (
                  WHERE cl.amount_delta > 0 AND (cl.due_at_ms IS NULL OR cl.due_at_ms >= $2)
                ) AS not_overdue
           FROM customer_ledger cl
          WHERE cl.organization_id = b.organization_id AND cl.customer_id::text = b.customer_id
       ) l ON TRUE
      WHERE b.organization_id = $1 AND ($3::text IS NULL OR b.access_token_hash = $3)
      ORDER BY b.company_name`,
    [organizationId, nowMs, accessTokenHash],
  );
  return res.rows.map((r) => {
    const debt = BigInt(r.debt);
    const overdue = debt - BigInt(r.not_overdue);
    return {
      id: r.id,
      customerId: r.customer_id,
      customerName: r.full_name ?? '',
      customerPhone: r.phone_normalized,
      companyName: r.company_name,
      tin: r.tin,
      discountBp: r.discount_bp,
      creditAllowed: r.credit_allowed,
      isActive: r.is_active,
      note: r.note,
      credit: {
        limitTiyin: r.credit_limit === null ? null : BigInt(r.credit_limit),
        debtTiyin: debt,
        overdueTiyin: overdue > 0n ? overdue : 0n,
        openOrdersTiyin: BigInt(r.open_orders),
      },
    };
  });
}
