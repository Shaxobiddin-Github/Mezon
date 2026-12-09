import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export type RatingTarget = 'merchant' | 'courier';
export type RatingAppealStatus = 'open' | 'upheld' | 'rejected';

export interface DeliveryRatingRow {
  readonly id: string;
  readonly organizationId: string;
  readonly orderId: string;
  readonly target: RatingTarget;
  readonly targetId: string;
  readonly stars: number;
  readonly comment: string | null;
  readonly authorAccountId: string | null;
  readonly hiddenAtMs: bigint | null;
  readonly hiddenBy: string | null;
  readonly hiddenReason: string | null;
  readonly appealStatus: RatingAppealStatus | null;
  readonly appealNote: string | null;
  readonly appealBy: string | null;
  readonly appealAtMs: bigint | null;
  readonly appealResolvedAtMs: bigint | null;
  readonly appealResolvedBy: string | null;
  readonly createdAtMs: bigint;
  readonly updatedAtMs: bigint;
}

export interface RatingTotals {
  readonly ratingCount: number;
  readonly starsSum: number;
}

/** What a change does to a rating. `undefined` keeps the stored value. */
export interface DeliveryRatingPatch {
  readonly hidden?: { readonly by: string; readonly reason: string | null } | null;
  readonly appeal?: {
    readonly status: RatingAppealStatus;
    readonly by: string;
    readonly note?: string | null;
  };
}

export type RatingChangeDecision =
  | { readonly ok: true; readonly patch: DeliveryRatingPatch }
  | { readonly ok: false; readonly code: string };

export type RatingChangeResult =
  | { readonly ok: true; readonly rating: DeliveryRatingRow }
  | { readonly ok: false; readonly code: string; readonly rating: DeliveryRatingRow | null };

interface RatingSqlRow {
  id: string;
  organization_id: string;
  order_id: string;
  target: RatingTarget;
  target_id: string;
  stars: number;
  comment: string | null;
  author_account_id: string | null;
  hidden_at_ms: string | null;
  hidden_by: string | null;
  hidden_reason: string | null;
  appeal_status: RatingAppealStatus | null;
  appeal_note: string | null;
  appeal_by: string | null;
  appeal_at_ms: string | null;
  appeal_resolved_at_ms: string | null;
  appeal_resolved_by: string | null;
  created_at_ms: string;
  updated_at_ms: string;
}

const big = (v: string | null): bigint | null => (v === null ? null : BigInt(v));

function toRating(r: RatingSqlRow): DeliveryRatingRow {
  return {
    id: r.id,
    organizationId: r.organization_id,
    orderId: r.order_id,
    target: r.target,
    targetId: r.target_id,
    stars: r.stars,
    comment: r.comment,
    authorAccountId: r.author_account_id,
    hiddenAtMs: big(r.hidden_at_ms),
    hiddenBy: r.hidden_by,
    hiddenReason: r.hidden_reason,
    appealStatus: r.appeal_status,
    appealNote: r.appeal_note,
    appealBy: r.appeal_by,
    appealAtMs: big(r.appeal_at_ms),
    appealResolvedAtMs: big(r.appeal_resolved_at_ms),
    appealResolvedBy: r.appeal_resolved_by,
    createdAtMs: BigInt(r.created_at_ms),
    updatedAtMs: BigInt(r.updated_at_ms),
  };
}

/**
 * Storage of ratings and their running totals. A rating lives under its merchant's
 * organization (RLS); the totals of a merchant or a courier are platform-wide and change in the
 * same transaction as the rating they count, so the two never drift apart.
 */
