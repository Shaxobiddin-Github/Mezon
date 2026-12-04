'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { io } from 'socket.io-client';
import {
  Bell,
  Check,
  ChefHat,
  Clock,
  LogOut,
  Plus,
  Power,
  RefreshCw,
  UtensilsCrossed,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from 'lucide-react';
import {
  API_URL,
  apiFetch,
  AuthUser,
  clearAuth,
  formatUzs,
  getSavedUser,
  getToken,
  VendorDetail,
  VendorOrder,
  WalletData,
} from '@/lib/api';
import { playOrderAlert } from '@/lib/sound';

type VendorTab = 'orders' | 'menu' | 'wallet';

export default function VendorDashboardPage() {
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [vendor, setVendor] = useState<VendorDetail | null>(null);
  const [orders, setOrders] = useState<VendorOrder[]>([]);
  const [walletData, setWalletData] = useState<WalletData | null>(null);
  const [tab, setTab] = useState<VendorTab>('orders');
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState('');

  const [soundEnabled, setSoundEnabled] = useState(true);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;
  const [socketConnected, setSocketConnected] = useState(false);

  const [prepTimes, setPrepTimes] = useState<Record<string, number>>({});
  const [newProduct, setNewProduct] = useState({
    name: '',
    priceUzs: 20000,
    categoryName: 'Fastfood',
    weightGrams: 300,
  });
  const [withdrawForm, setWithdrawForm] = useState({
    amountUzs: 50000,
    destination: '8600 ',
  });

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 3500);
  }, []);

  const loadData = useCallback(
    async (vendorId: string) => {
      try {
        const [vDetail, myOrders, wData] = await Promise.all([
          apiFetch<VendorDetail>(`/vendors/${vendorId}`),
          apiFetch<VendorOrder[]>('/orders/my'),
          apiFetch<WalletData>('/wallets/me'),
        ]);
        setVendor(vDetail);
        setOrders(myOrders);
        setWalletData(wData);
      } catch (err) {
        showToast((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [showToast],
  );

  useEffect(() => {
    const token = getToken();
    const saved = getSavedUser();
    if (!token || !saved || saved.role !== 'VENDOR_OWNER' || !saved.vendorId) {
      router.replace('/login');
      return;
    }
    setUser(saved);
    void loadData(saved.vendorId);
  }, [router, loadData]);

  // Socket.IO live room for vendor:<vendorId>
  useEffect(() => {
    if (!user?.vendorId) return;
    const vendorId = user.vendorId;
    const socket = io(API_URL, { transports: ['websocket', 'polling'] });

    socket.on('connect', () => {
      setSocketConnected(true);
      socket.emit('join', { room: `vendor:${vendorId}` });
    });

    socket.on('disconnect', () => {
      setSocketConnected(false);
    });

    socket.on('order:new_for_vendor', (newOrder: VendorOrder) => {
      if (soundEnabledRef.current) {
        playOrderAlert();
      }
      showToast(`🔔 Yangi buyurtma: #${newOrder.orderNumber}`);
      void loadData(vendorId);
    });

    socket.on('order:courier_assigned', () => {
      void loadData(vendorId);
    });

    socket.on('order:picked_up', () => {
      void loadData(vendorId);
    });

    socket.on('order:cancelled', () => {
      void loadData(vendorId);
    });

    return () => {
      socket.disconnect();
    };
  }, [user, loadData, showToast]);

  async function handleToggleOpen() {
    if (!vendor) return;
    try {
      const updated = await apiFetch<{ isOpen: boolean }>(
        `/vendors/${vendor.id}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isOpen: !vendor.isOpen }),
        },
      );
      setVendor((v) => (v ? { ...v, isOpen: updated.isOpen } : v));
      showToast(updated.isOpen ? 'Do‘kon ochildi' : 'Do‘kon yopildi');
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleAcceptOrder(orderId: string) {
    if (!vendor) return;
    try {
      const mins = prepTimes[orderId] ?? vendor.prepTimeAvgMin ?? 15;
      await apiFetch(`/orders/${orderId}/vendor-accept`, {
        method: 'POST',
        body: JSON.stringify({ prepTimeMin: mins }),
      });
      showToast('Buyurtma qabul qilindi va yaqin kuryerlarga yuborildi!');
      await loadData(vendor.id);
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleRejectOrder(orderId: string) {
    if (!vendor) return;
    try {
      await apiFetch(`/orders/${orderId}/vendor-reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Kafe bandligi sababli rad etildi' }),
      });
      showToast('Buyurtma rad etildi');
      await loadData(vendor.id);
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleToggleStopList(productId: string, currentAvailable: boolean) {
    if (!vendor) return;
    try {
      await apiFetch(`/vendors/${vendor.id}/products/${productId}`, {
        method: 'PATCH',
        body: JSON.stringify({ isAvailable: !currentAvailable }),
      });
      showToast(
        !currentAvailable
          ? 'Mahsulot menyuga qaytarildi'
          : 'Mahsulot stop-listga olindi',
      );
      await loadData(vendor.id);
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleAddProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!vendor) return;
    try {
      await apiFetch(`/vendors/${vendor.id}/products`, {
        method: 'POST',
        body: JSON.stringify({
          name: newProduct.name,
          priceUzs: Number(newProduct.priceUzs),
          categoryName: newProduct.categoryName,
          weightGrams: Number(newProduct.weightGrams),
        }),
      });
      setNewProduct({
        name: '',
        priceUzs: 20000,
        categoryName: 'Fastfood',
        weightGrams: 300,
      });
      showToast('Yangi mahsulot qo‘shildi!');
      await loadData(vendor.id);
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  async function handleWithdraw(e: React.FormEvent) {
    e.preventDefault();
    if (!vendor) return;
    try {
      await apiFetch('/wallets/withdraw', {
        method: 'POST',
        body: JSON.stringify({
          amountUzs: Number(withdrawForm.amountUzs),
          destination: withdrawForm.destination,
        }),
      });
      showToast('Pul yechish so‘rovi yuborildi!');
      await loadData(vendor.id);
    } catch (err) {
      showToast((err as Error).message);
    }
  }

  if (!user || loading || !vendor) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-amber-50 text-slate-600">
        Kabinet yuklanmoqda...
      </div>
    );
  }

  const incomingOrders = orders.filter((o) => o.status === 'WAITING_VENDOR');
  const activeOrders = orders.filter((o) =>
    ['PREPARING', 'SEARCHING_COURIER', 'COURIER_ASSIGNED'].includes(o.status),
  );
  const completedOrders = orders.filter((o) =>
    ['PICKED_UP', 'DELIVERED', 'CANCELLED'].includes(o.status),
  );

  return (
    <div className="min-h-screen bg-amber-50/50">
      {/* Sticky Kitchen Header */}
      <header className="sticky top-0 z-20 bg-white border-b border-amber-200 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center">
              <ChefHat className="w-6 h-6" />
            </div>
            <div>
              <h1 className="font-bold text-slate-900 text-lg leading-tight">
                {vendor.name}
              </h1>
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span>{vendor.addressText}</span>
                <span>•</span>
                <span
                  className={
                    socketConnected ? 'text-emerald-600 font-semibold' : 'text-rose-500'
                  }
                >
                  {socketConnected ? '● Jonli aloqa' : '○ Aloqa uzilgan'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                if (next) playOrderAlert();
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold border ${
                soundEnabled
                  ? 'bg-amber-50 text-amber-800 border-amber-300'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              {soundEnabled ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
              {soundEnabled ? 'Ovoz yoqilgan' : 'Ovoz o‘chirilgan'}
            </button>

            <button
              type="button"
              onClick={() => void handleToggleOpen()}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition ${
                vendor.isOpen
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : 'bg-rose-600 text-white hover:bg-rose-700'
              }`}
            >
              <Power className="w-4 h-4" />
              {vendor.isOpen ? 'Ochiq (Buyurtma oladi)' : 'Yopiq'}
            </button>

            <button
              type="button"
              onClick={() => void loadData(vendor.id)}
              className="p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              title="Yangilash"
            >
              <RefreshCw className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                clearAuth();
                router.replace('/login');
              }}
              className="p-2 rounded-lg border border-slate-200 bg-white text-slate-600 hover:text-rose-600"
              title="Chiqish"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-navigation tabs */}
        <div className="max-w-7xl mx-auto px-4 flex items-center gap-2 border-t border-slate-100">
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`inline-flex items-center gap-2 px-4 py-3 text-sm font-semibold border-b-2 transition ${
              tab === 'orders'
                ? 'border-amber-500 text-amber-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Bell className="w-4 h-4" />
            Buyurtmalar
            {incomingOrders.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-xs">
                {incomingOrders.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('menu')}
            className={`inline-flex items-center gap-2 px-4 py-3 text-sm font-semibold border-b-2 transition ${
              tab === 'menu'
                ? 'border-amber-500 text-amber-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <UtensilsCrossed className="w-4 h-4" />
            Menyu & Stop-list ({vendor.products.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('wallet')}
            className={`inline-flex items-center gap-2 px-4 py-3 text-sm font-semibold border-b-2 transition ${
              tab === 'wallet'
                ? 'border-amber-500 text-amber-700'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Wallet className="w-4 h-4" />
            Balans: {formatUzs(walletData?.wallet.balanceUzs ?? 0)}
          </button>
        </div>
      </header>

      <main className="max-w-7xl mx-auto p-4 lg:p-6">
        {toast && (
          <div className="mb-4 px-4 py-3 rounded-xl bg-slate-900 text-white text-sm font-medium shadow">
            {toast}
          </div>
        )}

        {/* TAB 1: ORDERS */}
        {tab === 'orders' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Column 1: Incoming */}
            <section className="space-y-3">
              <h2 className="font-bold text-slate-900 flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse" />
                Yangi buyurtmalar ({incomingOrders.length})
              </h2>
              {incomingOrders.length === 0 ? (
                <div className="bg-white rounded-xl p-6 border border-slate-200 text-center text-sm text-slate-400">
                  Hozircha yangi buyurtma yo‘q
                </div>
              ) : (
                incomingOrders.map((o) => (
                  <div
                    key={o.id}
                    className="bg-white rounded-xl p-4 border-2 border-amber-400 shadow-md space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold text-slate-900">
                        {o.orderNumber}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                          o.paymentMethod === 'ONLINE'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {o.paymentMethod === 'ONLINE'
                          ? 'Onlayn to‘langan'
                          : 'Naqd pul'}
                      </span>
                    </div>

                    <div className="bg-slate-50 rounded-lg p-3 space-y-1 text-sm">
                      {o.items.map((item) => (
                        <div
                          key={item.id}
                          className="flex items-center justify-between font-medium"
                        >
                          <span>
                            {item.quantity} × {item.productNameSnapshot}
                          </span>
                          <span>{formatUzs(item.lineTotalUzs)}</span>
                        </div>
                      ))}
                      <div className="pt-2 border-t border-slate-200 flex justify-between font-bold text-slate-900">
                        <span>Do‘kon ulushi (0% komissiya):</span>
                        <span className="text-emerald-700">
                          {formatUzs(o.itemsSubtotalUzs)}
                        </span>
                      </div>
                    </div>

                    <div className="text-xs text-slate-500">
                      Manzil: {o.dropoffAddress}
                      {o.customerNote && (
                        <div className="mt-1 text-amber-700 font-medium">
                          Izoh: {o.customerNote}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-xs">
                      <Clock className="w-4 h-4 text-slate-400" />
                      <span>Tayyorlash vaqti:</span>
                      <select
                        value={prepTimes[o.id] ?? 15}
                        onChange={(e) =>
                          setPrepTimes((p) => ({
                            ...p,
                            [o.id]: Number(e.target.value),
                          }))
                        }
                        className="px-2 py-1 rounded border border-slate-300 font-semibold"
                      >
                        <option value={10}>10 daq</option>
                        <option value={15}>15 daq</option>
                        <option value={20}>20 daq</option>
                        <option value={30}>30 daq</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleAcceptOrder(o.id)}
                        className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold"
                      >
                        <Check className="w-4 h-4" /> Qabul qilish
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRejectOrder(o.id)}
                        className="inline-flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-700 text-sm font-bold"
                      >
                        <X className="w-4 h-4" /> Rad etish
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>

            {/* Column 2: Preparing / Waiting Courier (Shows Pickup PIN!) */}
            <section className="space-y-3">
              <h2 className="font-bold text-slate-900">
                Kuryer kutilmoqda / Tayyor ({activeOrders.length})
              </h2>
              {activeOrders.length === 0 ? (
                <div className="bg-white rounded-xl p-6 border border-slate-200 text-center text-sm text-slate-400">
                  Faol buyurtmalar yo‘q
                </div>
              ) : (
                activeOrders.map((o) => (
                  <div
                    key={o.id}
                    className="bg-white rounded-xl p-4 border border-slate-200 shadow-sm space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-bold">{o.orderNumber}</span>
                      <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-indigo-100 text-indigo-800">
                        {o.status === 'COURIER_ASSIGNED'
                          ? 'Kuryer kelmoqda'
                          : 'Kuryer qidirilmoqda'}
                      </span>
                    </div>

                    <div className="text-sm space-y-1">
                      {o.items.map((item) => (
                        <div key={item.id}>
                          {item.quantity} × {item.productNameSnapshot}
                        </div>
                      ))}
                    </div>

                    {/* Prominent Pickup PIN for Courier */}
                    <div className="bg-amber-50 border-2 border-dashed border-amber-400 rounded-xl p-3 text-center">
                      <div className="text-xs text-amber-800 font-medium">
                        Kuryerga berish kodi (Pickup PIN)
                      </div>
                      <div className="text-3xl font-black tracking-widest text-slate-900 mt-1 font-mono">
                        {o.pickupPin}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </section>

            {/* Column 3: Picked up / Completed */}
            <section className="space-y-3">
              <h2 className="font-bold text-slate-900">
                Yo‘lda va Yakunlangan ({completedOrders.length})
              </h2>
              {completedOrders.length === 0 ? (
                <div className="bg-white rounded-xl p-6 border border-slate-200 text-center text-sm text-slate-400">
                  Tarix bo‘sh
                </div>
              ) : (
                completedOrders.slice(0, 10).map((o) => (
                  <div
                    key={o.id}
                    className="bg-white rounded-xl p-4 border border-slate-200 shadow-sm flex items-center justify-between"
                  >
                    <div>
                      <div className="font-mono font-semibold text-sm">
                        {o.orderNumber}
                      </div>
                      <div className="text-xs text-slate-500">
                        {formatUzs(o.itemsSubtotalUzs)} • {o.paymentMethod}
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-full text-xs font-semibold ${
                        o.status === 'DELIVERED'
                          ? 'bg-emerald-100 text-emerald-800'
                          : o.status === 'PICKED_UP'
                            ? 'bg-purple-100 text-purple-800'
                            : 'bg-rose-100 text-rose-800'
                      }`}
                    >
                      {o.status === 'DELIVERED'
                        ? 'Yetkazildi'
                        : o.status === 'PICKED_UP'
                          ? 'Kuryer olib ketdi'
                          : 'Bekor qilindi'}
                    </span>
                  </div>
                ))
              )}
            </section>
          </div>
        )}

        {/* TAB 2: MENU & STOP-LIST */}
        {tab === 'menu' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
              {vendor.products.map((p) => (
                <div
                  key={p.id}
                  className={`bg-white rounded-xl p-4 border shadow-sm flex items-center justify-between gap-3 ${
                    p.isAvailable ? 'border-slate-200' : 'border-rose-200 bg-rose-50/40'
                  }`}
                >
                  <div>
                    <div className="text-xs text-slate-400">{p.categoryName}</div>
                    <div className="font-bold text-slate-900">{p.name}</div>
                    <div className="text-sm font-semibold text-amber-700 mt-1">
                      {formatUzs(p.priceUzs)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleToggleStopList(p.id, p.isAvailable)}
                    className={`px-3 py-2 rounded-lg text-xs font-bold shrink-0 ${
                      p.isAvailable
                        ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                        : 'bg-rose-600 text-white hover:bg-rose-700'
                    }`}
                  >
                    {p.isAvailable ? '✓ Mavjud' : 'Stop-listda'}
                  </button>
                </div>
              ))}
            </div>

            <form
              onSubmit={handleAddProduct}
              className="lg:col-span-4 bg-white rounded-xl p-5 border border-slate-200 shadow-sm space-y-3 h-fit"
            >
              <h3 className="font-bold text-slate-900 flex items-center gap-2">
                <Plus className="w-4 h-4 text-amber-600" />
                Yangi mahsulot qo‘shish
              </h3>
              <input
                type="text"
                placeholder="Mahsulot nomi (masalan: Chizburger)"
                value={newProduct.name}
                onChange={(e) =>
                  setNewProduct((p) => ({ ...p, name: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                required
              />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-500">Narxi (so‘m)</label>
                  <input
                    type="number"
                    step="500"
                    value={newProduct.priceUzs}
                    onChange={(e) =>
                      setNewProduct((p) => ({
                        ...p,
                        priceUzs: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm mt-1"
                    required
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-500">Bo‘lim</label>
                  <input
                    type="text"
                    value={newProduct.categoryName}
                    onChange={(e) =>
                      setNewProduct((p) => ({
                        ...p,
                        categoryName: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm mt-1"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full py-2.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-semibold text-sm"
              >
                + Menyuga Qo‘shish
              </button>
            </form>
          </div>
        )}

        {/* TAB 3: WALLET */}
        {tab === 'wallet' && walletData && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 space-y-4">
              <div className="bg-gradient-to-br from-emerald-600 to-teal-700 text-white rounded-2xl p-6 shadow-md">
                <div className="text-sm text-emerald-100">
                  Joriy do‘kon balansi (0% komissiya)
                </div>
                <div className="text-3xl font-extrabold mt-2">
                  {formatUzs(walletData.wallet.balanceUzs)}
                </div>
              </div>

              <form
                onSubmit={handleWithdraw}
                className="bg-white rounded-xl p-5 border border-slate-200 shadow-sm space-y-3"
              >
                <h3 className="font-bold text-slate-900">
                  Kartaga pul yechish so‘rovi
                </h3>
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={withdrawForm.amountUzs}
                  onChange={(e) =>
                    setWithdrawForm((w) => ({
                      ...w,
                      amountUzs: Number(e.target.value),
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                  placeholder="Summa (so‘m)"
                  required
                />
                <input
                  type="text"
                  value={withdrawForm.destination}
                  onChange={(e) =>
                    setWithdrawForm((w) => ({ ...w, destination: e.target.value }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-mono"
                  placeholder="Karta raqami (8600 ...)"
                  required
                />
                <button
                  type="submit"
                  className="w-full py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm"
                >
                  So‘rov Yuborish
                </button>
              </form>
            </div>

            <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-100 font-bold text-slate-800">
                O‘tkazmalar Tarixi
              </div>
              <div className="divide-y divide-slate-100">
                {walletData.entries.length === 0 ? (
                  <div className="p-6 text-center text-sm text-slate-400">
                    Hozircha tranzaksiyalar yo‘q
                  </div>
                ) : (
                  walletData.entries.map((entry) => (
                    <div
                      key={entry.id}
                      className="p-4 flex items-center justify-between text-sm"
                    >
                      <div>
                        <div className="font-medium text-slate-900">
                          {entry.description}
                        </div>
                        <div className="text-xs text-slate-400">
                          {new Date(entry.createdAt).toLocaleString('uz-UZ')}
                        </div>
                      </div>
                      <div className="font-bold text-emerald-700">
                        {formatUzs(entry.amountUzs)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
