import type {
  BusinessModuleInfoDto,
  BusinessTypeDto,
  SaveBusinessTypeRequestDto,
} from '@mezon/contracts';
import type { DriverReviewDetailResponseDto, DriverReviewListItemDto } from '@mezon/contracts';
/**
 * Client of the platform superadmin API (`/api/v1/platform/*`). Deliberately separate from the
 * cabinet's client: another token, another refresh cookie, another CSRF header. The access token
 * lives in memory only.
 */
/** A text in the languages it was written in (`uz-Latn` always, the others when present). */
export type PlatformLegalText = Readonly<Record<string, string>>;

/** One version of a legal document, without its text. */
export interface PlatformLegalVersion {
  readonly id: string;
  readonly kind: string;
  readonly version: number;
  readonly status: 'draft' | 'published' | 'withdrawn';
  readonly title: PlatformLegalText;
  readonly changeSummary: PlatformLegalText;
  readonly contentHash: string;
  readonly requiresReconsent: boolean;
  readonly effectiveFromMs: number | null;
  readonly createdAtMs: number;
  readonly createdByName: string;
  readonly publishedAtMs: number | null;
  readonly publishedByName: string | null;
  readonly withdrawnAtMs: number | null;
}

export class PlatformApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'PlatformApiError';
  }
}

/** The panel's address inside the one domain. */
export const PLATFORM_PATH = '/admin';

export function isCodeRequired(err: unknown): boolean {
  return err instanceof PlatformApiError && err.code === 'TOTP_REQUIRED';
}

export type PlatformRole = 'superadmin' | 'support' | 'viewer';

export interface PlatformAdmin {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly role: PlatformRole;
}

const ROLE_RANK: Readonly<Record<string, number>> = { viewer: 0, support: 1, superadmin: 2 };

export interface PlatformTotals {
  readonly organizations: number;
  readonly blockedOrganizations: number;
  readonly stores: number;
  readonly users: number;
  readonly activeDevices: number;
}

/** What needs an operator's eye right now (see the cloud's `PlatformAttention`). */
export interface PlatformAttention {
  readonly silentDevicesCount: number;
  readonly silentDevices: ReadonlyArray<{
    readonly organizationId: string;
    readonly organizationName: string;
    readonly storeName: string;
    readonly deviceName: string;
    readonly lastSeenAtMs: number;
  }>;
  readonly expiringLicencesCount: number;
  readonly expiringLicences: ReadonlyArray<{
    readonly organizationId: string;
    readonly organizationName: string;
    readonly plan: string;
    readonly validUntilMs: number;
  }>;
  readonly lockedUsers: number;
  readonly newOrganizations: number;
  readonly failedStaffLogins: number;
}

export interface PlatformStaffMember {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly status: string;
  readonly role: PlatformRole;
  readonly lastLoginAtMs: number | null;
  readonly self: boolean;
}

/** Sent back exactly once, when a staff account is created or reset. */
export interface PlatformStaffCredentials {
  readonly login: string;
  readonly password: string;
  readonly totpSecret: string;
  readonly totpUri: string;
}

/** How the service itself is doing; `warnings` are codes the server decided on. */
export interface PlatformHealth {
  readonly api: { readonly uptimeSec: number; readonly memoryMb: number; readonly node: string };
  readonly database: {
    readonly ok: boolean;
    readonly latencyMs?: number;
    readonly sizeBytes?: number | null;
    readonly connections?: number | null;
    readonly maxConnections?: number | null;
    readonly version?: string | null;
  };
  readonly warnings: readonly string[];
}

/** Where a setting's value applies: the whole platform, one region or one organization. */
export interface PlatformSettingScope {
  readonly kind: 'platform' | 'region' | 'organization';
  readonly id: string | null;
}

export interface PlatformRegion {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: string;
  readonly code: string;
  readonly names: Readonly<Record<string, string>>;
  readonly status: string;
}

/** One saved change of a setting at one scope. A `null` value removed the override. */
export interface PlatformSettingChange {
  readonly id: string;
  readonly value: unknown;
  readonly effectiveFromMs: number;
  readonly createdAtMs: number;
  readonly changedByName: string;
  readonly note: string | null;
  readonly cancelledAtMs: number | null;
}

