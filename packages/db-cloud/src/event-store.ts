import type { UnixMs, UuidV7 } from '@mezon/domain';
import type pg from 'pg';

export interface PlatformEventInput {
  readonly name: string;
  readonly occurredAtMs: UnixMs;
  readonly accountId: string | null;
  readonly organizationId: string | null;
  readonly regionId: string | null;
  readonly source: string;
  readonly propsJson: string;
  readonly nowMs: UnixMs;
}

/** Storage of product measurement events: append, count, and drop what is past retention. */
export class CloudEventStore {
  constructor(
    private readonly pool: pg.Pool,
    private readonly nextId: () => UuidV7,
  ) {}

  async append(event: PlatformEventInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO platform_events (id, created_at_ms, updated_at_ms, name, occurred_at_ms,
              account_id, event_organization_id, region_id, source, props_json)
       VALUES ($1, $2, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        this.nextId(),
        event.nowMs,
        event.name,
        event.occurredAtMs,
        event.accountId,
        event.organizationId,
        event.regionId,
        event.source,
        event.propsJson,
      ],
    );
  }

  /** Events of one name in a period, for the first reports and for tests. */
  async count(params: {
    readonly name: string;
    readonly fromMs: UnixMs;
    readonly toMs: UnixMs;
    readonly organizationId?: string;
  }): Promise<number> {
    const res = await this.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM platform_events
        WHERE name = $1 AND occurred_at_ms >= $2 AND occurred_at_ms < $3
          AND ($4::uuid IS NULL OR event_organization_id = $4::uuid)`,
      [params.name, params.fromMs, params.toMs, params.organizationId ?? null],
    );
    return Number(res.rows[0]?.n ?? 0);
  }

  async purgeOlderThan(beforeMs: UnixMs): Promise<number> {
    const res = await this.pool.query('DELETE FROM platform_events WHERE occurred_at_ms < $1', [
      beforeMs,
    ]);
    return res.rowCount ?? 0;
  }
}
