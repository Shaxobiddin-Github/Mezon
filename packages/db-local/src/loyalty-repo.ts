import {
  DomainError,
  type LoyaltyEntryType,
  type LoyaltySettings,
  type Money,
  type UnixMs,
  type UuidV7,
  computeEarnedPoints,
  computeReturnPointReversal,
  maxRedeemablePoints,
  moneyFromTiyin,
  moneyToTiyin,
  parseUuidV7,
  validateLoyaltySettings,
} from '@mezon/domain';
import { and, desc, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { LocalSqliteConnection } from './connection.js';
import { localHubConfig, loyaltyLedger } from './schema/index.js';
import {
  type SqliteUnitOfWork,
  type SqliteUnitOfWorkSession,
  runConnectionReadOnly,
} from './uow.js';
import { insertFact } from './writers.js';

/**
 * C25 bonus points. The ledger is a synced FACT table (every store of the organization pulls it),
 * so a customer's points work in all shops; the balance is always the sum of the rows.
 */

/** Points balance of a customer (tiyin; may be negative after a take-back). */
export function readLoyaltyBalanceSync(
  db: BetterSQLite3Database,
  organizationId: UuidV7,
  customerId: UuidV7,
): bigint {
  const rows = db
    .select({ points: loyaltyLedger.points })
    .from(loyaltyLedger)
    .where(
      and(
        eq(loyaltyLedger.organizationId, organizationId),
        eq(loyaltyLedger.customerId, customerId),
      ),
    )
    .all();
  let sum = 0n;
  for (const r of rows) sum += moneyToTiyin(r.points);
  return sum;
}

function insertEntrySync(
  session: SqliteUnitOfWorkSession,
  params: {
    readonly organizationId: UuidV7;
    readonly storeId: UuidV7;
    readonly customerId: UuidV7;
    readonly entryType: LoyaltyEntryType;
    readonly pointsTiyin: bigint;
    readonly saleId: UuidV7 | null;
    readonly returnId: UuidV7 | null;
    readonly actorUserId: UuidV7;
  },
): void {
  if (params.pointsTiyin === 0n) return;
  insertFact(session, loyaltyLedger, {
    organizationId: params.organizationId,
    storeId: params.storeId,
    values: {
      customerId: params.customerId,
      entryType: params.entryType,
      points: moneyFromTiyin(params.pointsTiyin),
      saleId: params.saleId,
      returnId: params.returnId,
      createdByUserId: params.actorUserId,
    },
    eventType: 'loyalty_ledger.created',
    schemaVersion: 1,
  });
}

/**
 * Checks a points payment before the sale is written: the program is on, a customer is chosen,
 * the customer has the points, and the receipt allows that many (`maxRedeemBp` of the amount due
 * before points). Throws `VALIDATION_ERROR` / `LOYALTY_*` codes.
 */
export function assertBonusRedeemAllowedSync(
  db: BetterSQLite3Database,
  params: {
    readonly organizationId: UuidV7;
    readonly customerId: UuidV7 | null;
    readonly settings: LoyaltySettings;
    readonly requestedTiyin: bigint;
    readonly appliedTiyin: bigint;
    readonly dueBeforeBonusTiyin: bigint;
  },
): void {
  if (params.requestedTiyin <= 0n) return;
  if (!params.settings.enabled) {
    throw new DomainError('LOYALTY_DISABLED', 'Bonus points are switched off in this shop');
  }
  if (params.customerId === null) {
    throw new DomainError('CUSTOMER_REQUIRED', 'Bonus points need a customer on the sale');
  }
  if (params.appliedTiyin !== params.requestedTiyin) {
    throw new DomainError('VALIDATION_ERROR', 'Bonus points exceed what is left to pay');
  }
  const balance = readLoyaltyBalanceSync(db, params.organizationId, params.customerId);
  const cap = maxRedeemablePoints({
    balanceTiyin: balance,
    dueBeforeBonusTiyin: params.dueBeforeBonusTiyin,
    maxRedeemBp: params.settings.maxRedeemBp,
  });
  if (params.requestedTiyin > cap) {
    throw new DomainError('LOYALTY_NOT_ENOUGH', 'Not enough bonus points for this receipt', {
      details: { balance: balance.toString(), maxRedeemable: cap.toString() },
    });
  }
}

/** After a completed sale: the spent points (if any) and the points earned on the money paid. */
export function recordSaleLoyaltySync(
  session: SqliteUnitOfWorkSession,
  params: {
    readonly organizationId: UuidV7;
    readonly storeId: UuidV7;
    readonly customerId: UuidV7 | null;
    readonly saleId: UuidV7;
    readonly actorUserId: UuidV7;
    readonly settings: LoyaltySettings;
    readonly redeemedTiyin: bigint;
    readonly paidTiyin: bigint;
  },
): { readonly earnedTiyin: bigint } {
  if (params.customerId === null || !params.settings.enabled) return { earnedTiyin: 0n };
  const base = {
    organizationId: params.organizationId,
    storeId: params.storeId,
    customerId: params.customerId,
    saleId: params.saleId,
    returnId: null,
    actorUserId: params.actorUserId,
  };
  insertEntrySync(session, { ...base, entryType: 'redeem', pointsTiyin: -params.redeemedTiyin });
  const earned = computeEarnedPoints(params.paidTiyin, params.settings.earnBp);
  insertEntrySync(session, { ...base, entryType: 'earn', pointsTiyin: earned });
  return { earnedTiyin: earned };
}

interface SaleLoyaltyRow {
  readonly customerId: UuidV7;
  readonly entryType: string;
  readonly points: bigint;
}

function readSaleEntriesSync(
  db: BetterSQLite3Database,
  organizationId: UuidV7,
  saleId: UuidV7,
): SaleLoyaltyRow[] {
  return db
    .select({
      customerId: loyaltyLedger.customerId,
      entryType: loyaltyLedger.entryType,
      points: loyaltyLedger.points,
    })
    .from(loyaltyLedger)
    .where(and(eq(loyaltyLedger.organizationId, organizationId), eq(loyaltyLedger.saleId, saleId)))
    .all()
    .map((r) => ({
      customerId: r.customerId,
      entryType: r.entryType,
      points: moneyToTiyin(r.points),
    }));
}

/** Voided sale: whatever points the receipt still moves are undone (one row). */
export function reverseSaleLoyaltyOnVoidSync(
  session: SqliteUnitOfWorkSession,
  params: {
    readonly organizationId: UuidV7;
    readonly storeId: UuidV7;
    readonly saleId: UuidV7;
    readonly actorUserId: UuidV7;
  },
): void {
  const rows = readSaleEntriesSync(session.db, params.organizationId, params.saleId);
  const first = rows[0];
  if (first === undefined) return;
  let net = 0n;
  for (const r of rows) net += r.points;
  insertEntrySync(session, {
    organizationId: params.organizationId,
    storeId: params.storeId,
    customerId: first.customerId,
    entryType: 'void_reverse',
    pointsTiyin: -net,
    saleId: params.saleId,
    returnId: null,
    actorUserId: params.actorUserId,
  });
}

/**
 * Return: earned points shrink by the refunded share; spent points come back by the returned
 * lines' share of the bonus discount. Several partial returns never move more than the sale had.
 */
export function applyReturnLoyaltySync(
  session: SqliteUnitOfWorkSession,
  params: {
    readonly organizationId: UuidV7;
    readonly storeId: UuidV7;
    readonly saleId: UuidV7;
    readonly returnId: UuidV7;
    readonly actorUserId: UuidV7;
    readonly saleTotalFinalTiyin: bigint;
    readonly saleOrderDiscountTiyin: bigint;
    readonly refundTiyin: bigint;
    readonly returnedOrderDiscountTiyin: bigint;
  },
): void {
  const rows = readSaleEntriesSync(session.db, params.organizationId, params.saleId);
  const first = rows[0];
  if (first === undefined) return;
  let earned = 0n;
  let redeemed = 0n;
  let earnedBackSoFar = 0n;
  let redeemedBackSoFar = 0n;
  for (const r of rows) {
    if (r.entryType === 'earn') earned += r.points;
    else if (r.entryType === 'redeem') redeemed += -r.points;
    else if (r.entryType === 'return_reverse') {
      if (r.points < 0n) earnedBackSoFar += -r.points;
      else redeemedBackSoFar += r.points;
    } else if (r.entryType === 'void_reverse') return; // a voided sale has nothing left
  }
  const share = computeReturnPointReversal({
    earnedTiyin: earned,
    redeemedTiyin: redeemed,
    saleTotalFinalTiyin: params.saleTotalFinalTiyin,
    refundTiyin: params.refundTiyin,
    saleOrderDiscountTiyin: params.saleOrderDiscountTiyin,
    returnedOrderDiscountTiyin: params.returnedOrderDiscountTiyin,
  });
  const earnedBack = minBig(share.earnedBackTiyin, earned - earnedBackSoFar);
  const redeemedBack = minBig(share.redeemedBackTiyin, redeemed - redeemedBackSoFar);
  const base = {
    organizationId: params.organizationId,
    storeId: params.storeId,
    customerId: first.customerId,
    entryType: 'return_reverse' as const,
    saleId: params.saleId,
    returnId: params.returnId,
    actorUserId: params.actorUserId,
  };
  if (earnedBack > 0n) insertEntrySync(session, { ...base, pointsTiyin: -earnedBack });
  if (redeemedBack > 0n) insertEntrySync(session, { ...base, pointsTiyin: redeemedBack });
}

function minBig(a: bigint, b: bigint): bigint {
  const m = a < b ? a : b;
  return m < 0n ? 0n : m;
}

export function readLoyaltySettingsSync(
  db: BetterSQLite3Database,
  organizationId: UuidV7,
): LoyaltySettings {
  const row = db
    .select({
      enabled: localHubConfig.loyaltyEnabled,
      earnBp: localHubConfig.loyaltyEarnBp,
      maxRedeemBp: localHubConfig.loyaltyMaxRedeemBp,
    })
    .from(localHubConfig)
    .where(eq(localHubConfig.organizationId, organizationId))
    .limit(1)
    .all()[0];
  return {
    enabled: Boolean(row?.enabled),
    earnBp: row?.earnBp ?? 100,
    maxRedeemBp: row?.maxRedeemBp ?? 5000,
  };
}

export interface LoyaltyRuntimeContext {
  readonly uow: SqliteUnitOfWork;
  readonly organizationId: UuidV7;
}

export interface StoredLoyaltyEntry {
  readonly id: UuidV7;
  readonly entryType: string;
  readonly points: Money;
  readonly saleId: UuidV7 | null;
  readonly createdAtMs: UnixMs;
}

/** Owner settings and a customer's points for the API. */
export class SqliteLoyaltyStore {
  constructor(
    private readonly connection: LocalSqliteConnection,
    private readonly getRuntimeContext: () => LoyaltyRuntimeContext | null,
  ) {}

  private ctx(): LoyaltyRuntimeContext {
    const c = this.getRuntimeContext();
    if (c === null) throw new DomainError('AUTH_UNAUTHORIZED', 'Hub setup has not been completed');
    return c;
  }

  async getSettings(): Promise<LoyaltySettings> {
    const c = this.ctx();
    return runConnectionReadOnly(this.connection, () =>
      Promise.resolve(readLoyaltySettingsSync(this.connection.db, c.organizationId)),
    );
  }

  async updateSettings(next: LoyaltySettings): Promise<LoyaltySettings> {
    const c = this.ctx();
    const valid = validateLoyaltySettings(next);
    return c.uow.execute((session) => {
      session.db
        .update(localHubConfig)
        .set({
          loyaltyEnabled: valid.enabled,
          loyaltyEarnBp: valid.earnBp,
          loyaltyMaxRedeemBp: valid.maxRedeemBp,
        })
        .where(eq(localHubConfig.organizationId, c.organizationId))
        .run();
      return Promise.resolve(readLoyaltySettingsSync(session.db, c.organizationId));
    });
  }

  async getCustomerPoints(customerIdRaw: string): Promise<{
    readonly balance: Money;
    readonly recent: readonly StoredLoyaltyEntry[];
  }> {
    const c = this.ctx();
    const customerId = parseUuidV7(customerIdRaw);
    return runConnectionReadOnly(this.connection, () => {
      const balance = readLoyaltyBalanceSync(this.connection.db, c.organizationId, customerId);
      const recent = this.connection.db
        .select({
          id: loyaltyLedger.id,
          entryType: loyaltyLedger.entryType,
          points: loyaltyLedger.points,
          saleId: loyaltyLedger.saleId,
          createdAtMs: loyaltyLedger.createdAtMs,
        })
        .from(loyaltyLedger)
        .where(
          and(
            eq(loyaltyLedger.organizationId, c.organizationId),
            eq(loyaltyLedger.customerId, customerId),
          ),
        )
        .orderBy(desc(loyaltyLedger.createdAtMs), desc(loyaltyLedger.id))
        .limit(10)
        .all();
      return Promise.resolve({ balance: moneyFromTiyin(balance), recent });
    });
  }
}

export function createSqliteLoyaltyStore(options: {
  readonly connection: LocalSqliteConnection;
  readonly getRuntimeContext: () => LoyaltyRuntimeContext | null;
}): SqliteLoyaltyStore {
  return new SqliteLoyaltyStore(options.connection, options.getRuntimeContext);
}