/** One changeable value of the platform, with what is in force now (see the cloud's `SettingView`). */
export interface PlatformSettingView {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  /** The scopes, besides the platform, this value can be set for. */
  readonly scopes: readonly string[];
  readonly minNoticeDays: number | null;
  readonly defaultValue: unknown;
  readonly value: unknown;
  readonly source: string;
  readonly pending: ReadonlyArray<{
    readonly id: string;
    readonly scope: PlatformSettingScope;
    readonly value: unknown;
    readonly effectiveFromMs: number;
    readonly changedByName: string;
  }>;
}

/** A provider credential: only whether it is set, never its value. */
export interface PlatformSecretView {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  readonly scope: { readonly kind: string; readonly id: string | null };
  readonly scopes: readonly string[];
  readonly isSet: boolean;
  readonly updatedAtMs: number | null;
  readonly changedByName: string | null;
}

export interface PlatformOrganization {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly createdAtMs: number;
  readonly stores: number;
  readonly users: number;
  readonly activeDevices: number;
  readonly lastDeviceSeenAtMs: number | null;
  readonly licencePlan: string | null;
  readonly licenceValidUntilMs: number | null;
}

export interface PlatformUser {
  readonly id: string;
  readonly organizationId?: string;
  readonly organizationName?: string;
  readonly username: string;
  readonly login: string | null;
  readonly role: string;
  readonly status: string;
  readonly lockedUntilMs: number | null;
  readonly createdAtMs: number;
  readonly activeSessions: number;
  readonly lastSessionAtMs: number | null;
}

export interface PlatformDevice {
  readonly id: string;
  readonly storeId: string;
  readonly name: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly status: string;
  readonly lastSeenAtMs: number;
}

export interface PlatformOrganizationDetail {
  readonly organization: {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly createdAtMs: number;
  };
  readonly stores: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly code: string;
    readonly isActive: boolean;
  }>;
  readonly users: readonly PlatformUser[];
  readonly devices: readonly PlatformDevice[];
  readonly licence: {
    readonly state: string;
    readonly plan: string | null;
    readonly endsAtMs: number | null;
    readonly daysLeft: number | null;
    readonly invalidLicence: boolean;
    readonly usage: { readonly stores: number; readonly devices: number };
  };
  readonly invoices: ReadonlyArray<{
    readonly period: string;
    readonly plan: string;
    readonly amountTiyin: string;
    readonly status: string;
    readonly paidAtMs: number | null;
  }>;
}

export interface PlatformShift {
  readonly id: string;
  readonly login: string;
  readonly name: string;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
  readonly endedBy: 'self' | 'superadmin' | null;
  readonly onBreak: boolean;
  readonly workedMs: number;
  readonly breakMs: number;
  readonly breakCount: number;
  readonly idleMarks: number;
  readonly idleMs: number;
  readonly long: boolean;
}

export interface PlatformOwnShift {
  readonly shift: PlatformShift | null;
  readonly idleMinutes: number;
}

export interface PlatformStaffWorkRow {
  readonly login: string;
  readonly name: string;
  readonly role: PlatformRole;
  readonly status: string;
  readonly onShift: boolean;
  readonly onBreak: boolean;
  readonly shifts: number;
  readonly workedMs: number;
  readonly breakMs: number;
  readonly idleMarks: number;
  readonly idleMs: number;
  readonly actions: number;
  readonly supportNotes: number;
  readonly userHelp: number;
  readonly actionsPerHour: number | null;
  readonly overloaded: boolean;
}

export interface PlatformStaffWork {
  readonly fromMs: number;
  readonly toMs: number;
  readonly targets: {
    readonly idleMinutes: number;
    readonly longShiftHours: number;
    readonly firstResponseMinutes: number;
    readonly resolveHoursNormal: number;
    readonly resolveHoursUrgent: number;
    readonly reopenDays: number;
    readonly actionsPerHourLimit: number;
  };
  readonly staff: PlatformStaffWorkRow[];
  readonly shifts: PlatformShift[];
}

export interface PlatformAuditEntry {
  readonly id: string;
  readonly createdAtMs: number;
  readonly adminLogin: string;
  readonly action: string;
  readonly outcome: string;
  readonly targetOrgId: string | null;
  readonly targetType: string | null;
  readonly targetId: string | null;
  readonly ip: string;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
}

