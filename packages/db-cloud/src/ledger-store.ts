import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';

export type LedgerAccount =
  | 'customer'
  | 'courier_cash'
  | 'courier_balance'
  | 'merchant_cash'
  | 'merchant_account'
  | 'platform_income'
  | 'risk_fund'
  | 'office_cash'
  | 'bank';

export interface LedgerLine {
  readonly account: LedgerAccount;
  readonly ownerId: string | null;
  readonly amountTiyin: bigint;
  readonly memo?: string;
}

export interface LedgerPosting {
  readonly postingKey: string;
  readonly orderId: string | null;
  readonly businessDay: string;
  readonly occurredAtMs: UnixMs;
  readonly lines: readonly LedgerLine[];
}

export interface CourierDayTotals {
  /** Cash taken from customers. */
  readonly collectedTiyin: bigint;
  /** Cash paid to merchants for goods at pick-up, less the delivery fee a merchant covered. */
  readonly paidToMerchantsTiyin: bigint;
  /** Delivery fees that are the courier's own money. */
  readonly earnedTiyin: bigint;
  /** Cash brought back to the merchant (own courier). */
  readonly handedOverTiyin: bigint;
  /** Platform fees taken from the courier's balance. */
  readonly platformFeesTiyin: bigint;
}

export interface DayClosingRow extends Omit<CourierDayTotals, 'earnedTiyin'> {
  readonly courierAccountId: string;
  readonly businessDay: string;
  readonly keptTiyin: bigint;
  readonly closedBy: string;
  readonly closedAtMs: bigint;
}

