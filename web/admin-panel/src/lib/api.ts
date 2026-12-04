export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

const TOKEN_KEY = 'guzar_admin_token';
const USER_KEY = 'guzar_admin_user';

export interface AuthUser {
  id: string;
  phone: string;
  fullName: string;
  role: string;
}

export interface Vendor {
  id: string;
  name: string;
  category: 'FASTFOOD' | 'RESTAURANT' | 'CAFE' | 'OSHXONA' | 'SHOP';
  description?: string | null;
  phone: string;
  addressText: string;
  lat: number;
  lng: number;
  isOpen: boolean;
  isActive: boolean;
  commissionRate: number;
  prepTimeAvgMin: number;
  products?: Array<{ id: string; name: string; priceUzs: number; isAvailable: boolean }>;
}

export interface Courier {
  id: string;
  vehicleType: 'WALK' | 'BIKE' | 'SCOOTER' | 'CAR';
  vehicleModel?: string | null;
  plateNumber?: string | null;
  isOnline: boolean;
  isVerified: boolean;
  maxDistanceKm: number;
  lastLat?: number | null;
  lastLng?: number | null;
  lastLocationAt?: string | null;
  user: {
    id: string;
    fullName: string;
    phone: string;
    isActive: boolean;
  };
  orders?: Array<{ id: string; orderNumber: string; status: string }>;
}

export interface PricingRule {
  id: string;
  city: string;
  baseDistanceKm: number;
  basePriceUzs: number;
  pricePerExtraKmUzs: number;
  nightFeeUzs: number;
  nightStartHour: number;
  nightEndHour: number;
  surgeMultiplier: number;
  serviceFeeUzs: number;
  isActive: boolean;
}

export interface QuoteResult {
  distanceMeters: number;
  distanceKm: number;
  estimatedDurationSec: number;
  routingSource: 'OSRM' | 'FALLBACK';
  geometry: [number, number][];
  deliveryFeeUzs: number;
  serviceFeeUzs: number;
  nightFeeAppliedUzs: number;
  surgeMultiplier: number;
}

export interface OrderRecord {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: 'ONLINE' | 'CASH';
  paymentStatus: string;
  itemsSubtotalUzs: number;
  deliveryFeeUzs: number;
  totalUzs: number;
  distanceMeters: number;
  dropoffAddress: string;
  pickupPin: string;
  deliveryPin: string;
  createdAt: string;
  vendor?: { id: string; name: string };
  courier?: { id: string; vehicleType: string } | null;
  items: Array<{ id: string; productNameSnapshot: string; quantity: number; lineTotalUzs: number }>;
}

export interface PlatformWalletsSummary {
  escrowBalanceUzs: number;
  revenueBalanceUzs: number;
  wallets: Array<{
    id: string;
    ownerType: string;
    ownerId: string;
    balanceUzs: number;
  }>;
  withdrawals: Array<{
    id: string;
    amountUzs: number;
    destination: string;
    status: 'PENDING' | 'APPROVED' | 'PAID' | 'REJECTED';
    note?: string | null;
    createdAt: string;
    wallet: { ownerType: string; ownerId: string; balanceUzs: number };
  }>;
}

export interface MapConfig {
  city: string;
  center: { lat: number; lng: number };
  defaultZoom: number;
  minZoom: number;
  maxZoom: number;
  layers: {
    satellite: string;
    labels: string;
    streets: string;
  };
}

export function getToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function saveAuth(token: string, user: AuthUser) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function getSavedUser(): AuthUser | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function clearAuth() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_URL}/api/v1${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let msg = `Xatolik (${res.status})`;
    try {
      const body = (await res.json()) as { message?: string | string[] };
      if (Array.isArray(body.message)) msg = body.message.join(', ');
      else if (body.message) msg = body.message;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  return (await res.json()) as T;
}

export function formatUzs(amount: number): string {
  return `${new Intl.NumberFormat('uz-UZ').format(amount)} so‘m`;
}

export const VEHICLE_LABELS: Record<string, { label: string; emoji: string }> = {
  CAR: { label: 'Avtomobil', emoji: '🚕' },
  SCOOTER: { label: 'Skuter', emoji: '🛵' },
  BIKE: { label: 'Velosiped', emoji: '🚲' },
  WALK: { label: 'Piyoda', emoji: '🚶' },
};

export const CATEGORY_LABELS: Record<string, string> = {
  FASTFOOD: 'Fastfood',
  RESTAURANT: 'Restoran',
  CAFE: 'Kafe',
  OSHXONA: 'Oshxona',
  SHOP: 'Do‘kon',
};

export const ORDER_STATUS_UZ: Record<string, { label: string; cls: string }> = {
  PENDING_PAYMENT: { label: 'To‘lov kutilmoqda', cls: 'bg-slate-100 text-slate-700' },
  WAITING_VENDOR: { label: 'Kafe tasdig‘ida', cls: 'bg-amber-100 text-amber-800' },
  PREPARING: { label: 'Tayyorlanmoqda', cls: 'bg-orange-100 text-orange-800' },
  SEARCHING_COURIER: { label: 'Kuryer qidirilmoqda', cls: 'bg-sky-100 text-sky-800' },
  COURIER_ASSIGNED: { label: 'Kuryer yo‘lda (kafega)', cls: 'bg-indigo-100 text-indigo-800' },
  PICKED_UP: { label: 'Yetkazilmoqda', cls: 'bg-purple-100 text-purple-800' },
  DELIVERED: { label: 'Yetkazildi', cls: 'bg-emerald-100 text-emerald-800' },
  CANCELLED: { label: 'Bekor qilindi', cls: 'bg-rose-100 text-rose-800' },
};