export interface PlatformEnterResult {
  readonly accessToken: string;
  readonly organization: { readonly id: string; readonly name: string };
  readonly user: {
    readonly id: string;
    readonly organizationId: string;
    readonly role: 'owner';
    readonly name: string;
  };
}

const CSRF_HEADERS = { 'X-Mezon-Platform': '1', Accept: 'application/json' };

export interface PlatformTicket {
  readonly id: string;
  readonly code: string;
  readonly typeKey: string;
  readonly statusKey: string;
  readonly statusCategory: 'open' | 'waiting' | 'closed';
  readonly title: string;
  readonly subjectType: string | null;
  readonly subjectId: string | null;
  readonly createdAtMs: number;
  readonly lastActivityAtMs: number;
  readonly resolvedAtMs: number | null;
  readonly requester: {
    readonly kind: 'customer' | 'merchant' | 'courier' | 'guest';
    readonly accountId: string | null;
    readonly name: string | null;
    readonly phone: string | null;
  };
  readonly organizationId: string | null;
  readonly assignee: { readonly id: string; readonly name: string | null } | null;
  readonly sla: {
    readonly firstResponseDueMs: number | null;
    readonly firstRespondedAtMs: number | null;
    readonly resolveDueMs: number | null;
    readonly paused: boolean;
    readonly firstResponseBreached: boolean;
    readonly resolveBreached: boolean;
  };
}

export interface PlatformTicketEvent {
  readonly id: string;
  readonly kind: string;
  readonly actorKind: string;
  readonly actorName: string | null;
  readonly visibility: string;
  readonly text: string | null;
  readonly attachments: ReadonlyArray<{ readonly ref: string; readonly name?: string }>;
  readonly meta: Readonly<Record<string, unknown>>;
  readonly atMs: number;
}

export interface PlatformTicketCatalog {
  readonly types: ReadonlyArray<{
    readonly key: string;
    readonly titleUz: string;
    readonly titleRu: string;
  }>;
  readonly statuses: ReadonlyArray<{
    readonly key: string;
    readonly titleUz: string;
    readonly titleRu: string;
    readonly category: 'open' | 'waiting' | 'closed';
  }>;
}

export interface PlatformTicketQuery {
  readonly category?: 'open' | 'waiting' | 'closed';
  readonly assignee?: 'me' | 'none';
  readonly overdue?: boolean;
  readonly search?: string;
  readonly before?: number;
}

export class PlatformApiClient {
  private accessToken: string | null = null;
  private onUnauthorized: (() => void) | null = null;
  private refreshing: Promise<PlatformAdmin> | null = null;
  private role: PlatformRole = 'viewer';

  /**
   * Whether the signed-in staff member's role reaches `need`. Only decides what the panel shows:
   * the server checks every request by itself.
   */
  can(need: PlatformRole): boolean {
    return (ROLE_RANK[this.role] ?? 0) >= (ROLE_RANK[need] ?? 2);
  }
  private codePrompt: ((wrong: boolean) => string | null) | null = null;

  setOnUnauthorized(callback: () => void): void {
    this.onUnauthorized = callback;
  }

  private async request<T>(endpoint: string, init: RequestInit = {}, retry = true): Promise<T> {
    return (await this.send(endpoint, init, 'application/json', retry)).json() as Promise<T>;
  }

  private async send(
    endpoint: string,
    init: RequestInit,
    accept: string,
    retry = true,
  ): Promise<Response> {
    const headers = new Headers(init.headers ?? {});
    headers.set('Accept', accept);
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');
    if (this.accessToken) headers.set('Authorization', `Bearer ${this.accessToken}`);

    const res = await fetch(endpoint, { ...init, headers, credentials: 'include' });
    if (res.status === 401 && retry && !endpoint.endsWith('/auth/login')) {
      try {
        await this.refresh();
      } catch {
        this.accessToken = null;
        this.onUnauthorized?.();
        throw new PlatformApiError(401, null, 'Unauthorized');
      }
      return this.send(endpoint, init, accept, false);
    }
    if (!res.ok) {
      let code: string | null = null;
      let message = `HTTP ${String(res.status)}`;
      try {
        const body = (await res.json()) as { code?: string; message?: string };
        code = body.code ?? null;
        message = body.message ?? message;
      } catch {
        // keep the defaults
      }
      throw new PlatformApiError(res.status, code, message);
    }
    return res;
  }