export class CloudRatingStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  // PostgreSQL checks the CHECK constraints on the proposed row before it looks for a conflict,
  // so a negative change (a rating hidden) must never be the inserted values themselves.
  private async addToTotals(
    client: pg.PoolClient,
    target: RatingTarget,
    targetId: string,
    count: number,
    stars: number,
    nowMs: UnixMs,
  ): Promise<void> {
    await client.query(
      `INSERT INTO rating_aggregates (id, created_at_ms, updated_at_ms, target, target_id,
              rating_count, stars_sum)
       VALUES ($1, $2, $2, $3, $4::uuid, GREATEST($5::bigint, 0), GREATEST($6::bigint, 0))
       ON CONFLICT (target, target_id) DO UPDATE
          SET rating_count = rating_aggregates.rating_count + $5::bigint,
              stars_sum = rating_aggregates.stars_sum + $6::bigint,
              updated_at_ms = EXCLUDED.updated_at_ms`,
      [this.nextId(), nowMs, target, targetId, count, stars],
    );
  }

  /** Adds a rating; `null` when this order already has one for this target. */
  async createRating(p: {
    readonly organizationId: UuidV7;
    readonly orderId: string;
    readonly target: RatingTarget;
    readonly targetId: string;
    readonly stars: number;
    readonly comment: string | null;
    readonly authorAccountId: string | null;
    readonly nowMs: UnixMs;
  }): Promise<DeliveryRatingRow | null> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const res = await client.query<RatingSqlRow>(
        `INSERT INTO delivery_ratings (id, organization_id, created_at_ms, updated_at_ms,
                order_id, target, target_id, stars, comment, author_account_id)
         VALUES ($1, $2, $3, $3, $4::uuid, $5, $6::uuid, $7, $8, $9::uuid)
         ON CONFLICT (organization_id, order_id, target) DO NOTHING
         RETURNING *`,
        [
          this.nextId(),
          p.organizationId,
          p.nowMs,
          p.orderId,
          p.target,
          p.targetId,
          p.stars,
          p.comment,
          p.authorAccountId,
        ],
      );
      const row = res.rows[0];
      if (!row) return null;
      await this.addToTotals(client, p.target, p.targetId, 1, p.stars, p.nowMs);
      return toRating(row);
    });
  }

  async getRating(organizationId: UuidV7, ratingId: string): Promise<DeliveryRatingRow | null> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<RatingSqlRow>(
        'SELECT * FROM delivery_ratings WHERE organization_id = $1 AND id = $2::uuid',
        [organizationId, ratingId],
      );
      return res.rows[0] ? toRating(res.rows[0]) : null;
    });
  }

  async listForOrder(organizationId: UuidV7, orderId: string): Promise<DeliveryRatingRow[]> {
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const res = await client.query<RatingSqlRow>(
        `SELECT * FROM delivery_ratings WHERE organization_id = $1 AND order_id = $2::uuid
          ORDER BY target`,
        [organizationId, orderId],
      );
      return res.rows.map(toRating);
    });
  }

  /** The ratings given inside one organization, newest first. */
  async listRatings(p: {
    readonly organizationId: UuidV7;
    readonly target?: RatingTarget;
    readonly includeHidden: boolean;
    readonly limit: number;
  }): Promise<DeliveryRatingRow[]> {
    return withPgTenantContext(this.pool, p.organizationId, async (_tx, client) => {
      const res = await client.query<RatingSqlRow>(
        `SELECT * FROM delivery_ratings
          WHERE organization_id = $1
            AND ($2::text IS NULL OR target = $2::text)
            AND ($3::boolean OR hidden_at_ms IS NULL)
          ORDER BY created_at_ms DESC, id DESC
          LIMIT $4`,
        [p.organizationId, p.target ?? null, p.includeHidden, p.limit],
      );
      return res.rows.map(toRating);
    });
  }

  /**
   * Hides or shows a rating, or moves its appeal. The row is locked and `decide` sees the locked
   * state; the totals follow the visibility in the same transaction.
   */
  async changeRating(params: {
    readonly organizationId: UuidV7;
    readonly ratingId: string;
    readonly nowMs: UnixMs;
    readonly decide: (rating: DeliveryRatingRow) => RatingChangeDecision;
  }): Promise<RatingChangeResult> {
    const { organizationId, ratingId, nowMs } = params;
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const found = await client.query<RatingSqlRow>(
        'SELECT * FROM delivery_ratings WHERE organization_id = $1 AND id = $2::uuid FOR UPDATE',
        [organizationId, ratingId],
      );
      if (!found.rows[0]) return { ok: false, code: 'RATING_NOT_FOUND', rating: null };
      const before = toRating(found.rows[0]);
      const decision = params.decide(before);
      if (!decision.ok) return { ok: false, code: decision.code, rating: before };
      const { hidden, appeal } = decision.patch;
      const opening = appeal?.status === 'open';
      const updated = await client.query<RatingSqlRow>(
        `UPDATE delivery_ratings
            SET updated_at_ms = $3,
                hidden_at_ms = CASE WHEN NOT $4::boolean THEN hidden_at_ms
                                    WHEN $5::boolean THEN COALESCE(hidden_at_ms, $3) END,
                hidden_by = CASE WHEN $4::boolean THEN $6::text ELSE hidden_by END,
                hidden_reason = CASE WHEN $4::boolean THEN $7::text ELSE hidden_reason END,
                appeal_status = COALESCE($8::text, appeal_status),
                appeal_by = CASE WHEN $9::boolean THEN $10::text ELSE appeal_by END,
                appeal_note = CASE WHEN $9::boolean THEN $11::text ELSE appeal_note END,
                appeal_at_ms = CASE WHEN $9::boolean THEN $3 ELSE appeal_at_ms END,
                appeal_resolved_at_ms = CASE WHEN $12::boolean THEN $3 ELSE appeal_resolved_at_ms END,
                appeal_resolved_by = CASE WHEN $12::boolean THEN $10::text ELSE appeal_resolved_by END
          WHERE organization_id = $1 AND id = $2::uuid
          RETURNING *`,
        [
          organizationId,
          ratingId,
          nowMs,
          hidden !== undefined,
          hidden !== undefined && hidden !== null,
          hidden?.by ?? null,
          hidden?.reason ?? null,
          appeal?.status ?? null,
          opening,
          appeal?.by ?? null,
          appeal?.note ?? null,
          appeal !== undefined && !opening,
        ],
      );
      const row = updated.rows[0];
      if (!row) throw new Error('delivery_ratings update returned no row');
      const after = toRating(row);
      const wasVisible = before.hiddenAtMs === null;
      const isVisible = after.hiddenAtMs === null;
      if (wasVisible !== isVisible) {
        const sign = isVisible ? 1 : -1;
        await this.addToTotals(
          client,
          after.target,
          after.targetId,
          sign,
          sign * after.stars,
          nowMs,
        );
      }
      return { ok: true, rating: after };
    });
  }

  /** Totals of the visible ratings; zeros when nobody has rated yet. */
  async getTotals(target: RatingTarget, targetId: string): Promise<RatingTotals> {
    const res = await this.pool.query<{ rating_count: number; stars_sum: number }>(
      'SELECT rating_count, stars_sum FROM rating_aggregates WHERE target = $1 AND target_id = $2::uuid',
      [target, targetId],
    );
    const row = res.rows[0];
    return { ratingCount: row?.rating_count ?? 0, starsSum: row?.stars_sum ?? 0 };
  }
}