/** Storage of the money journal. The runtime role can only add lines and read them. */
export class CloudLedgerStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  /**
   * Writes one posting. Returns false when this key was already written (nothing is added).
   * A posting that does not sum to zero is a bug in the caller and is refused.
   */
  async post(posting: LedgerPosting, nowMs: UnixMs): Promise<boolean> {
    const lines = posting.lines.filter((l) => l.amountTiyin !== 0n);
    if (lines.length === 0) return false;
    const sum = lines.reduce((s, l) => s + l.amountTiyin, 0n);
    if (sum !== 0n) {
      throw new Error(`Ledger posting ${posting.postingKey} does not balance: ${String(sum)}`);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Two writers of the same key wait here; the second one finds the lines and stops.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        posting.postingKey,
      ]);
      const seen = await client.query(
        'SELECT 1 FROM ledger_entries WHERE posting_key = $1 LIMIT 1',
        [posting.postingKey],
      );
      if (seen.rows.length > 0) {
        await client.query('COMMIT');
        return false;
      }
      let lineNo = 0;
      for (const line of lines) {
        lineNo += 1;
        await client.query(
          `INSERT INTO ledger_entries (id, created_at_ms, updated_at_ms, posting_key, line_no,
                  order_id, account, owner_id, amount_tiyin, business_day, occurred_at_ms, memo)
           VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            this.nextId(),
            nowMs,
            posting.postingKey,
            lineNo,
            posting.orderId,
            line.account,
            line.ownerId,
            line.amountTiyin,
            posting.businessDay,
            posting.occurredAtMs,
            line.memo ?? null,
          ],
        );
      }
      await client.query('COMMIT');
      return true;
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

  /** The sum of every line ever written. Always zero, or the books are broken. */
  async totalOfAllLines(): Promise<bigint> {
    const res = await this.pool.query<{ s: string }>(
      'SELECT COALESCE(sum(amount_tiyin), 0) AS s FROM ledger_entries',
    );
    return BigInt(res.rows[0]?.s ?? '0');
  }

  /** What an account holds, over all time or on one day. */
  async balance(
    account: LedgerAccount,
    ownerId: string | null,
    businessDay?: string,
  ): Promise<bigint> {
    const res = await this.pool.query<{ s: string }>(
      `SELECT COALESCE(sum(amount_tiyin), 0) AS s FROM ledger_entries
        WHERE account = $1 AND owner_id IS NOT DISTINCT FROM $2::uuid
          AND ($3::text IS NULL OR business_day = $3)`,
      [account, ownerId, businessDay ?? null],
    );
    return BigInt(res.rows[0]?.s ?? '0');
  }

  async courierDayTotals(courierAccountId: string, businessDay: string): Promise<CourierDayTotals> {
    const res = await this.pool.query<{
      collected: string;
      paid: string;
      handed: string;
      earned: string;
      fees: string;
    }>(
      `SELECT
          COALESCE(sum(amount_tiyin) FILTER (WHERE account = 'courier_cash' AND memo IN ('from_customer', 'delivery_fee_from_customer')), 0) AS collected,
          COALESCE(-sum(amount_tiyin) FILTER (WHERE account = 'courier_cash' AND memo IN ('to_merchant_for_goods', 'delivery_fee_from_merchant')), 0) AS paid,
          COALESCE(-sum(amount_tiyin) FILTER (WHERE account = 'courier_cash' AND memo = 'handed_to_merchant'), 0) AS handed,
          COALESCE(sum(amount_tiyin) FILTER (WHERE account = 'courier_cash' AND memo IN ('delivery_fee_from_customer', 'delivery_fee_from_merchant')), 0) AS earned,
          COALESCE(-sum(amount_tiyin) FILTER (WHERE account = 'courier_balance' AND memo = 'platform_fee'), 0) AS fees
         FROM ledger_entries
        WHERE owner_id = $1::uuid AND business_day = $2`,
      [courierAccountId, businessDay],
    );
    const r = res.rows[0];
    return {
      collectedTiyin: BigInt(r?.collected ?? '0'),
      paidToMerchantsTiyin: BigInt(r?.paid ?? '0'),
      handedOverTiyin: BigInt(r?.handed ?? '0'),
      earnedTiyin: BigInt(r?.earned ?? '0'),
      platformFeesTiyin: BigInt(r?.fees ?? '0'),
    };
  }

  async getDayClosing(
    courierAccountId: string,
    businessDay: string,
  ): Promise<DayClosingRow | null> {
    const res = await this.pool.query<{
      courier_account_id: string;
      business_day: string;
      collected_tiyin: string;
      paid_to_merchants_tiyin: string;
      handed_over_tiyin: string;
      kept_tiyin: string;
      platform_fees_tiyin: string;
      closed_by: string;
      closed_at_ms: string;
    }>(
      'SELECT * FROM ledger_day_closings WHERE courier_account_id = $1::uuid AND business_day = $2',
      [courierAccountId, businessDay],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      courierAccountId: r.courier_account_id,
      businessDay: r.business_day,
      collectedTiyin: BigInt(r.collected_tiyin),
      paidToMerchantsTiyin: BigInt(r.paid_to_merchants_tiyin),
      handedOverTiyin: BigInt(r.handed_over_tiyin),
      keptTiyin: BigInt(r.kept_tiyin),
      platformFeesTiyin: BigInt(r.platform_fees_tiyin),
      closedBy: r.closed_by,
      closedAtMs: BigInt(r.closed_at_ms),
    };
  }

  /** Records a closed day. Closing the same day again keeps the first record. */
  async saveDayClosing(p: {
    readonly courierAccountId: string;
    readonly businessDay: string;
    readonly totals: CourierDayTotals;
    readonly keptTiyin: bigint;
    readonly closedBy: string;
    readonly nowMs: UnixMs;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO ledger_day_closings (id, created_at_ms, updated_at_ms, courier_account_id,
              business_day, collected_tiyin, paid_to_merchants_tiyin, handed_over_tiyin, kept_tiyin,
              platform_fees_tiyin, closed_by, closed_at_ms)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9, $10, $2)
       ON CONFLICT (courier_account_id, business_day) DO NOTHING`,
      [
        this.nextId(),
        p.nowMs,
        p.courierAccountId,
        p.businessDay,
        p.totals.collectedTiyin,
        p.totals.paidToMerchantsTiyin,
        p.totals.handedOverTiyin,
        p.keptTiyin,
        p.totals.platformFeesTiyin,
        p.closedBy,
      ],
    );
  }
}
