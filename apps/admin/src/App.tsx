import React, { useEffect, useState } from 'react';
import { t } from '@mezon/i18n';
import { useAuthStore } from './state/auth.js';
import { useLocaleStore } from './state/locale.js';
import { hiddenTabs, useBusinessStore } from './state/business.js';
import { type AdminTab, Navbar } from './components/Navbar.js';
import { KitchenView } from './components/KitchenView.js';
import { BookingView } from './components/BookingView.js';
import { LoginView } from './components/LoginView.js';
import { DashboardView } from './components/DashboardView.js';
import { ReceiptsView } from './components/ReceiptsView.js';
import { CustomersView } from './components/CustomersView.js';
import { DailyReportView } from './components/DailyReportView.js';
import { ProductsView } from './components/ProductsView.js';
import { DevicesView } from './components/DevicesView.js';
import { OnlineShopView } from './components/OnlineShopView.js';
import { CloudKassaView } from './components/CloudKassaView.js';
import { SettingsView } from './components/SettingsView.js';
import { StockView } from './components/StockView.js';

export const App: React.FC = () => {
  const { isAuthenticated, isLoading, checkSession, impersonatedOrganization } = useAuthStore();
  const locale = useLocaleStore((s) => s.locale);
  const [currentTab, setCurrentTab] = useState<AdminTab>('dashboard');
  const loadBusiness = useBusinessStore((s) => s.load);
  const profile = useBusinessStore((s) => s.profile);
  const catalog = useBusinessStore((s) => s.catalog);

  // Stage 10: the business type decides which sections the menu shows.
  useEffect(() => {
    if (isAuthenticated) void loadBusiness();
  }, [isAuthenticated, loadBusiness]);
  useEffect(() => {
    if (hiddenTabs(profile, catalog).has(currentTab)) setCurrentTab('dashboard');
  }, [profile, catalog, currentTab]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-slate-400">
        <div className="text-center space-y-2">
          <div className="w-8 h-8 border-4 border-indigo-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-xs font-semibold">{t('admin.checkingSession')}</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <LoginView key={locale} />;
  }

  // `key={locale}` re-renders every view with the newly selected language.
  return (
    <div key={locale} className="min-h-screen bg-slate-50 font-sans">
      {impersonatedOrganization !== null && (
        <div role="status" className="bg-amber-400 px-4 py-2 text-center text-sm font-semibold">
          {t('platform.enter.banner', { name: impersonatedOrganization })}
        </div>
      )}
      <div className="lg:flex">
        <Navbar currentTab={currentTab} onSelectTab={setCurrentTab} />

        <main className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-8">
          <div className="mx-auto w-full max-w-6xl">
            {currentTab === 'dashboard' && <DashboardView />}
            {currentTab === 'receipts' && <ReceiptsView />}
            {currentTab === 'customers' && <CustomersView />}
            {currentTab === 'products' && <ProductsView />}
            {currentTab === 'shop' && <OnlineShopView />}
            {currentTab === 'kitchen' && <KitchenView />}
            {currentTab === 'booking' && <BookingView />}
            {currentTab === 'stock' && <StockView />}
            {currentTab === 'devices' && <DevicesView />}
            {currentTab === 'cloudKassa' && <CloudKassaView />}
            {currentTab === 'reports' && <DailyReportView />}
            {currentTab === 'settings' && <SettingsView />}
          </div>
        </main>
      </div>
    </div>
  );
};