  /** Asks the admin for a fresh authenticator code; `null` when they cancel. */
  setCodePrompt(prompt: (wrong: boolean) => string | null): void {
    this.codePrompt = prompt;
  }

  /**
   * Dangerous actions need a code typed within the last few minutes. When the server says so, ask
   * for a code (again while it is wrong), confirm it, and send the action once more.
   */
  private async post<T>(endpoint: string, body: unknown): Promise<T> {
    const init = { method: 'POST', body: JSON.stringify(body) };
    try {
      return await this.request<T>(endpoint, init);
    } catch (err) {
      if (!(err instanceof PlatformApiError) || err.code !== 'CONFIRM_REQUIRED') throw err;
    }
    for (let wrong = false; ; wrong = true) {
      const code = this.codePrompt?.(wrong) ?? null;
      if (code === null) throw new PlatformApiError(403, 'CONFIRM_CANCELLED', 'Cancelled');
      try {
        await this.request('/api/v1/platform/auth/confirm', {
          method: 'POST',
          body: JSON.stringify({ code }),
        });
        break;
      } catch (err) {
        const retry =
          err instanceof PlatformApiError &&
          (err.code === 'CODE_INVALID' || err.code === 'VALIDATION_ERROR');
        if (!retry) throw err;
      }
    }
    return this.request<T>(endpoint, init);
  }

  /**
   * Without `code` this is the first step of the shared sign-in page: a platform admin's correct
   * password is answered with `TOTP_REQUIRED` (see `isCodeRequired`), everything else with 401.
   */
  async login(login: string, password: string, code?: string): Promise<PlatformAdmin> {
    const res = await this.request<{ accessToken: string; admin: PlatformAdmin }>(
      '/api/v1/platform/auth/login',
      { method: 'POST', body: JSON.stringify({ login, password, ...(code ? { code } : {}) }) },
      false,
    );
    this.accessToken = res.accessToken;
    this.role = res.admin.role;
    return res.admin;
  }

