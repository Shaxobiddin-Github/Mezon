import { ClientPlatformSchema, CodeChannelSchema } from '@mezon/contracts';
import type { CloudEventStore } from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import { z } from 'zod';
import { defineSetting } from '../settings/registry.js';
import type { SettingsService } from '../settings/settings-service.js';

const DAY_MS = 86_400_000n;

/** A thing worth counting. The schema keeps personal data out: props are small and typed. */
export interface PlatformEventDefinition<P> {
  readonly name: string;
  readonly props: z.ZodType<P>;
}

function defineEvent<P>(name: string, props: z.ZodType<P>): PlatformEventDefinition<P> {
  return { name, props };
}

const platformProp = z.strictObject({ platform: ClientPlatformSchema });
const noProps = z.strictObject({});

/**
 * Events recorded in phase 0. Kassa and delivery add theirs (first sale, order delivered) as
 * those modules arrive; a report can only use what is listed here.
 */
export const PLATFORM_EVENTS = {
  loginCodeRequested: defineEvent(
    'login_code.requested',
    z.strictObject({ channel: CodeChannelSchema }),
  ),
  accountCreated: defineEvent('account.created', platformProp),
  accountSignedIn: defineEvent('account.signed_in', platformProp),
  /** 12.15: the personal-data journal counts deletion and export requests. */
  accountDeletion: defineEvent(
    'account.deletion',
    z.strictObject({ step: z.enum(['requested', 'cancelled', 'erased', 'exported']) }),
  ),
  merchantProfileSaved: defineEvent(
    'merchant.profile_saved',
    z.strictObject({ businessTypeKey: z.string().max(40), isNew: z.boolean() }),
  ),
  branchProfileSaved: defineEvent('branch.profile_saved', noProps),
  branchHoursSaved: defineEvent('branch.hours_saved', noProps),
  driverApplicationSubmitted: defineEvent(
    'driver.application_submitted',
    z.strictObject({ transport: z.string().max(20) }),
  ),
  driverApplicationDecided: defineEvent(
    'driver.application_decided',
    z.strictObject({ decision: z.enum(['approved', 'rejected', 'blocked', 'unblocked']) }),
  ),
} as const;

export const EVENT_SETTINGS = {
  enabled: defineSetting({
    key: 'metrics.events.enabled',
    group: "O'lchov",
    title: "O'lchov hodisalarini yozish",
    schema: z.boolean(),
    defaultValue: true,
    scopes: [],
  }),
  retentionDays: defineSetting({
    key: 'metrics.events.retention_days',
    group: "O'lchov",
    title: "O'lchov hodisalarini saqlash muddati (kun)",
    schema: z.number().int().min(30).max(3650),
    defaultValue: 400,
    scopes: [],
  }),
} as const;

export interface EventContext {
  readonly accountId?: string | null;
  readonly organizationId?: string | null;
  readonly regionId?: string | null;
  /** `server` unless the event came from a client app. */
  readonly source?: string;
  /** When it happened, if not now (an event queued offline). */
  readonly occurredAtMs?: UnixMs;
}

/**
 * Writes measurement events. Measuring must never break the thing being measured, so
 * `record` does not throw: a failed write is reported to `onError` and the request goes on.
 */
export class EventRecorder {
  constructor(
    private readonly deps: {
      readonly store: CloudEventStore;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
      readonly onError?: (err: unknown, eventName: string) => void;
    },
  ) {}

  async record<P>(
    definition: PlatformEventDefinition<P>,
    props: P,
    context: EventContext = {},
  ): Promise<void> {
    try {
      if (!(await this.deps.settings.get(EVENT_SETTINGS.enabled))) return;
      const parsed = definition.props.parse(props);
      const nowMs = this.deps.clock.nowMs();
      await this.deps.store.append({
        name: definition.name,
        occurredAtMs: context.occurredAtMs ?? nowMs,
        accountId: context.accountId ?? null,
        organizationId: context.organizationId ?? null,
        regionId: context.regionId ?? null,
        source: context.source ?? 'server',
        propsJson: JSON.stringify(parsed),
        nowMs,
      });
    } catch (err) {
      this.deps.onError?.(err, definition.name);
    }
  }

  /** Drops events older than the retention setting; returns how many rows went. */
  async purgeExpired(): Promise<number> {
    const days = await this.deps.settings.get(EVENT_SETTINGS.retentionDays);
    const before = BigInt(this.deps.clock.nowMs()) - BigInt(days) * DAY_MS;
    return this.deps.store.purgeOlderThan(unixMsFromBigInt(before < 0n ? 0n : before));
  }
}
