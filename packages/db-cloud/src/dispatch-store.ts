import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';
import { withPgTenantContext } from './connection.js';

export type CourierStatus = 'online' | 'resting' | 'offline';
export type CourierTransport = 'foot' | 'bike' | 'car';
export type DispatchState = 'searching' | 'assigned' | 'exhausted' | 'finished' | 'cancelled';
export type OfferStatus = 'sent' | 'accepted' | 'declined' | 'expired' | 'superseded';

export interface CourierCandidateRow {
  readonly accountId: string;
  readonly employerOrganizationId: string | null;
  readonly transport: CourierTransport;
  readonly lat: number;
  readonly lon: number;
  readonly idleSinceMs: bigint;
  /** Orders the courier is carrying now. */
  readonly activeOrders: number;
}

export interface DispatchRow {
  readonly id: string;
  readonly orderId: string;
  readonly orderOrganizationId: string;
  readonly state: DispatchState;
  readonly planJson: string;
  readonly stageIndex: number;
  readonly stageQueueJson: string | null;
  readonly stageCursor: number;
  readonly startedAtMs: bigint;
  readonly nextCheckAtMs: bigint;
  readonly assignedCourierAccountId: string | null;
}

export interface OfferRow {
  readonly id: string;
  readonly orderId: string;
  readonly courierAccountId: string;
  readonly stageIndex: number;
  readonly status: OfferStatus;
  readonly sentAtMs: bigint;
  readonly expiresAtMs: bigint;
}

/** What the engine decided for one search after looking at it. */
export interface DispatchStepDecision {
  readonly state: 'searching' | 'exhausted';
  readonly stageIndex: number;
  readonly stageQueueJson: string | null;
  readonly stageCursor: number;
  readonly nextCheckAtMs: UnixMs;
  readonly expireOfferIds: readonly string[];
  readonly sendOffers: readonly {
    readonly courierAccountId: string;
    readonly stageIndex: number;
    readonly expiresAtMs: UnixMs;
  }[];
}

export type AcceptOfferResult =
  | { readonly ok: true; readonly courierKind: 'platform' | 'own'; readonly repeated: boolean }
  | {
      readonly ok: false;
      readonly code: 'DISPATCH_NOT_FOUND' | 'ORDER_TAKEN' | 'OFFER_NOT_OPEN' | 'ORDER_NOT_OPEN';
    };

interface DispatchSqlRow {
  id: string;
  order_id: string;
  order_organization_id: string;
  state: DispatchState;
  plan_json: string;
  stage_index: number;
  stage_queue_json: string | null;
  stage_cursor: number;
  started_at_ms: string;
  next_check_at_ms: string;
  assigned_courier_account_id: string | null;
}

interface OfferSqlRow {
  id: string;
  order_id: string;
  courier_account_id: string;
  stage_index: number;
  status: OfferStatus;
  sent_at_ms: string;
  expires_at_ms: string;
}

const toDispatch = (r: DispatchSqlRow): DispatchRow => ({
  id: r.id,
  orderId: r.order_id,
  orderOrganizationId: r.order_organization_id,
  state: r.state,
  planJson: r.plan_json,
  stageIndex: r.stage_index,
  stageQueueJson: r.stage_queue_json,
  stageCursor: r.stage_cursor,
  startedAtMs: BigInt(r.started_at_ms),
  nextCheckAtMs: BigInt(r.next_check_at_ms),
  assignedCourierAccountId: r.assigned_courier_account_id,
});

const toOffer = (r: OfferSqlRow): OfferRow => ({
  id: r.id,
  orderId: r.order_id,
  courierAccountId: r.courier_account_id,
  stageIndex: r.stage_index,
  status: r.status,
  sentAtMs: BigInt(r.sent_at_ms),
  expiresAtMs: BigInt(r.expires_at_ms),
});

