import { createHash } from 'node:crypto';
import type { PlatformLocale } from '@mezon/contracts';
import type {
  MessageCap,
  MessageLogCategory,
  MessageLogEntry,
  MessageReservation,
} from '@mezon/db-cloud';
import { type UnixMs, unixMsFromBigInt } from '@mezon/domain';
import type { SettingsService } from '../settings/settings-service.js';
import {
  MESSAGING_SETTINGS,
  type TemplateDefinition,
  fillTemplate,
  isQuietTime,
} from './templates.js';

const MINUTE_MS = 60_000n;
const DAY_MS = 86_400_000n;
const WEEK_MS = 7n * DAY_MS;
/** A send that has not finished after this long is taken for dead (see `MessageCap`). */
const PENDING_GRACE_MS = 10n * MINUTE_MS;

/**
 * What a message is for decides which rules apply (specification section 12.2):
 * `security` (codes) and `transactional` (orders, bills, document deadlines) always go;
 * `marketing` needs consent, waits out the quiet hours and is limited per week.
 */
export type MessageCategory = MessageLogCategory;
export type MessageChannel = 'sms' | 'telegram' | 'push' | 'in_app';

export interface OutboundMessage {
  /** Phone number, Telegram chat id, push token or account id, as the channel needs. */
  readonly address: string;
  readonly text: string;
  /** The `messaging.sender_name` setting (SMS alpha name). */
  readonly senderName: string;
  readonly locale: PlatformLocale;
  readonly category: MessageCategory;
}

/**
 * The one seam between the rules and whoever delivers. Connecting a provider means writing one
 * class with this shape and handing it to the dispatcher; `send` throws when the provider
 * refuses the message.
 */
export interface MessageChannelAdapter {
  readonly channel: MessageChannel;
  send(message: OutboundMessage): Promise<{ readonly providerMessageId?: string | null }>;
}

export interface MessageRecipient {
  readonly accountId?: string | null;
  readonly address: string;
  readonly locale: PlatformLocale;
  /** Quiet hours and the time zone may differ by region. */
  readonly regionId?: string | null;
  /** Marketing goes only to people who agreed to it; anything but `true` is a no. */
  readonly marketingConsent?: boolean;
}

/** `sender` is filled in from the sender name setting unless the caller gives one. */
export type TemplateValues<V extends string> = Readonly<
  Record<Exclude<V, 'sender'>, string | number>
> &
  Partial<Readonly<Record<'sender', string>>>;

export interface SendRequest<V extends string> {
  readonly category: MessageCategory;
  readonly channel: MessageChannel;
  readonly template: TemplateDefinition<V>;
  readonly values: TemplateValues<V>;
  readonly recipient: MessageRecipient;
  /** The same key never sends twice; a failed attempt may be repeated with it. */
  readonly idempotencyKey?: string;
}

export type SendResult =
  | { readonly status: 'sent'; readonly logId: string; readonly providerMessageId: string | null }
  | { readonly status: 'failed'; readonly logId: string; readonly error: string }
  | { readonly status: 'duplicate'; readonly logId: string }
  | {
      readonly status: 'held';
      readonly reason: 'quiet_hours';
      readonly logId: string;
      /** Try again at this moment. */
      readonly notBeforeMs: UnixMs;
    }
  | {
      readonly status: 'rejected';
      readonly reason: 'disabled' | 'no_channel' | 'no_consent' | 'weekly_cap';
      readonly logId: string | null;
    };

/** The part of `CloudMessageLogStore` the dispatcher needs. */
export interface MessageLogPort {
  reserve(
    entry: MessageLogEntry,
    options?: { readonly idempotencyKey?: string | null; readonly cap?: MessageCap },
  ): Promise<MessageReservation>;
  recordUnsent(
    entry: MessageLogEntry,
    outcome: {
      readonly status: 'held' | 'rejected';
      readonly reason: string;
      readonly notBeforeMs?: UnixMs | null;
    },
  ): Promise<string>;
  markSent(id: string, providerMessageId: string | null, nowMs: UnixMs): Promise<void>;
  markFailed(id: string, error: string, nowMs: UnixMs): Promise<void>;
  purgeOlderThan(beforeMs: UnixMs): Promise<number>;
}

const minutesOf = (hhmm: string): bigint =>
  BigInt(Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)));

const mod = (value: bigint, by: bigint): bigint => ((value % by) + by) % by;

/** Minute of the local day for a moment, given the offset from UTC in minutes. */
export function localMinuteOfDay(nowMs: UnixMs, utcOffsetMin: number): number {
  return Number(mod(BigInt(nowMs) / MINUTE_MS + BigInt(utcOffsetMin), 1440n));
}

/** The moment the quiet window that holds `nowMs` ends. */
export function quietEndsAtMs(nowMs: UnixMs, utcOffsetMin: number, quietTo: string): UnixMs {
  const minuteStart = (BigInt(nowMs) / MINUTE_MS) * MINUTE_MS;
  const local = BigInt(localMinuteOfDay(nowMs, utcOffsetMin));
  const wait = mod(minutesOf(quietTo) - local, 1440n);
  return unixMsFromBigInt(minuteStart + wait * MINUTE_MS);
}

/** What the log knows a recipient by: the account, or a hash of the address without one. */
export function recipientKeyOf(channel: MessageChannel, recipient: MessageRecipient): string {
  if (recipient.accountId) return `account:${recipient.accountId}`;
  return `addr:${createHash('sha256').update(`${channel}:${recipient.address}`).digest('hex')}`;
}

