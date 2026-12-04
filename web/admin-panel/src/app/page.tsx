'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { io } from 'socket.io-client';
import {
  Bike,
  CheckCircle2,
  Coins,
  LogOut,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldAlert,
  Store,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import SatelliteMap from '@/components/SatelliteMap';
import {
  API_URL,
  apiFetch,
  AuthUser,
  CATEGORY_LABELS,
  clearAuth,
  Courier,
  formatUzs,
  getSavedUser,
  getToken,
  ORDER_STATUS_UZ,
  OrderRecord,
  PlatformWalletsSummary,
  PricingRule,
  QuoteResult,
  VEHICLE_LABELS,
  Vendor,
} from '@/lib/api';

type AdminTab = 'map' | 'vendors' | 'pricing' | 'couriers' | 'finance';

export default function AdminDashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [tab, setTab] = useState<AdminTab>('map');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string>('');

  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [pricingRule, setPricingRule] = useState<PricingRule | null>(null);
  const [walletsSummary, setWalletsSummary] =
    useState<PlatformWalletsSummary | null>(null);

  // Add Vendor Form state
  const [newVendor, setNewVendor] = useState({
    name: '',
    category: 'FASTFOOD' as Vendor['category'],
    ownerFullName: '',
    ownerPhone: '+99890',
    phone: '+99890',
    addressText: 'Kattaqo‘rg‘on sh., ',
    lat: 39.8989,
    lng: 66.2561,
    commissionRate: 0,
    prepTimeAvgMin: 15,
  });

  // Pricing Simulator state
  const [simVendorId, setSimVendorId] = useState('');
  const [simDropoff, setSimDropoff] = useState<{ lat: number; lng: number } | null>(
    null,
  );
  const [simQuote, setSimQuote] = useState<QuoteResult | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [vList, cList, oList, pRule, wSum] = await Promise.all([
        apiFetch<Vendor[]>('/vendors?includeInactive=true'),
        apiFetch<Courier[]>('/admin/couriers'),
        apiFetch<OrderRecord[]>('/orders/my'),
        apiFetch<PricingRule>('/admin/pricing-rules'),
        apiFetch<PlatformWalletsSummary>('/admin/wallets'),
      ]);
      setVendors(vList);
      setCouriers(cList);
      setOrders(oList);
      setPricingRule(pRule);
      setWalletsSummary(wSum);
      if (vList.length > 0 && !simVendorId) {
        setSimVendorId(vList[0].id);
      }
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [showToast, simVendorId]);

  useEffect(() => {
    const token = getToken();
    const saved = getSavedUser();
    if (!token || !saved || saved.role !== 'ADMIN') {
      router.replace('/login');
      return;
    }
    setUser(saved);
    void loadAll();
  }, [router, loadAll]);

  // Live Socket.IO for admin:live room (live courier coordinates & order updates)
  useEffect(() => {
    if (!user) return;
    const socket = io(API_URL, { transports: ['websocket', 'polling'] });
    socket.on('connect', () => {
      socket.emit('join', { room: 'admin:live' });
    });
    socket.on(
      'courier:location',
      (payload: { courierId: string; lat: number; lng: number }) => {
        setCouriers((prev) =>
          prev.map((c) =>
            c.id === payload.courierId
              ? { ...c, lastLat: payload.lat, lastLng: payload.lng, isOnline: true }
              : c,
          ),
        );
      },
    );
    socket.on('order:updated', () => {
      void loadAll();
    });
    return () => {
      socket.disconnect();
    };
  }, [user, loadAll]);

  async function handleCreateVendor(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiFetch('/admin/vendors', {
        method: 'POST',
        body: JSON.stringify(newVendor),
      });
      showToast(`"${newVendor.name}" sputnik xaritaga qo‘shildi!`);
      setNewVendor((prev) => ({
        ...prev,
        name: '',
        ownerFullName: '',
        ownerPhone: '+99890',
        phone: '+99890',
      }));
      await loadAll();
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleToggleVendorOpen(v: Vendor) {
    try {
      await apiFetch(`/admin/vendors/${v.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isOpen: !v.isOpen }),
      });
      showToast(`${v.name}: ${!v.isOpen ? 'Ochildi' : 'Yopildi'}`);
      await loadAll();
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleSavePricingRule(e: React.FormEvent) {
    e.preventDefault();
    if (!pricingRule) return;
    try {
      const updated = await apiFetch<PricingRule>('/admin/pricing-rules', {
        method: 'PATCH',
        body: JSON.stringify({
          baseDistanceKm: Number(pricingRule.baseDistanceKm),
          basePriceUzs: Number(pricingRule.basePriceUzs),
          pricePerExtraKmUzs: Number(pricingRule.pricePerExtraKmUzs),
          nightFeeUzs: Number(pricingRule.nightFeeUzs),
          surgeMultiplier: Number(pricingRule.surgeMultiplier),
          serviceFeeUzs: Number(pricingRule.serviceFeeUzs),
        }),
      });
      setPricingRule(updated);
      showToast('Dinamik tarif qoidalari yangilandi!');
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleSimulateDropoff(lat: number, lng: number) {
    setSimDropoff({ lat, lng });
    if (!simVendorId) return;
    try {
      const q = await apiFetch<QuoteResult>('/pricing/quote', {
        method: 'POST',
        body: JSON.stringify({
          vendorId: simVendorId,
          dropoffLat: lat,
          dropoffLng: lng,
        }),
      });
      setSimQuote(q);
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleVerifyCourier(c: Courier) {
    try {
      await apiFetch(`/admin/couriers/${c.id}/verify`, {
        method: 'PATCH',
        body: JSON.stringify({ isVerified: !c.isVerified }),
      });
      showToast(
        `${c.user.fullName}: ${!c.isVerified ? 'Tasdiqlandi' : 'Bloklandi'}`,
      );
      await loadAll();
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleWithdrawalStatus(
    id: string,
    status: 'APPROVED' | 'PAID' | 'REJECTED',
  ) {
    try {
      await apiFetch(`/admin/withdrawals/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      showToast(`Yechish so‘rovi holati: ${status}`);
      await loadAll();
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  if (!user || loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-600">
        Guzar Express Admin yuklanmoqda...
      </div>
    );
  }

  const activeOrdersCount = orders.filter(
    (o) => !['DELIVERED', 'CANCELLED'].includes(o.status),
  ).length;
  const onlineCouriersCount = couriers.filter((c) => c.isOnline).length;

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 bg-slate-900 text-slate-100 flex flex-col shrink-0">
        <div className="p-5 border-b border-slate-800 flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold text-white tracking-tight">
              Guzar Express
            </h1>
            <p className="text-xs text-emerald-400">Kattaqo‘rg‘on • Admin</p>
          </div>
        </div>

        <nav className="p-3 space-y-1 flex-1">
          {[
            { id: 'map', label: 'Jonli Sputnik Xarita', icon: MapPin },
            { id: 'vendors', label: 'Hamkor Do‘konlar', icon: Store },
            { id: 'pricing', label: 'Dinamik Tariflar', icon: TrendingUp },
            { id: 'couriers', label: 'Kuryerlar & Taksi', icon: Bike },
            { id: 'finance', label: 'Buyurtmalar & Moliya', icon: Wallet },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as AdminTab)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 flex items-center justify-between text-xs">
          <div>
            <div className="font-semibold text-white">{user.fullName}</div>
            <div className="text-slate-400">{user.phone}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              clearAuth();
              router.replace('/login');
            }}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            title="Chiqish"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-5 lg:p-7 overflow-y-auto">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <h2 className="text-2xl font-bold text-slate-900">
              {tab === 'map' && 'Kattaqo‘rg‘on Jonli Sputnik Xaritasi'}
              {tab === 'vendors' && 'Hamkor Kafe va Do‘konlar'}
              {tab === 'pricing' && 'Dinamik Narxlash va Masofa Simulyatori'}
              {tab === 'couriers' && 'Kuryerlar va Transport Boshqaruvi'}
              {tab === 'finance' && 'Buyurtmalar, Escrow va Hamyonlar'}
            </h2>
            <p className="text-sm text-slate-500">
              Mustaqil tile-proxy va OSRM arxitekturasi • Boshlang‘ich komissiya: 0%
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-100 shadow-sm"
          >
            <RefreshCw className="w-4 h-4" />
            Yangilash
          </button>
        </div>

        {toast && (
          <div className="mb-5 px-4 py-3 rounded-xl bg-emerald-600 text-white text-sm font-medium shadow">
            {toast}
          </div>
        )}

        {/* KPI Cards */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 mb-6">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <div className="text-xs text-slate-500">Hamkor Do‘konlar</div>
            <div className="text-2xl font-bold text-slate-900 mt-1">
              {vendors.length}
            </div>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <div className="text-xs text-slate-500">Online Kuryerlar</div>
            <div className="text-2xl font-bold text-sky-600 mt-1">
              {onlineCouriersCount} / {couriers.length}
            </div>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <div className="text-xs text-slate-500">Faol Buyurtmalar</div>
            <div className="text-2xl font-bold text-amber-600 mt-1">
              {activeOrdersCount}
            </div>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <div className="text-xs text-slate-500">Escrow (Muzlatilgan)</div>
            <div className="text-xl font-bold text-indigo-600 mt-1">
              {formatUzs(walletsSummary?.escrowBalanceUzs ?? 0)}
            </div>
          </div>
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm">
            <div className="text-xs text-slate-500">Platforma Daromadi</div>
            <div className="text-xl font-bold text-emerald-600 mt-1">
              {formatUzs(walletsSummary?.revenueBalanceUzs ?? 0)}
            </div>
          </div>
        </div>

        {/* TAB 1: LIVE MAP */}
        {tab === 'map' && (
          <div className="space-y-4">
            <SatelliteMap
              vendors={vendors}
              couriers={couriers}
              heightClass="h-[540px]"
              hintText="Kattaqo‘rg‘on sputnik xaritasi • Marker ustiga bosib batafsil ko‘ring"
            />
          </div>
        )}

        {/* TAB 2: VENDORS */}
        {tab === 'vendors' && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <div className="xl:col-span-7 bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 font-semibold text-slate-800">
                Ro‘yxatdagi Hamkorlar ({vendors.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                    <tr>
                      <th className="px-4 py-3">Nomi</th>
                      <th className="px-4 py-3">Tur</th>
                      <th className="px-4 py-3">Koordinata</th>
                      <th className="px-4 py-3">Komissiya</th>
                      <th className="px-4 py-3">Holat</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {vendors.map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">{v.name}</div>
                          <div className="text-xs text-slate-500">{v.addressText}</div>
                        </td>
                        <td className="px-4 py-3 text-xs font-medium">
                          {CATEGORY_LABELS[v.category] ?? v.category}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600 font-mono">
                          {v.lat.toFixed(4)}, {v.lng.toFixed(4)}
                        </td>
                        <td className="px-4 py-3 text-xs font-semibold text-emerald-700">
                          {Math.round(v.commissionRate * 100)}%
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => void handleToggleVendorOpen(v)}
                            className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                              v.isOpen
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {v.isOpen ? 'Ochiq' : 'Yopiq'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="xl:col-span-5 bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
              <h3 className="font-bold text-slate-900">
                Xaritada yangi do‘kon / kafe belgilash
              </h3>
              <SatelliteMap
                vendors={vendors}
                selectedPoint={{ lat: newVendor.lat, lng: newVendor.lng }}
                onMapClick={(lat, lng) =>
                  setNewVendor((prev) => ({ ...prev, lat, lng }))
                }
                heightClass="h-[240px]"
                hintText="Do‘kon joylashuvini tanlash uchun xaritani bosing"
              />
              <form onSubmit={handleCreateVendor} className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    placeholder="Kafe / Do‘kon nomi"
                    value={newVendor.name}
                    onChange={(e) =>
                      setNewVendor((p) => ({ ...p, name: e.target.value }))
                    }
                    className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    required
                  />
                  <select
                    value={newVendor.category}
                    onChange={(e) =>
                      setNewVendor((p) => ({
                        ...p,
                        category: e.target.value as Vendor['category'],
                      }))
                    }
                    className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  >
                    <option value="FASTFOOD">Fastfood</option>
                    <option value="RESTAURANT">Restoran</option>
                    <option value="CAFE">Kafe</option>
                    <option value="OSHXONA">Oshxona</option>
                    <option value="SHOP">Do‘kon</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    placeholder="Egasi F.I.Sh"
                    value={newVendor.ownerFullName}
                    onChange={(e) =>
                      setNewVendor((p) => ({ ...p, ownerFullName: e.target.value }))
                    }
                    className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    required
                  />
                  <input
                    type="text"
                    placeholder="Telefon (+99890...)"
                    value={newVendor.ownerPhone}
                    onChange={(e) =>
                      setNewVendor((p) => ({
                        ...p,
                        ownerPhone: e.target.value,
                        phone: e.target.value,
                      }))
                    }
                    className="px-3 py-2 rounded-lg border border-slate-300 text-sm"
                    required
                  />
                </div>
                <input
                  type="text"
                  placeholder="Manzil matni"
                  value={newVendor.addressText}
                  onChange={(e) =>
                    setNewVendor((p) => ({ ...p, addressText: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  required
                />
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="bg-slate-50 p-2 rounded border">
                    Lat: <span className="font-mono">{newVendor.lat}</span>
                  </div>
                  <div className="bg-slate-50 p-2 rounded border">
                    Lng: <span className="font-mono">{newVendor.lng}</span>
                  </div>
                  <div className="bg-emerald-50 p-2 rounded border border-emerald-200 text-emerald-800 font-semibold">
                    Komissiya: 0%
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
                >
                  + Do‘konni Xaritaga Qo‘shish
                </button>
              </form>
            </div>
          </div>
        )}

        {/* TAB 3: PRICING & SIMULATOR */}
        {tab === 'pricing' && pricingRule && (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            <form
              onSubmit={handleSavePricingRule}
              className="xl:col-span-5 bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4"
            >
              <h3 className="font-bold text-slate-900">
                Tarif Qoidalari ({pricingRule.city})
              </h3>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-medium text-slate-600">
                    Baza masofa (km)
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    value={pricingRule.baseDistanceKm}
                    onChange={(e) =>
                      setPricingRule((r) =>
                        r ? { ...r, baseDistanceKm: Number(e.target.value) } : r,
                      )
                    }
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">
                    Baza narx (so‘m)
                  </label>
                  <input
                    type="number"
                    step="500"
                    value={pricingRule.basePriceUzs}
                    onChange={(e) =>
                      setPricingRule((r) =>
                        r ? { ...r, basePriceUzs: Number(e.target.value) } : r,
                      )
                    }
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">
                    Har qo‘shimcha 1 km (so‘m)
                  </label>
                  <input
                    type="number"
                    step="500"
                    value={pricingRule.pricePerExtraKmUzs}
                    onChange={(e) =>
                      setPricingRule((r) =>
                        r
                          ? { ...r, pricePerExtraKmUzs: Number(e.target.value) }
                          : r,
                      )
                    }
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">
                    Tungi qo‘shimcha (so‘m)
                  </label>
                  <input
                    type="number"
                    step="500"
                    value={pricingRule.nightFeeUzs}
                    onChange={(e) =>
                      setPricingRule((r) =>
                        r ? { ...r, nightFeeUzs: Number(e.target.value) } : r,
                      )
                    }
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">
                    Surge koeffitsiyent (1.0 = oddiy)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    value={pricingRule.surgeMultiplier}
                    onChange={(e) =>
                      setPricingRule((r) =>
                        r ? { ...r, surgeMultiplier: Number(e.target.value) } : r,
                      )
                    }
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-600">
                    Xizmat haqi (so‘m)
                  </label>
                  <input
                    type="number"
                    step="500"
                    value={pricingRule.serviceFeeUzs}
                    onChange={(e) =>
                      setPricingRule((r) =>
                        r ? { ...r, serviceFeeUzs: Number(e.target.value) } : r,
                      )
                    }
                    className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold"
              >
                Tarif Qoidasini Saqlash
              </button>
            </form>

            <div className="xl:col-span-7 bg-white rounded-xl border border-slate-200 shadow-sm p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-bold text-slate-900 flex items-center gap-2">
                  <Navigation className="w-4 h-4 text-amber-500" />
                  Jonli Masofa va Dostavka Narxi Simulyatori
                </h3>
                <select
                  value={simVendorId}
                  onChange={(e) => setSimVendorId(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 text-sm"
                >
                  {vendors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>

              <SatelliteMap
                vendors={vendors}
                selectedPoint={simDropoff}
                routeGeometry={simQuote?.geometry ?? null}
                onMapClick={(lat, lng) => void handleSimulateDropoff(lat, lng)}
                heightClass="h-[320px]"
                hintText="Mijoz manzilini belgilash uchun xaritani bosing — yo‘l va narx darhol chiqadi"
              />

              {simQuote && (
                <div className="grid grid-cols-3 gap-3 bg-amber-50 border border-amber-200 rounded-xl p-4">
                  <div>
                    <div className="text-xs text-amber-800">Yo‘l masofasi</div>
                    <div className="text-lg font-bold text-slate-900">
                      {simQuote.distanceKm} km ({simQuote.routingSource})
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-amber-800">Taxminiy vaqt</div>
                    <div className="text-lg font-bold text-slate-900">
                      {Math.ceil(simQuote.estimatedDurationSec / 60)} daqiqa
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-amber-800">Dinamik narx</div>
                    <div className="text-lg font-bold text-emerald-700">
                      {formatUzs(simQuote.deliveryFeeUzs)}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: COURIERS */}
        {tab === 'couriers' && (
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Kuryer</th>
                    <th className="px-4 py-3">Transport</th>
                    <th className="px-4 py-3">Maks. masofa</th>
                    <th className="px-4 py-3">Online holat</th>
                    <th className="px-4 py-3">Tasdiq</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {couriers.map((c) => {
                    const meta = VEHICLE_LABELS[c.vehicleType] ?? {
                      label: c.vehicleType,
                      emoji: '🚕',
                    };
                    return (
                      <tr key={c.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">
                            {c.user.fullName}
                          </div>
                          <div className="text-xs text-slate-500">
                            {c.user.phone}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-medium">
                            {meta.emoji} {meta.label}
                          </span>
                          {c.plateNumber && (
                            <div className="text-xs text-slate-500 font-mono">
                              {c.vehicleModel} • {c.plateNumber}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-medium">
                          {c.maxDistanceKm} km
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                              c.isOnline
                                ? 'bg-sky-100 text-sky-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {c.isOnline ? 'Online' : 'Offline'}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            type="button"
                            onClick={() => void handleVerifyCourier(c)}
                            className={`inline-flex items-center gap-1 px-3 py-1 rounded-lg text-xs font-semibold ${
                              c.isVerified
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {c.isVerified ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" /> Tasdiqlangan
                              </>
                            ) : (
                              <>
                                <ShieldAlert className="w-3.5 h-3.5" /> Bloklangan
                              </>
                            )}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 5: FINANCE & ORDERS */}
        {tab === 'finance' && (
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 font-semibold text-slate-800 flex items-center gap-2">
                <Coins className="w-4 h-4 text-emerald-600" />
                So‘nggi Buyurtmalar ({orders.length})
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                    <tr>
                      <th className="px-4 py-3">Buyurtma</th>
                      <th className="px-4 py-3">Do‘kon</th>
                      <th className="px-4 py-3">To‘lov</th>
                      <th className="px-4 py-3">Summa</th>
                      <th className="px-4 py-3">Holat</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {orders.map((o) => {
                      const st = ORDER_STATUS_UZ[o.status] ?? {
                        label: o.status,
                        cls: 'bg-slate-100 text-slate-700',
                      };
                      return (
                        <tr key={o.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3">
                            <div className="font-mono font-semibold text-slate-900">
                              {o.orderNumber}
                            </div>
                            <div className="text-xs text-slate-500">
                              {o.dropoffAddress}
                            </div>
                          </td>
                          <td className="px-4 py-3">{o.vendor?.name ?? '-'}</td>
                          <td className="px-4 py-3 text-xs">
                            <span className="font-semibold">{o.paymentMethod}</span>{' '}
                            <span className="text-slate-500">
                              ({o.paymentStatus})
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-semibold">
                              {formatUzs(o.totalUzs)}
                            </div>
                            <div className="text-xs text-slate-500">
                              Dostavka: {formatUzs(o.deliveryFeeUzs)}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`px-2.5 py-1 rounded-full text-xs font-semibold ${st.cls}`}
                            >
                              {st.label}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {walletsSummary && (
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="p-4 border-b border-slate-100 font-semibold text-slate-800">
                  Pul Yechish So‘rovlari ({walletsSummary.withdrawals.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                      <tr>
                        <th className="px-4 py-3">Egasi</th>
                        <th className="px-4 py-3">Karta / Hisob</th>
                        <th className="px-4 py-3">Summa</th>
                        <th className="px-4 py-3">Holat</th>
                        <th className="px-4 py-3">Amal</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {walletsSummary.withdrawals.length === 0 ? (
                        <tr>
                          <td
                            colSpan={5}
                            className="px-4 py-6 text-center text-slate-400"
                          >
                            Hozircha pul yechish so‘rovlari yo‘q
                          </td>
                        </tr>
                      ) : (
                        walletsSummary.withdrawals.map((w) => (
                          <tr key={w.id}>
                            <td className="px-4 py-3 text-xs font-semibold">
                              {w.wallet.ownerType}
                            </td>
                            <td className="px-4 py-3 font-mono text-xs">
                              {w.destination}
                            </td>
                            <td className="px-4 py-3 font-semibold">
                              {formatUzs(w.amountUzs)}
                            </td>
                            <td className="px-4 py-3 text-xs">{w.status}</td>
                            <td className="px-4 py-3 space-x-2">
                              {w.status === 'PENDING' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleWithdrawalStatus(w.id, 'PAID')
                                    }
                                    className="px-2.5 py-1 rounded bg-emerald-600 text-white text-xs"
                                  >
                                    To‘landi
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleWithdrawalStatus(
                                        w.id,
                                        'REJECTED',
                                      )
                                    }
                                    className="px-2.5 py-1 rounded bg-rose-600 text-white text-xs"
                                  >
                                    Rad etish
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
