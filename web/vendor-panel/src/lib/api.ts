export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000';

const TOKEN_KEY = 'guzar_vendor_token';
const USER_KEY = 'guzar_vendor_user';

export interface AuthUser {
  id: string;
  phone: string;
  fullName: string;
  role: string;
  vendorId?: string | null;
}

export interface Product {
  id: string;
  vendorId: string;
  name: string;
  description?: string | null;
  priceUzs: number;
  categoryName: string;
  isAvailable: boolean;
  weightGrams: number;
}

export interface VendorDetail {
  id: string;
  name: string;
  category: string;
  addressText: string;
  isOpen: boolean;
  commissionRate: number;
  prepTimeAvgMin: number;
  products: Product[];
}

export interface VendorOrder {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: 'ONLINE' | 'CASH';
  paymentStatus: string;
  itemsSubtotalUzs: number;
  deliveryFeeUzs: number;
  totalUzs: number;
  dropoffAddress: string;
  customerNote?: string | null;
  pickupPin: string;
  prepTimeMin?: number | null;
  createdAt: string;
  courier?: { id: string; vehicleType: string; plateNumber?: string | null } | null;
  items: Array<{
    id: string;
    productNameSnapshot: string;
    unitPriceUzs: number;
    quantity: number;
    lineTotalUzs: number;
  }>;
}

export interface WalletData {
  wallet: {
    id: string;
    balanceUzs: number;
    ownerType: string;
  };
  entries: Array<{
    id: string;
    amountUzs: number;
    entryType: string;
    description: string;
    createdAt: string;
  }>;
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
