import React from 'react';
import { type I18nKey, UZ_LATN_MESSAGES, t } from '@mezon/i18n';
import { PlatformApiError, type PlatformRole, platformApi } from './api.js';

/** Whether to show a control that needs this role (the server decides for real). */
export const can = (need: PlatformRole): boolean => platformApi.can(need);

/** Every change in the panel needs a written reason: it goes to the audit journal. */
export function askReason(question: string): string | null {
  const reason = window.prompt(`${question}\n\n${t('platform.reason.prompt')}`)?.trim() ?? '';
  if (reason.length === 0) return null;
  if (reason.length < 3) {
    window.alert(t('platform.reason.tooShort'));
    return null;
  }
  return reason.slice(0, 300);
}

/** Dangerous actions ask for a fresh authenticator code (see `PlatformApiClient.setCodePrompt`). */
export function askCode(wrong: boolean): string | null {
  const text = wrong
    ? `${t('platform.login.codeWrong')}

${t('platform.confirm.prompt')}`
    : t('platform.confirm.prompt');
  const code = window.prompt(text)?.replace(/\D/g, '') ?? '';
  return code.length === 0 ? null : code;
}

const ERROR_KEYS: Readonly<Record<string, I18nKey>> = {
  LOGIN_TAKEN: 'platform.error.loginTaken',
  STAFF_SELF: 'platform.error.staffSelf',
  ROLE_FORBIDDEN: 'platform.error.roleForbidden',
  SHIFT_ALREADY_OPEN: 'platform.shift.error.alreadyOpen',
  SHIFT_NOT_OPEN: 'platform.shift.error.notOpen',
  SHIFT_STATE: 'platform.shift.error.state',
  SETTING_INVALID_VALUE: 'platform.error.settingInvalid',
  SETTING_SCOPE_UNKNOWN: 'platform.error.settingScopeUnknown',
  SETTING_SCOPE_NOT_ALLOWED: 'platform.error.settingScopeNotAllowed',
  SETTING_UNKNOWN_KEY: 'platform.error.settingInvalid',
  SETTING_NOTICE_TOO_SHORT: 'platform.error.settingNotice',
  SETTING_NOTHING_TO_CANCEL: 'platform.error.notFound',
  SETTING_SECRETS_UNAVAILABLE: 'platform.error.secretsUnavailable',
  NO_ACTIVE_OWNER: 'platform.error.noActiveOwner',
  NO_BILLABLE_LICENCE: 'platform.error.noBillableLicence',
  LICENCE_INVALID: 'platform.error.licenceInvalid',
  NO_LOGIN_IDENTITY: 'platform.error.noLoginIdentity',
  VALIDATION_ERROR: 'platform.error.validation',
  PLATFORM_IP_DENIED: 'platform.login.ipDenied',
  CONFIRM_CANCELLED: 'platform.confirm.cancelled',
  PRESET_INVALID: 'platform.error.presetInvalid',
  LEGAL_INVALID_DOCUMENT: 'platform.legal.error.invalid',
  LEGAL_NO_DRAFT: 'platform.legal.error.noDraft',
  LEGAL_NOT_PUBLISHED: 'platform.legal.error.notPublished',
  LEGAL_EFFECTIVE_IN_PAST: 'platform.legal.error.past',
  LEGAL_EFFECTIVE_BEFORE_PREVIOUS: 'platform.legal.error.beforePrevious',
  LEGAL_NOTICE_TOO_SHORT: 'platform.legal.error.notice',
};

export function describePlatformError(err: unknown): string {
  if (err instanceof PlatformApiError && err.code !== null) {
    const key = ERROR_KEYS[err.code];
    if (key) return t(key);
  }
  if (err instanceof PlatformApiError && err.status === 404) return t('platform.error.notFound');
  return t('platform.error.generic');
}

function isI18nKey(key: string): key is I18nKey {
  return Object.prototype.hasOwnProperty.call(UZ_LATN_MESSAGES, key);
}

/** Localized label with the raw code as fallback (`platform.status.blocked`, ...). */
export function label(prefix: string, code: string | null): string {
  if (code === null) return '—';
  const key = `${prefix}.${code}`;
  return isI18nKey(key) ? t(key) : code;
}

export function formatMs(ms: number | null): string {
  if (ms === null) return '—';
  return new Date(ms).toLocaleString('ru-RU', {
    timeZone: 'Asia/Tashkent',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const StatusBadge: React.FC<{ readonly status: string }> = ({ status }) => (
  <span
    className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
      status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
    }`}
  >
    {label('platform.status', status)}
  </span>
);

/** A secret that is shown exactly once (a generated password), with a copy button. */
export const OneTimeSecret: React.FC<{
  readonly title: string;
  readonly login: string | null;
  readonly secret: string;
  readonly onClose: () => void;
}> = ({ title, login, secret, onClose }) => (
  <div role="alert" className="card border-amber-300 bg-amber-50 p-4">
    <p className="font-semibold text-amber-900">{title}</p>
    <p className="mt-1 text-xs text-amber-800">{t('platform.secret.once')}</p>
    {login !== null && <p className="mt-3 text-sm text-slate-700">{login}</p>}
    <p className="mt-1 select-all break-all font-mono text-lg text-slate-900">{secret}</p>
    <div className="mt-3 flex gap-2">
      <button
        type="button"
        className="btn btn-outline"
        onClick={() => void navigator.clipboard.writeText(secret)}
      >
        {t('platform.secret.copy')}
      </button>
      <button type="button" className="btn btn-primary" onClick={onClose}>
        {t('platform.secret.done')}
      </button>
    </div>
  </div>
);
