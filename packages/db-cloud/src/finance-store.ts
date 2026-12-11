import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';

export type RevenueGroupBy = 'day' | 'region' | 'merchant';

export interface RevenueFilter {
  /** First and last business day, `YYYY-MM-DD`, both included. */
  readonly fromDay: string;
  readonly toDay: string;
  readonly regionId?: string;
  readonly organizationId?: string;
}

export interface RevenueRow {
  /** The business day, the region id or the merchant's organization id; null when unknown. */
  readonly key: string | null;
  /** Region or merchant name, when the group has one. */
  readonly label: string | null;
  readonly orders: number;
  /** Fees charged to couriers. */
  readonly courierFeesTiyin: bigint;
  /** Fees charged to merchants. */
  readonly merchantFeesTiyin: bigint;
  /** The part of the fees that is the platform's income. */
  readonly platformIncomeTiyin: bigint;
  /** The part of the fees set aside in the risk fund. */
  readonly riskFundTiyin: bigint;
}

export interface RiskFundTotals {
  readonly balanceTiyin: bigint;
  readonly contributedTiyin: bigint;
  readonly paidOutTiyin: bigint;
  /** Requested and not yet decided. */
  readonly pendingTiyin: bigint;
  readonly pendingCount: number;
}

export type RiskFundPayoutStatus = 'requested' | 'approved' | 'rejected';
export type RiskFundRecipientKind = 'courier' | 'merchant' | 'customer';

export interface RiskFundPayoutRow {
  readonly id: string;
  readonly status: RiskFundPayoutStatus;
  readonly amountTiyin: bigint;
  readonly recipientKind: RiskFundRecipientKind;
  readonly recipientId: string | null;
  readonly orderId: string | null;
  readonly regionId: string | null;
  readonly reason: string;
  readonly requestedBy: string;
  readonly requestedAtMs: bigint;
  readonly decidedBy: string | null;
  readonly decidedAtMs: bigint | null;
  readonly decisionNote: string | null;
}

export type RiskFundDecision =
  | { readonly outcome: 'approved' | 'rejected'; readonly payout: RiskFundPayoutRow }
  | { readonly outcome: 'not_found' }
  | { readonly outcome: 'already_decided'; readonly payout: RiskFundPayoutRow }
  | { readonly outcome: 'same_person'; readonly payout: RiskFundPayoutRow }
  | {
      readonly outcome: 'insufficient_fund';
      readonly payout: RiskFundPayoutRow;
      readonly balanceTiyin: bigint;
    };

interface PayoutDbRow {
  id: string;
  status: RiskFundPayoutStatus;
  amount_tiyin: string;
  recipient_kind: RiskFundRecipientKind;
  recipient_id: string | null;
  order_id: string | null;
  region_id: string | null;
  reason: string;
  requested_by: string;
  requested_at_ms: string;
  decided_by: string | null;
  decided_at_ms: string | null;
  decision_note: string | null;
}

const PAYOUT_COLUMNS = `id, status, amount_tiyin, recipient_kind, recipient_id, order_id, region_id,
  reason, requested_by, requested_at_ms, decided_by, decided_at_ms, decision_note`;

function toPayout(r: PayoutDbRow): RiskFundPayoutRow {
  return {
    id: r.id,
    status: r.status,
    amountTiyin: BigInt(r.amount_tiyin),
    recipientKind: r.recipient_kind,
    recipientId: r.recipient_id,
    orderId: r.order_id,
    regionId: r.region_id,
    reason: r.reason,
    requestedBy: r.requested_by,
    requestedAtMs: BigInt(r.requested_at_ms),
    decidedBy: r.decided_by,
    decidedAtMs: r.decided_at_ms === null ? null : BigInt(r.decided_at_ms),
    decisionNote: r.decision_note,
  };
}

/** One lock for every movement of the risk fund, so two approvals cannot overdraw it together. */
const RISK_FUND_LOCK = 'risk_fund';

const GROUPS: Record<RevenueGroupBy, { key: string; label: string; join: string }> = {
  day: { key: 'e.business_day', label: 'NULL::text', join: '' },
  region: {
    key: 'o.region_id::text',
    label: 'max(r.name_json)',
    join: 'LEFT JOIN platform_regions r ON r.id = o.region_id',
  },
  merchant: {
    key: 'o.organization_id::text',
    label: 'max(c.name)',
    join: 'LEFT JOIN cloud_organizations c ON c.id = o.organization_id',
  },
};

/**
 * Money reports of the platform (specification 14.1 and 14.2). Reads the journal and never edits
 * it; the only thing it writes is a risk fund payment: a request row and, on approval, one
 * balanced posting. Runs on the platform panel's pool (`mezon_platform`), which sees every
 * merchant's orders.
 */
