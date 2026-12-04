import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export type ReturnKind = 'refund' | 'exchange';
export type ReturnStatus =
  'requested' | 'merchant_approved' | 'merchant_rejected' | 'approved' | 'rejected';
export type ReturnPayer = 'merchant' | 'courier' | 'risk_fund';
export type ReturnRequesterKind = 'customer' | 'merchant' | 'courier' | 'operator' | 'dispatcher';

export interface ReturnRow {
  readonly id: string;
  readonly organizationId: string;
  readonly orderId: string;
  readonly regionId: string | null;
  readonly ticketId: string | null;
  readonly kind: ReturnKind;
  readonly reason: string;
  readonly status: ReturnStatus;
  readonly requestedByKind: ReturnRequesterKind;
  readonly requestedById: string | null;
  readonly customerNote: string | null;
  readonly photoRefs: readonly string[];
  readonly goodsRefundTiyin: bigint;
  readonly deliveryRefundTiyin: bigint;
  readonly payer: ReturnPayer;
  readonly merchantDecision: 'approved' | 'rejected' | null;
  readonly merchantDecidedBy: string | null;
  readonly merchantDecidedAtMs: bigint | null;
  readonly merchantNote: string | null;
  readonly decidedByKind: 'merchant' | 'dispatcher' | null;
  readonly decidedBy: string | null;
  readonly decidedAtMs: bigint | null;
  readonly decisionNote: string | null;
  readonly createdAtMs: bigint;
  readonly updatedAtMs: bigint;
}

export interface CreateReturnParams {
  readonly organizationId: UuidV7;
  readonly orderId: string;
  readonly regionId: string | null;
  readonly ticketId: string | null;
  readonly kind: ReturnKind;
  readonly reason: string;
  readonly requestedByKind: ReturnRequesterKind;
  readonly requestedById: string | null;
  readonly customerNote: string | null;
  readonly photoRefs: readonly string[];
  readonly goodsRefundTiyin: bigint;
  readonly deliveryRefundTiyin: bigint;
  readonly payer: ReturnPayer;
  readonly nowMs: UnixMs;
}

/** What a decision changes. `undefined` keeps the stored value. */
export interface ReturnPatch {
  readonly status: ReturnStatus;
  readonly goodsRefundTiyin?: bigint;
  readonly deliveryRefundTiyin?: bigint;
  readonly payer?: ReturnPayer;
  readonly merchant?: {
    readonly decision: 'approved' | 'rejected';
    readonly by: string | null;
    readonly note: string | null;
  };
  readonly final?: {
    readonly byKind: 'merchant' | 'dispatcher';
    readonly by: string | null;
    readonly note: string | null;
  };
}

export type ReturnDecision =
  | { readonly ok: true; readonly patch: ReturnPatch }
  | { readonly ok: false; readonly code: string };

export type ReturnResult =
  | { readonly ok: true; readonly row: ReturnRow }
  | { readonly ok: false; readonly code: string; readonly row: ReturnRow | null };

interface ReturnSqlRow {
  id: string;
  organization_id: string;
  order_id: string;
  region_id: string | null;
  ticket_id: string | null;
  kind: ReturnKind;
  reason: string;
  status: ReturnStatus;
  requested_by_kind: ReturnRequesterKind;
  requested_by_id: string | null;
  customer_note: string | null;
  photo_refs: string[];
  goods_refund_tiyin: string;
  delivery_refund_tiyin: string;
  payer: ReturnPayer;
  merchant_decision: 'approved' | 'rejected' | null;
  merchant_decided_by: string | null;
  merchant_decided_at_ms: string | null;
  merchant_note: string | null;
  decided_by_kind: 'merchant' | 'dispatcher' | null;
  decided_by: string | null;
  decided_at_ms: string | null;
  decision_note: string | null;
  created_at_ms: string;
  updated_at_ms: string;
}

function toReturn(r: ReturnSqlRow): ReturnRow {
  return {
    id: r.id,
    organizationId: r.organization_id,
    orderId: r.order_id,
    regionId: r.region_id,
    ticketId: r.ticket_id,
    kind: r.kind,
    reason: r.reason,
    status: r.status,
    requestedByKind: r.requested_by_kind,
    requestedById: r.requested_by_id,
    customerNote: r.customer_note,
    photoRefs: r.photo_refs,
    goodsRefundTiyin: BigInt(r.goods_refund_tiyin),
    deliveryRefundTiyin: BigInt(r.delivery_refund_tiyin),
    payer: r.payer,
    merchantDecision: r.merchant_decision,
    merchantDecidedBy: r.merchant_decided_by,
    merchantDecidedAtMs:
      r.merchant_decided_at_ms === null ? null : BigInt(r.merchant_decided_at_ms),
    merchantNote: r.merchant_note,
    decidedByKind: r.decided_by_kind,
    decidedBy: r.decided_by,
    decidedAtMs: r.decided_at_ms === null ? null : BigInt(r.decided_at_ms),
    decisionNote: r.decision_note,
    createdAtMs: BigInt(r.created_at_ms),
    updatedAtMs: BigInt(r.updated_at_ms),
  };
}

/**
 * Storage of return and exchange requests. Everything runs under `withPgTenantContext`, so one
 * organization never reads or decides another's request (RLS).
 */
