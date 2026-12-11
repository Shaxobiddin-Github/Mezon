import { randomInt } from 'node:crypto';
import type {
  AccountDeletionBlockerDto,
  AccountDeletionRequestDto,
  AccountDeletionStatusResponseDto,
  ClientPlatform,
} from '@mezon/contracts';
import type { AccountDeletionRequestRow, AccountDeletionStore } from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { z } from 'zod';
import { defineSetting } from '../settings/registry.js';
import type { SettingsService } from '../settings/settings-service.js';
import type { AuthenticatedAccount } from './identity-service.js';

const DAY_MS = 86_400_000n;

/**
 * Specification 12.15 gives 30 days to change one's mind; the number is a default, not a
 * decision, so it is a setting. 0 means "erase at the next run of the job".
 */
export const ACCOUNT_DELETION_SETTINGS = {
  coolingDays: defineSetting({
    key: 'identity.deletion.cooling_days',
    group: 'Kirish va xavfsizlik',
    title: "Hisobni o'chirish so'rovidan keyin qayta tiklash muddati (kun)",
    schema: z.number().int().min(0).max(365),
    defaultValue: 30,
    scopes: [],
  }),
} as const;

/**
 * A module that keeps data about a person (addresses, orders, a driver profile) takes part in
 * deletion and export by registering one of these, so this file never has to know its tables.
 * All three parts are optional.
 */
export interface AccountDataParticipant {
  /** Name of this module's section in the export file: `addresses`, `orders`. */
  readonly key: string;
  /** What must be closed before the account can go: an order on its way, an unpaid debt. */
  blockers?(accountId: UuidV7): Promise<readonly AccountDeletionBlockerDto[]>;
  /** The person's own data in this module, as plain JSON values. */
  exportData?(accountId: UuidV7): Promise<unknown>;
  /**
   * Removes what identifies the person and keeps what the law requires (order and payment
   * records, no longer tied to a name). Must be safe to run twice: a failed run is repeated.
   */
  erase?(accountId: UuidV7, nowMs: UnixMs): Promise<void>;
}

export type AccountDeletionErrorCode =
  'DELETION_BLOCKED' | 'PHONE_MISMATCH' | 'NO_DELETION_REQUEST';

export class AccountDeletionError extends Error {
  constructor(
    readonly code: AccountDeletionErrorCode,
    readonly statusCode: number,
    message: string,
    readonly blockers: readonly AccountDeletionBlockerDto[] = [],
  ) {
    super(message);
    this.name = 'AccountDeletionError';
  }
}

export type AccountDeletionEvent =
  | { readonly name: 'requested' | 'cancelled' | 'exported'; readonly accountId: string }
  | { readonly name: 'erased'; readonly accountId: string };

export interface AccountDeletionServiceDeps {
  readonly store: AccountDeletionStore;
  readonly settings: SettingsService;
  readonly participants?: readonly AccountDataParticipant[];
  readonly idGen: { nextId(): UuidV7 };
  readonly clock: { nowMs(): UnixMs };
  /** Told about things worth counting; must not throw. */
  readonly onEvent?: (event: AccountDeletionEvent) => void;
  /** A failed erase is retried at the next run; this is where it gets logged. Must not throw. */
  readonly onError?: (err: unknown, accountId: string) => void;
  /** Tests only: a fixed placeholder instead of a random one. */
  readonly placeholderPhone?: () => string;
}

export interface AccountExportFile {
  readonly formatVersion: 1;
  readonly exportedAtMs: number;
  readonly account: Record<string, unknown>;
  readonly phoneHistory: readonly Record<string, unknown>[];
  readonly memberships: readonly Record<string, unknown>[];
  readonly sessions: readonly Record<string, unknown>[];
  readonly deletionRequests: readonly Record<string, unknown>[];
  /** One entry per module that keeps data about the person. */
  readonly sections: Record<string, unknown>;
}

const num = (v: bigint | null): number | null => (v === null ? null : Number(v));