export class CloudFinanceStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  /** Platform fees of delivered orders, grouped. Only order postings count, payments out do not. */
  async revenue(groupBy: RevenueGroupBy, f: RevenueFilter): Promise<RevenueRow[]> {
    const g = GROUPS[groupBy];
    const res = await this.pool.query<{
      key: string | null;
      label: string | null;
      orders: string;
      courier_fees: string;
      merchant_fees: string;
      income: string;
      risk: string;
    }>(
      `SELECT ${g.key} AS key, ${g.label} AS label,
              count(DISTINCT e.order_id) AS orders,
              COALESCE(-sum(e.amount_tiyin) FILTER (WHERE e.memo = 'platform_fee' AND e.account = 'courier_balance'), 0) AS courier_fees,
              COALESCE(-sum(e.amount_tiyin) FILTER (WHERE e.memo = 'platform_fee' AND e.account = 'merchant_account'), 0) AS merchant_fees,
              COALESCE(sum(e.amount_tiyin) FILTER (WHERE e.account = 'platform_income'), 0) AS income,
              COALESCE(sum(e.amount_tiyin) FILTER (WHERE e.account = 'risk_fund'), 0) AS risk
         FROM ledger_entries e
         LEFT JOIN delivery_orders o ON o.id = e.order_id
         ${g.join}
        WHERE e.posting_key LIKE 'order:%'
          AND (e.account IN ('platform_income', 'risk_fund') OR e.memo = 'platform_fee')
          AND e.business_day >= $1 AND e.business_day <= $2
          AND ($3::uuid IS NULL OR o.region_id = $3::uuid)
          AND ($4::uuid IS NULL OR o.organization_id = $4::uuid)
        GROUP BY 1
        ORDER BY 1 NULLS LAST`,
      [f.fromDay, f.toDay, f.regionId ?? null, f.organizationId ?? null],
    );
    return res.rows.map((r) => ({
      key: r.key,
      label: r.label,
      orders: Number(r.orders),
      courierFeesTiyin: BigInt(r.courier_fees),
      merchantFeesTiyin: BigInt(r.merchant_fees),
      platformIncomeTiyin: BigInt(r.income),
      riskFundTiyin: BigInt(r.risk),
    }));
  }

  async riskFund(): Promise<RiskFundTotals> {
    const [fund, pending] = await Promise.all([
      this.pool.query<{ balance: string; contributed: string; paid: string }>(
        `SELECT COALESCE(sum(amount_tiyin), 0) AS balance,
                COALESCE(sum(amount_tiyin) FILTER (WHERE amount_tiyin > 0), 0) AS contributed,
                COALESCE(-sum(amount_tiyin) FILTER (WHERE amount_tiyin < 0), 0) AS paid
           FROM ledger_entries WHERE account = 'risk_fund'`,
      ),
      this.pool.query<{ s: string; n: string }>(
        `SELECT COALESCE(sum(amount_tiyin), 0) AS s, count(*) AS n
           FROM risk_fund_payouts WHERE status = 'requested'`,
      ),
    ]);
    return {
      balanceTiyin: BigInt(fund.rows[0]?.balance ?? '0'),
      contributedTiyin: BigInt(fund.rows[0]?.contributed ?? '0'),
      paidOutTiyin: BigInt(fund.rows[0]?.paid ?? '0'),
      pendingTiyin: BigInt(pending.rows[0]?.s ?? '0'),
      pendingCount: Number(pending.rows[0]?.n ?? '0'),
    };
  }

  async requestPayout(p: {
    readonly amountTiyin: bigint;
    readonly recipientKind: RiskFundRecipientKind;
    readonly recipientId: string | null;
    readonly orderId: string | null;
    readonly regionId: string | null;
    readonly reason: string;
    readonly requestedBy: string;
    readonly nowMs: UnixMs;
  }): Promise<RiskFundPayoutRow> {
    const res = await this.pool.query<PayoutDbRow>(
      `INSERT INTO risk_fund_payouts (id, created_at_ms, updated_at_ms, status, amount_tiyin,
              recipient_kind, recipient_id, order_id, region_id, reason, requested_by, requested_at_ms)
       VALUES ($1, $2, $2, 'requested', $3, $4, $5, $6, $7, $8, $9, $2)
       RETURNING ${PAYOUT_COLUMNS}`,
      [
        this.nextId(),
        p.nowMs,
        p.amountTiyin,
        p.recipientKind,
        p.recipientId,
        p.orderId,
        p.regionId,
        p.reason,
        p.requestedBy,
      ],
    );
    const row = res.rows[0];
    if (!row) throw new Error('risk_fund_payouts insert returned no row');
    return toPayout(row);
  }

  async getPayout(id: string): Promise<RiskFundPayoutRow | null> {
    const res = await this.pool.query<PayoutDbRow>(
      `SELECT ${PAYOUT_COLUMNS} FROM risk_fund_payouts WHERE id = $1::uuid`,
      [id],
    );
    return res.rows[0] ? toPayout(res.rows[0]) : null;
  }

  async listPayouts(p: {
    readonly status?: RiskFundPayoutStatus;
    readonly limit: number;
    readonly offset: number;
  }): Promise<RiskFundPayoutRow[]> {
    const res = await this.pool.query<PayoutDbRow>(
      `SELECT ${PAYOUT_COLUMNS} FROM risk_fund_payouts
        WHERE ($1::text IS NULL OR status = $1)
        ORDER BY requested_at_ms DESC, id DESC LIMIT $2 OFFSET $3`,
      [p.status ?? null, p.limit, p.offset],
    );
    return res.rows.map(toPayout);
  }

  /**
   * Approves or rejects a request, once. An approval writes the posting in the same transaction:
   * the fund goes down and the recipient's account goes up by the same sum. The fund never goes
   * below zero.
   */
  async decidePayout(p: {
    readonly id: string;
    readonly approve: boolean;
    readonly decidedBy: string;
    readonly note: string | null;
    /** When true, the person who asked cannot be the one who approves. */
    readonly secondPersonRequired: boolean;
    readonly businessDay: string;
    readonly nowMs: UnixMs;
  }): Promise<RiskFundDecision> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [RISK_FUND_LOCK]);
      const found = await client.query<PayoutDbRow>(
        `SELECT ${PAYOUT_COLUMNS} FROM risk_fund_payouts WHERE id = $1::uuid FOR UPDATE`,
        [p.id],
      );
      const row = found.rows[0];
      const stop = async (d: RiskFundDecision): Promise<RiskFundDecision> => {
        await client.query('ROLLBACK');
        return d;
      };
      if (!row) return await stop({ outcome: 'not_found' });
      const payout = toPayout(row);
      if (payout.status !== 'requested') return await stop({ outcome: 'already_decided', payout });
      if (p.approve) {
        if (p.secondPersonRequired && payout.requestedBy === p.decidedBy) {
          return await stop({ outcome: 'same_person', payout });
        }
        const bal = await client.query<{ s: string }>(
          `SELECT COALESCE(sum(amount_tiyin), 0) AS s FROM ledger_entries WHERE account = 'risk_fund'`,
        );
        const balanceTiyin = BigInt(bal.rows[0]?.s ?? '0');
        if (balanceTiyin < payout.amountTiyin) {
          return await stop({ outcome: 'insufficient_fund', payout, balanceTiyin });
        }
        const account =
          payout.recipientKind === 'courier'
            ? 'courier_balance'
            : payout.recipientKind === 'merchant'
              ? 'merchant_account'
              : 'customer';
        const lines: [string, string | null, bigint, string][] = [
          ['risk_fund', null, -payout.amountTiyin, 'risk_fund_payout'],
          [account, payout.recipientId, payout.amountTiyin, 'risk_fund_payout'],
        ];
        let lineNo = 0;
        for (const [acc, owner, amount, memo] of lines) {
          lineNo += 1;
          await client.query(
            `INSERT INTO ledger_entries (id, created_at_ms, updated_at_ms, posting_key, line_no,
                    order_id, account, owner_id, amount_tiyin, business_day, occurred_at_ms, memo)
             VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $2, $10)`,
            [
              this.nextId(),
              p.nowMs,
              `risk_fund:payout:${payout.id}`,
              lineNo,
              payout.orderId,
              acc,
              owner,
              amount,
              p.businessDay,
              memo,
            ],
          );
        }
      }
      const updated = await client.query<PayoutDbRow>(
        `UPDATE risk_fund_payouts
            SET status = $2, decided_by = $3, decided_at_ms = $4, decision_note = $5, updated_at_ms = $4
          WHERE id = $1::uuid RETURNING ${PAYOUT_COLUMNS}`,
        [p.id, p.approve ? 'approved' : 'rejected', p.decidedBy, p.nowMs, p.note],
      );
      const decided = updated.rows[0];
      if (!decided) throw new Error('risk_fund_payouts update returned no row');
      await client.query('COMMIT');
      return { outcome: p.approve ? 'approved' : 'rejected', payout: toPayout(decided) };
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
}