export class CloudReturnStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  /** Opens a request. Null when the order already has one that was not refused. */
  async create(p: CreateReturnParams): Promise<ReturnRow | null> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const res = await client.query<ReturnSqlRow>(
        `INSERT INTO delivery_returns (id, organization_id, created_at_ms, updated_at_ms,
                order_id, region_id, ticket_id, kind, reason, status, requested_by_kind,
                requested_by_id, customer_note, photo_refs, goods_refund_tiyin,
                delivery_refund_tiyin, payer)
         VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, 'requested', $9, $10, $11, $12::text[],
                 $13, $14, $15)
         ON CONFLICT DO NOTHING
         RETURNING *`,
        [
          this.nextId(),
          p.organizationId,
          p.nowMs,
          p.orderId,
          p.regionId,
          p.ticketId,
          p.kind,
          p.reason,
          p.requestedByKind,
          p.requestedById,
          p.customerNote,
          [...p.photoRefs],
          p.goodsRefundTiyin,
          p.deliveryRefundTiyin,
          p.payer,
        ],
      );
      return res.rows[0] ? toReturn(res.rows[0]) : null;
    });
  }

  async get(organizationId: UuidV7, returnId: string): Promise<ReturnRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<ReturnSqlRow>(
        'SELECT * FROM delivery_returns WHERE organization_id = $1 AND id = $2::uuid',
        [organizationId, returnId],
      );
      return res.rows[0] ? toReturn(res.rows[0]) : null;
    });
  }

  /** An organization's requests, newest first; of one order or in the given statuses. */
  async list(
    organizationId: UuidV7,
    filter: {
      readonly orderId?: string;
      readonly statuses?: readonly ReturnStatus[];
      readonly limit?: number;
    } = {},
  ): Promise<ReturnRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<ReturnSqlRow>(
        `SELECT * FROM delivery_returns
          WHERE organization_id = $1
            AND ($2::uuid IS NULL OR order_id = $2::uuid)
            AND ($3::text[] IS NULL OR status = ANY($3::text[]))
          ORDER BY created_at_ms DESC, id DESC
          LIMIT $4`,
        [
          organizationId,
          filter.orderId ?? null,
          filter.statuses ? [...filter.statuses] : null,
          Math.min(Math.max(filter.limit ?? 100, 1), 500),
        ],
      );
      return res.rows.map(toReturn);
    });
  }

  /**
   * Applies a decision. The row is locked first and `decide` sees the locked state, so of two
   * answers that arrive together the second one decides on what the first one left.
   */
  async decide(params: {
    readonly organizationId: UuidV7;
    readonly returnId: string;
    readonly nowMs: UnixMs;
    readonly decide: (row: ReturnRow) => ReturnDecision;
  }): Promise<ReturnResult> {
    const { organizationId, returnId, nowMs } = params;
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const found = await client.query<ReturnSqlRow>(
        'SELECT * FROM delivery_returns WHERE organization_id = $1 AND id = $2::uuid FOR UPDATE',
        [organizationId, returnId],
      );
      if (!found.rows[0]) return { ok: false, code: 'RETURN_NOT_FOUND', row: null };
      const before = toReturn(found.rows[0]);
      const decision = params.decide(before);
      if (!decision.ok) return { ok: false, code: decision.code, row: before };
      const { patch } = decision;
      const updated = await client.query<ReturnSqlRow>(
        `UPDATE delivery_returns
            SET status = $3, updated_at_ms = $4,
                goods_refund_tiyin = COALESCE($5::bigint, goods_refund_tiyin),
                delivery_refund_tiyin = COALESCE($6::bigint, delivery_refund_tiyin),
                payer = COALESCE($7::text, payer),
                merchant_decision = CASE WHEN $8::boolean THEN $9::text ELSE merchant_decision END,
                merchant_decided_by = CASE WHEN $8::boolean THEN $10::text ELSE merchant_decided_by END,
                merchant_decided_at_ms = CASE WHEN $8::boolean THEN $4::bigint ELSE merchant_decided_at_ms END,
                merchant_note = CASE WHEN $8::boolean THEN $11::text ELSE merchant_note END,
                decided_by_kind = CASE WHEN $12::boolean THEN $13::text ELSE decided_by_kind END,
                decided_by = CASE WHEN $12::boolean THEN $14::text ELSE decided_by END,
                decided_at_ms = CASE WHEN $12::boolean THEN $4::bigint ELSE decided_at_ms END,
                decision_note = CASE WHEN $12::boolean THEN $15::text ELSE decision_note END
          WHERE organization_id = $1 AND id = $2::uuid
          RETURNING *`,
        [
          organizationId,
          returnId,
          patch.status,
          nowMs,
          patch.goodsRefundTiyin ?? null,
          patch.deliveryRefundTiyin ?? null,
          patch.payer ?? null,
          patch.merchant !== undefined,
          patch.merchant?.decision ?? null,
          patch.merchant?.by ?? null,
          patch.merchant?.note ?? null,
          patch.final !== undefined,
          patch.final?.byKind ?? null,
          patch.final?.by ?? null,
          patch.final?.note ?? null,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new Error('delivery_returns update returned no row');
      return { ok: true, row: toReturn(row) };
    });
  }
}