function toRequestDto(row: AccountDeletionRequestRow): AccountDeletionRequestDto {
  return {
    requestedAtMs: Number(row.requestedAtMs),
    executeAfterMs: Number(row.executeAfterMs),
  };
}

/**
 * A number nobody can have: +999 is not a country code. The archived account keeps a number in
 * the right shape (the column requires one) without keeping the person's.
 */
function randomPlaceholderPhone(): string {
  const tail = Array.from({ length: 12 }, () => String(randomInt(10))).join('');
  return `+999${tail}`;
}

export class AccountDeletionService {
  constructor(private readonly deps: AccountDeletionServiceDeps) {}

  private get participants(): readonly AccountDataParticipant[] {
    return this.deps.participants ?? [];
  }

  /** What is in the way right now. Owning an organization is: it has to be handed over first. */
  private async blockers(
    accountId: UuidV7,
    memberships: AuthenticatedAccount['memberships'],
  ): Promise<AccountDeletionBlockerDto[]> {
    const found: AccountDeletionBlockerDto[] = [];
    const owned = memberships.filter((m) => m.kind === 'org_owner' && m.status === 'active');
    if (owned.length > 0) found.push({ code: 'organization_owner', count: owned.length });
    for (const participant of this.participants) {
      if (participant.blockers) found.push(...(await participant.blockers(accountId)));
    }
    return found;
  }

  async status(auth: AuthenticatedAccount): Promise<AccountDeletionStatusResponseDto> {
    const [request, blockers, coolingDays] = await Promise.all([
      this.deps.store.getOpenRequest(auth.account.id),
      this.blockers(auth.account.id, auth.memberships),
      this.deps.settings.get(ACCOUNT_DELETION_SETTINGS.coolingDays),
    ]);
    return { request: request ? toRequestDto(request) : null, blockers, coolingDays };
  }

  /**
   * Opens the request and signs the person out everywhere. Nothing is erased yet. Asking twice
   * returns the request that is already open (its date does not move).
   */
  async request(
    auth: AuthenticatedAccount,
    input: { readonly confirmPhone: string; readonly platform: ClientPlatform },
  ): Promise<AccountDeletionRequestDto> {
    const { store, settings, idGen, clock } = this.deps;
    if (input.confirmPhone !== auth.account.phone) {
      throw new AccountDeletionError(
        'PHONE_MISMATCH',
        400,
        'The number does not match the account',
      );
    }
    const existing = await store.getOpenRequest(auth.account.id);
    if (existing) return toRequestDto(existing);

    const blockers = await this.blockers(auth.account.id, auth.memberships);
    if (blockers.length > 0) {
      throw new AccountDeletionError(
        'DELETION_BLOCKED',
        409,
        'Something has to be closed before the account can be deleted',
        blockers,
      );
    }
    const nowMs = clock.nowMs();
    const coolingDays = await settings.get(ACCOUNT_DELETION_SETTINGS.coolingDays);
    const created = await store.createRequest({
      id: idGen.nextId(),
      accountId: auth.account.id,
      executeAfterMs: unixMsFromBigInt(BigInt(nowMs) + BigInt(coolingDays) * DAY_MS),
      source: input.platform,
      nowMs,
    });
    // Null = a second tap got there first; that request is the one in force.
    const row = created ?? (await store.getOpenRequest(auth.account.id));
    if (!row) throw new Error('Deletion request missing right after it was created');
    if (created) this.deps.onEvent?.({ name: 'requested', accountId: auth.account.id });
    return toRequestDto(row);
  }

  /** "Restore my account": the person signed in again before the date and changed their mind. */
  async cancel(auth: AuthenticatedAccount): Promise<void> {
    const cancelled = await this.deps.store.cancelOpenRequest(
      auth.account.id,
      this.deps.clock.nowMs(),
    );
    if (!cancelled) {
      throw new AccountDeletionError('NO_DELETION_REQUEST', 404, 'There is no deletion request');
    }
    this.deps.onEvent?.({ name: 'cancelled', accountId: auth.account.id });
  }