async function inTransaction<T>(pool: pg.Pool, fn: (client: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Storage of the courier search: who is online and where, the search of each order, and the
 * offers made. These are platform tables (a driver serves many merchants); the order itself is
 * touched only inside its own organization's tenant context.
 */
export class CloudDispatchStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async setPresence(p: {
    readonly accountId: string;
    readonly employerOrganizationId: string | null;
    readonly status: CourierStatus;
    readonly transport: CourierTransport;
    readonly lat: number | null;
    readonly lon: number | null;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO courier_presence (id, created_at_ms, updated_at_ms, account_id,
              employer_organization_id, status, transport, lat, lon, location_at_ms, idle_since_ms)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, CASE WHEN $7::double precision IS NULL THEN NULL ELSE $2::bigint END, $2)
       ON CONFLICT (account_id) DO UPDATE
          SET employer_organization_id = EXCLUDED.employer_organization_id,
              status = EXCLUDED.status,
              transport = EXCLUDED.transport,
              lat = COALESCE(EXCLUDED.lat, courier_presence.lat),
              lon = COALESCE(EXCLUDED.lon, courier_presence.lon),
              location_at_ms = COALESCE(EXCLUDED.location_at_ms, courier_presence.location_at_ms),
              -- Coming online starts the idle clock; staying online keeps it.
              idle_since_ms = CASE WHEN courier_presence.status = 'online' AND EXCLUDED.status = 'online'
                                   THEN courier_presence.idle_since_ms ELSE EXCLUDED.idle_since_ms END,
              updated_at_ms = EXCLUDED.updated_at_ms`,
      [
        this.nextId(),
        p.nowMs,
        p.accountId,
        p.employerOrganizationId,
        p.status,
        p.transport,
        p.lat,
        p.lon,
      ],
    );
  }

  /**
   * Puts offline every online courier whose last `missed` offers since coming online (or since
   * the last finished order) all ran out unanswered. A refusal is an answer and breaks the row.
   * Returns the accounts that were put offline; they switch themselves back on.
   */
  async putUnresponsiveOffline(missed: number, nowMs: UnixMs): Promise<string[]> {
    if (missed <= 0) return [];
    const res = await this.pool.query<{ account_id: string }>(
      `UPDATE courier_presence p
          SET status = 'offline', updated_at_ms = $2
        WHERE p.status = 'online'
          AND (SELECT count(*) FILTER (WHERE x.status = 'expired')
                 FROM (SELECT o.status FROM delivery_offers o
                        WHERE o.courier_account_id = p.account_id
                          AND o.sent_at_ms >= p.idle_since_ms
                          -- An offer still open, or closed by the order itself, says nothing.
                          AND o.status NOT IN ('sent', 'superseded')
                        ORDER BY o.sent_at_ms DESC, o.id DESC
                        LIMIT $1) x) >= $1
        RETURNING p.account_id`,
      [missed, nowMs],
    );
    return res.rows.map((r) => r.account_id);
  }

  /** Couriers who are online with a point newer than `freshAfterMs`. */
  async listOnlineCouriers(freshAfterMs: UnixMs): Promise<CourierCandidateRow[]> {
    const res = await this.pool.query<{
      account_id: string;
      employer_organization_id: string | null;
      transport: CourierTransport;
      lat: number;
      lon: number;
      idle_since_ms: string;
      active_orders: string;
    }>(
      `SELECT p.account_id, p.employer_organization_id, p.transport, p.lat, p.lon, p.idle_since_ms,
              (SELECT count(*) FROM delivery_dispatches d
                WHERE d.assigned_courier_account_id = p.account_id AND d.state = 'assigned') AS active_orders
         FROM courier_presence p
        WHERE p.status = 'online' AND p.lat IS NOT NULL AND p.location_at_ms >= $1
        ORDER BY p.account_id`,
      [freshAfterMs],
    );
    return res.rows.map((r) => ({
      accountId: r.account_id,
      employerOrganizationId: r.employer_organization_id,
      transport: r.transport,
      lat: r.lat,
      lon: r.lon,
      idleSinceMs: BigInt(r.idle_since_ms),
      activeOrders: Number(r.active_orders),
    }));
  }

  /** Begins the search for an order. Asking twice does not start a second search. */
  async startDispatch(p: {
    readonly orderId: string;
    readonly orderOrganizationId: string;
    readonly planJson: string;
    readonly nowMs: UnixMs;
  }): Promise<DispatchRow> {
    await this.pool.query(
      `INSERT INTO delivery_dispatches (id, created_at_ms, updated_at_ms, order_id,
              order_organization_id, plan_json, started_at_ms, next_check_at_ms)
       VALUES ($1, $2, $2, $3, $4, $5, $2, $2)
       ON CONFLICT (order_id) DO NOTHING`,
      [this.nextId(), p.nowMs, p.orderId, p.orderOrganizationId, p.planJson],
    );
    const found = await this.getDispatch(p.orderId);
    if (!found) throw new Error('delivery_dispatches insert returned no row');
    return found;
  }

  async getDispatch(orderId: string): Promise<DispatchRow | null> {
    const res = await this.pool.query<DispatchSqlRow>(
      'SELECT * FROM delivery_dispatches WHERE order_id = $1::uuid',
      [orderId],
    );
    return res.rows[0] ? toDispatch(res.rows[0]) : null;
  }

  async listDueOrderIds(nowMs: UnixMs, limit: number): Promise<string[]> {
    const res = await this.pool.query<{ order_id: string }>(
      `SELECT order_id FROM delivery_dispatches
        WHERE state = 'searching' AND next_check_at_ms <= $1
        ORDER BY next_check_at_ms LIMIT $2`,
      [nowMs, limit],
    );
    return res.rows.map((r) => r.order_id);
  }

  /** Searches that still have no courier and started at or before the given moment, oldest first. */
  async listUnserved(
    startedAtOrBeforeMs: UnixMs,
    limit: number,
  ): Promise<{ orderId: string; orderOrganizationId: string; startedAtMs: bigint }[]> {
    const res = await this.pool.query<{
      order_id: string;
      order_organization_id: string;
      started_at_ms: string;
    }>(
      `SELECT order_id, order_organization_id, started_at_ms FROM delivery_dispatches
        WHERE state IN ('searching', 'exhausted') AND started_at_ms <= $1
        ORDER BY started_at_ms LIMIT $2`,
      [startedAtOrBeforeMs, limit],
    );
    return res.rows.map((r) => ({
      orderId: r.order_id,
      orderOrganizationId: r.order_organization_id,
      startedAtMs: BigInt(r.started_at_ms),
    }));
  }

  async listOffers(orderId: string): Promise<OfferRow[]> {
    const res = await this.pool.query<OfferSqlRow>(
      'SELECT * FROM delivery_offers WHERE order_id = $1::uuid ORDER BY sent_at_ms, id',
      [orderId],
    );
    return res.rows.map(toOffer);
  }

  /** Offers a courier can still answer. */
  async listOpenOffers(courierAccountId: string, nowMs: UnixMs): Promise<OfferRow[]> {
    const res = await this.pool.query<OfferSqlRow>(
      `SELECT * FROM delivery_offers
        WHERE courier_account_id = $1::uuid AND status = 'sent' AND expires_at_ms > $2
        ORDER BY sent_at_ms, id`,
      [courierAccountId, nowMs],
    );
    return res.rows.map(toOffer);
  }

  /**
   * One look at one search. The row is locked, `decide` sees the search and its offers as they
   * are, and what it decides is written in the same transaction. Returns null when the search
   * is no longer running (somebody accepted in the meantime).
   */
  async step(
    orderId: string,
    nowMs: UnixMs,
    decide: (dispatch: DispatchRow, offers: readonly OfferRow[]) => DispatchStepDecision,
  ): Promise<DispatchStepDecision | null> {
    return inTransaction(this.pool, async (client) => {
      const found = await client.query<DispatchSqlRow>(
        `SELECT * FROM delivery_dispatches WHERE order_id = $1::uuid AND state = 'searching' FOR UPDATE`,
        [orderId],
      );
      if (!found.rows[0]) return null;
      const dispatch = toDispatch(found.rows[0]);
      const offers = await client.query<OfferSqlRow>(
        'SELECT * FROM delivery_offers WHERE dispatch_id = $1 ORDER BY sent_at_ms, id',
        [dispatch.id],
      );
      const decision = decide(dispatch, offers.rows.map(toOffer));
      if (decision.expireOfferIds.length > 0) {
        await client.query(
          `UPDATE delivery_offers SET status = 'expired', updated_at_ms = $2
            WHERE id = ANY($1::uuid[]) AND status = 'sent'`,
          [decision.expireOfferIds, nowMs],
        );
      }
      for (const offer of decision.sendOffers) {
        await client.query(
          `INSERT INTO delivery_offers (id, created_at_ms, updated_at_ms, dispatch_id, order_id,
                  courier_account_id, stage_index, sent_at_ms, expires_at_ms)
           VALUES ($1, $2, $2, $3, $4, $5, $6, $2, $7)
           ON CONFLICT (dispatch_id, courier_account_id, stage_index) DO NOTHING`,
          [
            this.nextId(),
            nowMs,
            dispatch.id,
            dispatch.orderId,
            offer.courierAccountId,
            offer.stageIndex,
            offer.expiresAtMs,
          ],
        );
      }
      await client.query(
        `UPDATE delivery_dispatches
            SET state = $2, stage_index = $3, stage_queue_json = $4, stage_cursor = $5,
                next_check_at_ms = $6, updated_at_ms = $7,
                ended_at_ms = CASE WHEN $2 = 'exhausted' THEN $7::bigint ELSE NULL END
          WHERE id = $1`,
        [
          dispatch.id,
          decision.state,
          decision.stageIndex,
          decision.stageQueueJson,
          decision.stageCursor,
          decision.nextCheckAtMs,
          nowMs,
        ],
      );
      return decision;
    });
  }

  /**
   * A courier takes the order. Everything happens in one transaction inside the order's tenant
   * context: the search row is locked, and the courier is written on the order only if nobody
   * is written there yet. Of two couriers who press together exactly one gets it; pressing
   * again after winning is not an error.
   */
  async acceptOffer(p: {
    readonly orderId: string;
    readonly courierAccountId: string;
    readonly nowMs: UnixMs;
  }): Promise<AcceptOfferResult> {
    const known = await this.getDispatch(p.orderId);
    if (!known) return { ok: false, code: 'DISPATCH_NOT_FOUND' };
    const organizationId = known.orderOrganizationId as UuidV7;
    return withPgTenantContext(this.pool, organizationId, async (_tx, client) => {
      const locked = await client.query<DispatchSqlRow>(
        'SELECT * FROM delivery_dispatches WHERE id = $1 FOR UPDATE',
        [known.id],
      );
      const dispatch = locked.rows[0] ? toDispatch(locked.rows[0]) : null;
      if (!dispatch) return { ok: false, code: 'DISPATCH_NOT_FOUND' };

      const presence = await client.query<{ employer_organization_id: string | null }>(
        'SELECT employer_organization_id FROM courier_presence WHERE account_id = $1::uuid',
        [p.courierAccountId],
      );
      const courierKind =
        presence.rows[0]?.employer_organization_id === organizationId ? 'own' : 'platform';

      if (dispatch.assignedCourierAccountId === p.courierAccountId) {
        return { ok: true, courierKind, repeated: true };
      }
      if (dispatch.state !== 'searching') return { ok: false, code: 'ORDER_TAKEN' };

      const offer = await client.query<{ id: string }>(
        `SELECT id FROM delivery_offers
          WHERE dispatch_id = $1 AND courier_account_id = $2::uuid AND status = 'sent'
            AND expires_at_ms > $3
          ORDER BY sent_at_ms DESC LIMIT 1`,
        [dispatch.id, p.courierAccountId, p.nowMs],
      );
      const offerId = offer.rows[0]?.id;
      if (!offerId) return { ok: false, code: 'OFFER_NOT_OPEN' };

      const order = await client.query<{ status: string }>(
        `UPDATE delivery_orders
            SET courier_account_id = $3::uuid, courier_kind = $4, updated_at_ms = $5
          WHERE organization_id = $1 AND id = $2::uuid
            AND courier_account_id IS NULL AND courier_kind IS NULL
            AND status IN ('new', 'accepted', 'preparing', 'ready')
          RETURNING status`,
        [organizationId, p.orderId, p.courierAccountId, courierKind, p.nowMs],
      );
      const status = order.rows[0]?.status;
      if (!status) return { ok: false, code: 'ORDER_NOT_OPEN' };

      // The assignment is a line in the order's journal too: who took it and when.
      await client.query(
        `INSERT INTO delivery_order_transitions (id, organization_id, created_at_ms, updated_at_ms,
                order_id, from_status, to_status, actor_kind, actor_id, reason, occurred_at_ms)
         VALUES ($1, $2, $3, $3, $4, $5, $5, 'courier', $6, 'courier_assigned', $3)`,
        [this.nextId(), organizationId, p.nowMs, p.orderId, status, p.courierAccountId],
      );
      await client.query(
        `UPDATE delivery_offers
            SET status = CASE WHEN id = $2 THEN 'accepted' ELSE 'superseded' END,
                responded_at_ms = CASE WHEN id = $2 THEN $3::bigint ELSE responded_at_ms END,
                updated_at_ms = $3
          WHERE dispatch_id = $1 AND status = 'sent'`,
        [dispatch.id, offerId, p.nowMs],
      );
      await client.query(
        `UPDATE delivery_dispatches
            SET state = 'assigned', assigned_courier_account_id = $2::uuid, updated_at_ms = $3
          WHERE id = $1`,
        [dispatch.id, p.courierAccountId, p.nowMs],
      );
      return { ok: true, courierKind, repeated: false };
    });
  }

  /** Refusing is the courier's right: the offer closes and the search moves on at once. */
  async declineOffer(p: {
    readonly orderId: string;
    readonly courierAccountId: string;
    readonly nowMs: UnixMs;
  }): Promise<boolean> {
    return inTransaction(this.pool, async (client) => {
      const res = await client.query(
        `UPDATE delivery_offers SET status = 'declined', responded_at_ms = $3, updated_at_ms = $3
          WHERE order_id = $1::uuid AND courier_account_id = $2::uuid AND status = 'sent'`,
        [p.orderId, p.courierAccountId, p.nowMs],
      );
      if ((res.rowCount ?? 0) === 0) return false;
      await client.query(
        `UPDATE delivery_dispatches SET next_check_at_ms = $2, updated_at_ms = $2
          WHERE order_id = $1::uuid AND state = 'searching'`,
        [p.orderId, p.nowMs],
      );
      return true;
    });
  }

  /** The order is over (handed over, returned or cancelled): the courier is free again. */
  async endDispatch(p: {
    readonly orderId: string;
    readonly state: 'finished' | 'cancelled';
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await inTransaction(this.pool, async (client) => {
      const res = await client.query<{ id: string; assigned_courier_account_id: string | null }>(
        `UPDATE delivery_dispatches SET state = $2, ended_at_ms = $3, updated_at_ms = $3
          WHERE order_id = $1::uuid AND state IN ('searching', 'assigned', 'exhausted')
          RETURNING id, assigned_courier_account_id`,
        [p.orderId, p.state, p.nowMs],
      );
      const row = res.rows[0];
      if (!row) return;
      await client.query(
        `UPDATE delivery_offers SET status = 'superseded', updated_at_ms = $2
          WHERE dispatch_id = $1 AND status = 'sent'`,
        [row.id, p.nowMs],
      );
      if (row.assigned_courier_account_id) {
        await client.query(
          'UPDATE courier_presence SET idle_since_ms = $2, updated_at_ms = $2 WHERE account_id = $1',
          [row.assigned_courier_account_id, p.nowMs],
        );
      }
    });
  }
}
