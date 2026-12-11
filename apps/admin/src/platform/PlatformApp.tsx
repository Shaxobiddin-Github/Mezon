import React, { useEffect, useState } from 'react';
import { type I18nKey, t } from '@mezon/i18n';
import { GuzarMark } from '../components/GuzarMark.js';
import { LocaleSelect } from '../components/LocaleSelect.js';
import { useLocaleStore } from '../state/locale.js';
import { LoginView } from '../components/LoginView.js';
import { type PlatformAdmin, platformApi } from './api.js';
import { PlatformAuditView, PlatformUsersView } from './PlatformLists.js';
import { askCode } from './shared.js';
import { PlatformDriversView } from './PlatformDrivers.js';
import { PlatformLegalView } from './PlatformLegal.js';
import { PlatformHomeView } from './PlatformHome.js';
import { PlatformSettingsView } from './PlatformSettings.js';
import { PlatformStaffView } from './PlatformStaff.js';
import { PlatformSupportView } from './PlatformSupport.js';
import { PlatformWorkView, ShiftControl } from './PlatformWork.js';
import { PlatformOrganizationsView } from './PlatformOrganizations.js';
import { PlatformBusinessTypesView } from './PlatformSetup.js';
import { PlatformTicketsView } from './PlatformTickets.js';

type Tab =
  | 'home'
  | 'organizations'
  | 'users'
  | 'drivers'
  | 'tickets'
  | 'support'
  | 'settings'
  | 'types'
  | 'staff'
  | 'work'
  | 'legal'
  | 'audit';

const TABS: ReadonlyArray<{ readonly id: Tab; readonly label: I18nKey }> = [
  { id: 'home', label: 'platform.nav.home' },
  { id: 'organizations', label: 'platform.nav.organizations' },
  { id: 'users', label: 'platform.nav.users' },
  { id: 'types', label: 'platform.nav.types' },
  { id: 'tickets', label: 'platform.nav.tickets' },
  { id: 'drivers', label: 'platform.nav.drivers' },
  { id: 'legal', label: 'platform.nav.legal' },
  { id: 'support', label: 'platform.nav.support' },
  { id: 'settings', label: 'platform.nav.settings' },
  { id: 'staff', label: 'platform.nav.staff' },
  { id: 'work', label: 'platform.nav.work' },
  { id: 'audit', label: 'platform.nav.audit' },
];

/**
 * The platform staff panel (`/admin`): its own session and its own API. Signing in happens on the
 * site's one sign-in page, which asks platform staff for a second code.
 */
export const PlatformApp: React.FC = () => {
  const locale = useLocaleStore((s) => s.locale);
  const [admin, setAdmin] = useState<PlatformAdmin | null>(null);
  const [checking, setChecking] = useState(true);
  const [tab, setTab] = useState<Tab>('home');
  const [openOrg, setOpenOrg] = useState<string | null>(null);

  useEffect(() => {
    platformApi.setOnUnauthorized(() => setAdmin(null));
    platformApi.setCodePrompt(askCode);
    platformApi
      .refresh()
      .then(setAdmin)
      .catch(() => setAdmin(null))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Keep the panel out of search engines.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  if (checking) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-900 text-sm text-slate-400">
        {t('admin.checkingSession')}
      </div>
    );
  }
  if (!admin) return <LoginView key={locale} onPlatformLogin={setAdmin} />;

  return (
    <div key={locale} className="min-h-screen bg-slate-50">
      <header className="bg-slate-900 text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-3 sm:px-6">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-white/10">
            <GuzarMark />
          </span>
          <span className="font-bold">{t('platform.brand')}</span>
          <nav className="flex gap-1" aria-label={t('platform.brand')}>
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setOpenOrg(null);
                  setTab(item.id);
                }}
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                  tab === item.id ? 'bg-white text-slate-900' : 'text-slate-300 hover:bg-white/10'
                }`}
              >
                {t(item.label)}
              </button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <ShiftControl />
            <LocaleSelect />
            <span className="text-slate-300">{admin.name}</span>
            <button
              type="button"
              className="rounded-lg bg-white/10 px-3 py-1.5 font-semibold hover:bg-white/20"
              onClick={() => {
                void platformApi.logout().finally(() => setAdmin(null));
              }}
            >
              {t('platform.logout')}
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        {tab === 'home' && (
          <PlatformHomeView
            onOpenOrganization={(id) => {
              setOpenOrg(id);
              setTab('organizations');
            }}
          />
        )}
        {tab === 'organizations' && <PlatformOrganizationsView openId={openOrg} />}
        {tab === 'users' && <PlatformUsersView />}
        {tab === 'types' && <PlatformBusinessTypesView />}
        {tab === 'tickets' && <PlatformTicketsView />}
        {tab === 'drivers' && <PlatformDriversView />}
        {tab === 'legal' && <PlatformLegalView />}
        {tab === 'support' && (
          <PlatformSupportView
            onOpenOrganization={(id) => {
              setOpenOrg(id);
              setTab('organizations');
            }}
          />
        )}
        {tab === 'settings' && <PlatformSettingsView />}
        {tab === 'staff' && <PlatformStaffView />}
        {tab === 'work' && <PlatformWorkView />}
        {tab === 'audit' && <PlatformAuditView />}
      </main>
    </div>
  );
};