/** Last four characters of a phone number; nothing for other channels. */
function addressHintOf(channel: MessageChannel, address: string): string {
  return channel === 'sms' ? address.slice(-4) : '';
}

/**
 * The single sender. Every message the platform sends on its own goes through `send`, which
 * applies the rules that are settings (sender name, marketing quiet hours, weekly marketing
 * limit, the editable text) and writes the outcome to the send log.
 *
 * The sign-in code keeps its own path in the identity module and does not pass through here.
 */
export class MessageDispatcher {
  private readonly adapters = new Map<MessageChannel, MessageChannelAdapter>();

  constructor(
    private readonly deps: {
      readonly log: MessageLogPort;
      readonly settings: SettingsService;
      readonly clock: { nowMs(): UnixMs };
      readonly adapters?: readonly MessageChannelAdapter[];
      /** A send that went out but could not be written down is reported here, not thrown. */
      readonly onError?: (err: unknown, logId: string) => void;
    },
  ) {
    for (const adapter of deps.adapters ?? []) this.adapters.set(adapter.channel, adapter);
  }

  async send<V extends string>(request: SendRequest<V>): Promise<SendResult> {
    const { settings, log, clock } = this.deps;
    const { category, channel, recipient, template } = request;
    if (!(await settings.get(MESSAGING_SETTINGS.dispatchEnabled))) {
      return { status: 'rejected', reason: 'disabled', logId: null };
    }

    const nowMs = clock.nowMs();
    const context = { regionId: recipient.regionId ?? null };
    const entry: MessageLogEntry = {
      category,
      channel,
      templateKey: template.setting.key,
      locale: recipient.locale,
      accountId: recipient.accountId ?? null,
      recipientKey: recipientKeyOf(channel, recipient),
      addressHint: addressHintOf(channel, recipient.address),
      regionId: recipient.regionId ?? null,
      nowMs,
    };
    const reject = async (reason: 'no_channel' | 'no_consent' | 'weekly_cap') =>
      ({
        status: 'rejected',
        reason,
        logId: await log.recordUnsent(entry, { status: 'rejected', reason }),
      }) as const;

    const adapter = this.adapters.get(channel);
    if (!adapter) return reject('no_channel');

    let cap: MessageCap | undefined;
    if (category === 'marketing') {
      if (recipient.marketingConsent !== true) return reject('no_consent');
      const [quietFrom, quietTo, utcOffsetMin, maxPerWeek] = await Promise.all([
        settings.get(MESSAGING_SETTINGS.marketingQuietFrom, context),
        settings.get(MESSAGING_SETTINGS.marketingQuietTo, context),
        settings.get(MESSAGING_SETTINGS.utcOffsetMin, context),
        settings.get(MESSAGING_SETTINGS.marketingMaxPerWeek),
      ]);
      if (isQuietTime(localMinuteOfDay(nowMs, utcOffsetMin), quietFrom, quietTo)) {
        const notBeforeMs = quietEndsAtMs(nowMs, utcOffsetMin, quietTo);
        const logId = await log.recordUnsent(entry, {
          status: 'held',
          reason: 'quiet_hours',
          notBeforeMs,
        });
        return { status: 'held', reason: 'quiet_hours', logId, notBeforeMs };
      }
      if (maxPerWeek <= 0) return reject('weekly_cap');
      const now = BigInt(nowMs);
      cap = {
        max: maxPerWeek,
        sinceMs: unixMsFromBigInt(now > WEEK_MS ? now - WEEK_MS : 0n),
        pendingSinceMs: unixMsFromBigInt(now > PENDING_GRACE_MS ? now - PENDING_GRACE_MS : 0n),
      };
    }

    const [senderName, texts] = await Promise.all([
      settings.get(MESSAGING_SETTINGS.senderName),
      settings.get(template.setting, context),
    ]);
    const text = fillTemplate<string>(texts[recipient.locale], {
      sender: senderName,
      ...request.values,
    });

    const reservation = await log.reserve(entry, {
      idempotencyKey: request.idempotencyKey ?? null,
      ...(cap ? { cap } : {}),
    });
    if (reservation.kind === 'cap_reached') return reject('weekly_cap');
    if (reservation.kind === 'duplicate') return { status: 'duplicate', logId: reservation.id };

    const logId = reservation.id;
    let providerMessageId: string | null;
    try {
      const accepted = await adapter.send({
        address: recipient.address,
        text,
        senderName,
        locale: recipient.locale,
        category,
      });
      providerMessageId = accepted.providerMessageId ?? null;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await log.markFailed(logId, error, clock.nowMs());
      return { status: 'failed', logId, error };
    }
    try {
      await log.markSent(logId, providerMessageId, clock.nowMs());
    } catch (err) {
      // The message is out; saying "failed" here would make the caller send it again.
      this.deps.onError?.(err, logId);
    }
    return { status: 'sent', logId, providerMessageId };
  }

  /** Drops log rows older than the retention setting; returns how many rows went. */
  async purgeExpired(): Promise<number> {
    const days = await this.deps.settings.get(MESSAGING_SETTINGS.logRetentionDays);
    const before = BigInt(this.deps.clock.nowMs()) - BigInt(days) * DAY_MS;
    return this.deps.log.purgeOlderThan(unixMsFromBigInt(before < 0n ? 0n : before));
  }
}