  /** The person's own data as one JSON document. */
  async exportData(auth: AuthenticatedAccount): Promise<AccountExportFile> {
    const data = await this.deps.store.readPersonalData(auth.account.id);
    if (!data) throw new Error('Account missing during export');
    const sections: Record<string, unknown> = {};
    for (const participant of this.participants) {
      if (participant.exportData) {
        sections[participant.key] = await participant.exportData(auth.account.id);
      }
    }
    this.deps.onEvent?.({ name: 'exported', accountId: auth.account.id });
    return {
      formatVersion: 1,
      exportedAtMs: Number(this.deps.clock.nowMs()),
      account: {
        id: data.account.id,
        phone: data.account.phone,
        displayName: data.account.displayName,
        locale: data.account.locale,
        status: data.account.status,
        createdAtMs: Number(data.account.createdAtMs),
        lastLoginAtMs: num(data.account.lastLoginAtMs),
      },
      phoneHistory: data.phoneHistory.map((h) => ({
        phone: h.phone,
        fromMs: Number(h.fromMs),
        toMs: num(h.toMs),
      })),
      memberships: data.memberships.map((m) => ({
        kind: m.kind,
        status: m.status,
        organizationId: m.organizationId,
        createdAtMs: Number(m.createdAtMs),
      })),
      sessions: data.sessions.map((s) => ({
        platform: s.platform,
        deviceName: s.deviceName,
        createdAtMs: Number(s.createdAtMs),
        lastSeenAtMs: Number(s.lastSeenAtMs),
        revokedAtMs: num(s.revokedAtMs),
      })),
      deletionRequests: data.deletionRequests.map((r) => ({
        requestedAtMs: Number(r.requestedAtMs),
        executeAfterMs: Number(r.executeAfterMs),
        cancelledAtMs: num(r.cancelledAtMs),
        executedAtMs: num(r.executedAtMs),
      })),
      sections,
    };
  }

  /**
   * Carries out the requests whose waiting time is over. Called on a timer. One account failing
   * (a module's erase threw) does not stop the others: it stays due and is tried again next run.
   */
  async runDue(limit = 100): Promise<{ readonly erased: number; readonly failed: number }> {
    const { store, clock } = this.deps;
    let erased = 0;
    let failed = 0;
    for (const accountId of await store.listDue(clock.nowMs(), limit)) {
      try {
        // Something that appeared during the waiting time (a new order, an organization handed
        // to this person) holds the deletion back until it is closed.
        const data = await store.readPersonalData(accountId);
        let held =
          data?.memberships.some((m) => m.kind === 'org_owner' && m.status === 'active') ?? false;
        for (const participant of this.participants) {
          if (held) break;
          if (participant.blockers && (await participant.blockers(accountId)).length > 0) {
            held = true;
            break;
          }
        }
        if (held) continue;
        const nowMs = clock.nowMs();
        for (const participant of this.participants) {
          if (participant.erase) await participant.erase(accountId, nowMs);
        }
        const done = await store.eraseAccount({
          accountId,
          placeholderPhone: (this.deps.placeholderPhone ?? randomPlaceholderPhone)(),
          nowMs,
        });
        if (done) {
          await store.deleteLoginCodesForPhone(done.erasedPhone);
          erased += 1;
          this.deps.onEvent?.({ name: 'erased', accountId });
        }
      } catch (err) {
        failed += 1;
        this.deps.onError?.(err, accountId);
      }
    }
    return { erased, failed };
  }
}

/** Runs `runDue` on a timer, the way the Telegram scheduler does. */
export class AccountDeletionJob {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly service: AccountDeletionService,
    private readonly onError?: (err: unknown) => void,
  ) {}

  start(intervalMs = 60 * 60 * 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.service.runDue();
    } catch (err) {
      this.onError?.(err);
    } finally {
      this.running = false;
    }
  }
}