  /**
   * The refresh cookie rotates on every use, and using an old one ends the session (it looks
   * stolen). So concurrent callers share one request instead of racing each other.
   */
  refresh(): Promise<PlatformAdmin> {
    this.refreshing ??= this.doRefresh().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async doRefresh(): Promise<PlatformAdmin> {
    const res = await fetch('/api/v1/platform/auth/refresh', {
      method: 'POST',
      headers: CSRF_HEADERS,
      credentials: 'include',
    });
    if (!res.ok) throw new PlatformApiError(res.status, null, 'Refresh failed');
    const data = (await res.json()) as { accessToken: string; admin: PlatformAdmin };
    this.accessToken = data.accessToken;
    this.role = data.admin.role;
    return data.admin;
  }

  async logout(): Promise<void> {
    try {
      await fetch('/api/v1/platform/auth/logout', {
        method: 'POST',
        headers: CSRF_HEADERS,
        credentials: 'include',
      });
    } finally {
      this.accessToken = null;
    }
  }

  getHealth(): Promise<PlatformHealth> {
    return this.request('/api/v1/platform/health');
  }

  getOverview(): Promise<{ totals: PlatformTotals; attention: PlatformAttention }> {
    return this.request('/api/v1/platform/overview');
  }

  listOrganizations(search: string): Promise<{ organizations: PlatformOrganization[] }> {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return this.request(`/api/v1/platform/organizations${qs}`);
  }

  getOrganization(id: string): Promise<PlatformOrganizationDetail> {
    return this.request(`/api/v1/platform/organizations/${id}`);
  }

  createOrganization(body: {
    name: string;
    storeName: string;
    storeCode: string;
    ownerName: string;
    ownerLogin: string;
  }): Promise<{
    organization: { id: string; name: string };
    owner: { login: string; temporaryPassword: string };
  }> {
    return this.post('/api/v1/platform/organizations', body);
  }

  setOrganizationBlocked(id: string, blocked: boolean, reason: string): Promise<unknown> {
    return this.post(`/api/v1/platform/organizations/${id}/${blocked ? 'block' : 'unblock'}`, {
      reason,
    });
  }

  enterOrganization(id: string, reason: string): Promise<PlatformEnterResult> {
    return this.post(`/api/v1/platform/organizations/${id}/enter`, { reason });
  }

  importLicence(id: string, envelope: unknown): Promise<{ plan: string; imported: boolean }> {
    return this.post(`/api/v1/platform/organizations/${id}/licences`, { envelope });
  }

  // ---- stage 10: business types ----
  getBusinessTypes(): Promise<{
    businessTypes: BusinessTypeDto[];
    moduleCatalog: BusinessModuleInfoDto[];
  }> {
    return this.request('/api/v1/platform/business-types');
  }

  saveBusinessType(
    body: SaveBusinessTypeRequestDto & { reason: string },
  ): Promise<{ businessType: BusinessTypeDto }> {
    return this.post('/api/v1/platform/business-types', body);
  }

  issueInvoice(id: string, period: string): Promise<{ issued: boolean }> {
    return this.post(`/api/v1/platform/organizations/${id}/invoices`, { period });
  }

  markInvoicePaid(id: string, period: string): Promise<unknown> {
    return this.post(`/api/v1/platform/organizations/${id}/invoices/${period}/paid`, {});
  }

  getOwnShift(): Promise<PlatformOwnShift> {
    return this.request('/api/v1/platform/shift');
  }

  startShift(): Promise<PlatformOwnShift> {
    return this.post('/api/v1/platform/shift/start', {});
  }

  setShiftBreak(on: boolean): Promise<PlatformOwnShift> {
    return this.post('/api/v1/platform/shift/break', { on });
  }

  endShift(): Promise<PlatformOwnShift> {
    return this.post('/api/v1/platform/shift/end', {});
  }

  endStaffShift(login: string, reason: string) {
    return this.post<unknown>(`/api/v1/platform/staff/${encodeURIComponent(login)}/shift/end`, {
      reason,
    });
  }

  getStaffWork(fromMs: number, toMs: number): Promise<PlatformStaffWork> {
    return this.request(`/api/v1/platform/staff/work?fromMs=${fromMs}&toMs=${toMs}`);
  }

  listStaff(): Promise<{ staff: PlatformStaffMember[] }> {
    return this.request('/api/v1/platform/staff');
  }

  createStaff(body: {
    login: string;
    name: string;
    role: PlatformRole;
    reason: string;
  }): Promise<PlatformStaffCredentials> {
    return this.post('/api/v1/platform/staff', body);
  }

  resetStaff(login: string, reason: string): Promise<PlatformStaffCredentials> {
    return this.post(`/api/v1/platform/staff/${encodeURIComponent(login)}/reset`, { reason });
  }

  setStaffRole(login: string, role: PlatformRole, reason: string) {
    return this.post<unknown>(`/api/v1/platform/staff/${encodeURIComponent(login)}/role`, {
      role,
      reason,
    });
  }

  setStaffDisabled(login: string, disabled: boolean, reason: string) {
    return this.post<unknown>(
      `/api/v1/platform/staff/${encodeURIComponent(login)}/${disabled ? 'disable' : 'enable'}`,
      { reason },
    );
  }

  getSettings(
    scope: PlatformSettingScope,
  ): Promise<{ settings: PlatformSettingView[]; secrets: PlatformSecretView[] }> {
    const qs =
      scope.kind === 'platform' || scope.id === null
        ? ''
        : `?${scope.kind === 'region' ? 'regionId' : 'organizationId'}=${scope.id}`;
    return this.request(`/api/v1/platform/settings${qs}`);
  }

  getSettingRegions(): Promise<{ regions: PlatformRegion[] }> {
    return this.request('/api/v1/platform/settings/regions');
  }

  getSettingHistory(
    key: string,
    scope: PlatformSettingScope,
  ): Promise<{ history: PlatformSettingChange[] }> {
    const qs = new URLSearchParams({ key, scopeKind: scope.kind });
    if (scope.id !== null) qs.set('scopeId', scope.id);
    return this.request(`/api/v1/platform/settings/history?${qs.toString()}`);
  }

  setSetting(body: {
    key: string;
    scope: PlatformSettingScope;
    value: unknown;
    reason: string;
    urgent: boolean;
  }) {
    return this.post<unknown>('/api/v1/platform/settings', body);
  }

  cancelPendingSetting(id: string, reason: string) {
    return this.post<unknown>(`/api/v1/platform/settings/pending/${id}/cancel`, { reason });
  }

  setSecret(body: {
    key: string;
    scope: PlatformSettingScope;
    value: string | null;
    reason: string;
  }) {
    return this.post<unknown>('/api/v1/platform/settings/secret', body);
  }

  listUsers(search: string): Promise<{ users: PlatformUser[] }> {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return this.request(`/api/v1/platform/users${qs}`);
  }

  revokeUserSessions(orgId: string, userId: string, reason: string) {
    return this.post<{ revoked: number }>(
      `/api/v1/platform/organizations/${orgId}/users/${userId}/sessions/revoke`,
      { reason },
    );
  }

  setUserBlocked(orgId: string, userId: string, blocked: boolean, reason: string) {
    return this.post<unknown>(
      `/api/v1/platform/organizations/${orgId}/users/${userId}/${blocked ? 'block' : 'unblock'}`,
      { reason },
    );
  }

  resetUserPassword(
    orgId: string,
    userId: string,
    reason: string,
  ): Promise<{ temporaryPassword: string }> {
    return this.post(`/api/v1/platform/organizations/${orgId}/users/${userId}/reset-password`, {
      reason,
    });
  }

  setDeviceBlocked(orgId: string, deviceId: string, blocked: boolean, reason: string) {
    return this.post<unknown>(
      `/api/v1/platform/organizations/${orgId}/devices/${deviceId}/${blocked ? 'block' : 'unblock'}`,
      { reason },
    );
  }

  getTicketCatalog(): Promise<PlatformTicketCatalog> {
    return this.request('/api/v1/platform/tickets/catalog');
  }

  listTickets(
    query: PlatformTicketQuery,
  ): Promise<{ tickets: PlatformTicket[]; nextBefore: number | null }> {
    const q = new URLSearchParams({ limit: '50' });
    if (query.category) q.set('category', query.category);
    if (query.assignee) q.set('assignee', query.assignee);
    if (query.overdue) q.set('overdue', 'true');
    if (query.search) q.set('search', query.search);
    if (query.before !== undefined) q.set('before', String(query.before));
    return this.request(`/api/v1/platform/tickets?${q.toString()}`);
  }

  getTicket(id: string): Promise<{ ticket: PlatformTicket; events: PlatformTicketEvent[] }> {
    return this.request(`/api/v1/platform/tickets/${id}`);
  }

  replyTicket(
    id: string,
    body: { text: string; internal: boolean; statusKey?: string },
  ): Promise<{ ticket: PlatformTicket }> {
    return this.post(`/api/v1/platform/tickets/${id}/reply`, body);
  }

  setTicketStatus(
    id: string,
    statusKey: string,
    note?: string,
  ): Promise<{ ticket: PlatformTicket }> {
    return this.post(`/api/v1/platform/tickets/${id}/status`, {
      statusKey,
      ...(note ? { note } : {}),
    });
  }

  assignTicket(id: string, assignee: 'me' | 'none'): Promise<{ ticket: PlatformTicket }> {
    return this.post(`/api/v1/platform/tickets/${id}/assign`, { assignee });
  }

  listDriverApplications(params: {
    status?: string;
    q?: string;
    beforeMs?: number;
  }): Promise<{ applications: DriverReviewListItemDto[]; nextBeforeMs: number | null }> {
    const q = new URLSearchParams();
    if (params.status) q.set('status', params.status);
    if (params.q) q.set('q', params.q);
    if (params.beforeMs !== undefined) q.set('beforeMs', String(params.beforeMs));
    const qs = q.toString();
    return this.request(`/api/v1/platform/drivers/applications${qs ? `?${qs}` : ''}`);
  }

  getDriverApplication(id: string): Promise<DriverReviewDetailResponseDto> {
    return this.request(`/api/v1/platform/drivers/applications/${id}`);
  }

  /** The file of one document. Every call is written to the journal by the server. */
  async getDriverDocumentFile(id: string): Promise<Blob> {
    return (await this.send(`/api/v1/platform/drivers/documents/${id}/file`, {}, '*/*')).blob();
  }

  reviewDriverDocument(
    id: string,
    body: { decision: 'accept' } | { decision: 'reject'; reason: string },
  ): Promise<DriverReviewDetailResponseDto> {
    return this.post(`/api/v1/platform/drivers/documents/${id}/review`, body);
  }

  decideDriver(
    id: string,
    decision: 'approve' | 'reject' | 'block' | 'unblock',
    body: { reasonCode?: string; reasonText?: string; note?: string },
  ): Promise<DriverReviewDetailResponseDto> {
    return this.post(`/api/v1/platform/drivers/applications/${id}/${decision}`, body);
  }

  getLegal(): Promise<{ enabled: boolean; versions: PlatformLegalVersion[] }> {
    return this.request('/api/v1/platform/legal');
  }

  getLegalVersion(id: string): Promise<PlatformLegalVersion & { body: PlatformLegalText }> {
    return this.request(`/api/v1/platform/legal/versions/${id}`);
  }

  saveLegalDraft(
    document: {
      kind: string;
      title: PlatformLegalText;
      body: PlatformLegalText;
      changeSummary?: PlatformLegalText;
      requiresReconsent: boolean;
    },
    reason: string,
  ) {
    return this.post<unknown>('/api/v1/platform/legal/draft', { document, reason });
  }

  publishLegal(body: { kind: string; effectiveFromMs?: number; urgent: boolean; reason: string }) {
    return this.post<unknown>('/api/v1/platform/legal/publish', body);
  }

  withdrawLegal(id: string, reason: string) {
    return this.post<unknown>(`/api/v1/platform/legal/versions/${id}/withdraw`, { reason });
  }

  seedLegal(reason: string) {
    return this.post<unknown>('/api/v1/platform/legal/seed', { reason });
  }

  addSupportNote(organizationId: string, body: { text: string; contact?: string }) {
    return this.post<unknown>(`/api/v1/platform/organizations/${organizationId}/notes`, body);
  }

  listAudit(params: {
    organizationId?: string;
    action?: string;
    beforeMs?: number;
    limit?: number;
  }): Promise<{ entries: PlatformAuditEntry[] }> {
    const q = new URLSearchParams({ limit: String(params.limit ?? 100) });
    if (params.organizationId) q.set('organizationId', params.organizationId);
    if (params.action) q.set('action', params.action);
    if (params.beforeMs !== undefined) q.set('beforeMs', String(params.beforeMs));
    return this.request(`/api/v1/platform/audit?${q.toString()}`);
  }
}

export const platformApi = new PlatformApiClient();

/**
 * Hands a just-issued "enter the organization" token to the cabinet in a new tab. It travels in the
 * URL fragment, which is never sent to a server or written to an access log; the cabinet removes it
 * from the address bar as soon as it has read it.
 */
export const CABINET_ENTER_HASH_PREFIX = '#enter=';

export function encodeCabinetEnterHash(result: PlatformEnterResult): string {
  const payload = {
    token: result.accessToken,
    user: result.user,
    organizationName: result.organization.name,
  };
  return `${CABINET_ENTER_HASH_PREFIX}${encodeURIComponent(JSON.stringify(payload))}`;
}

export interface CabinetEnterPayload {
  readonly token: string;
  readonly user: {
    readonly id: string;
    readonly organizationId: string;
    readonly role: 'owner';
    readonly name: string;
  };
  readonly organizationName: string;
}

export function decodeCabinetEnterHash(hash: string): CabinetEnterPayload | null {
  if (!hash.startsWith(CABINET_ENTER_HASH_PREFIX)) return null;
  try {
    const raw = JSON.parse(
      decodeURIComponent(hash.slice(CABINET_ENTER_HASH_PREFIX.length)),
    ) as Partial<CabinetEnterPayload>;
    if (
      typeof raw.token !== 'string' ||
      typeof raw.organizationName !== 'string' ||
      typeof raw.user?.id !== 'string' ||
      typeof raw.user.organizationId !== 'string' ||
      typeof raw.user.name !== 'string' ||
      raw.user.role !== 'owner'
    ) {
      return null;
    }
    return {
      token: raw.token,
      user: {
        id: raw.user.id,
        organizationId: raw.user.organizationId,
        role: 'owner',
        name: raw.user.name,
      },
      organizationName: raw.organizationName,
    };
  } catch {
    return null;
  }
}
