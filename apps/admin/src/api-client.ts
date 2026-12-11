import type {
  BusinessTypeListResponseDto,
  MerchantProfileResponseDto,
  SaveMerchantProfileRequestDto,
  B2bBuyersResponseDto,
  B2bCustomersResponseDto,
  SaveB2bBuyerRequestDto,
  SaveB2bBuyerResponseDto,
  SaveTradePermitRequestDto,
  TradePermitsResponseDto,
  BookingDto,
  BookingResourceDto,
  BookingServiceDto,
  BookingSetupResponseDto,
  BookingStatusDto,
  CreateCabinetBookingRequestDto,
  SaveBookingResourceRequestDto,
  SaveBookingServiceRequestDto,
  AdminShopProductDto,
  AdminShopSettingsDto,
  SaveAdminShopRequestDto,
  ShopOrderDto,
  ShopProductMenuDto,
  ShopOrderStatusDto,
  AdminCustomerDetailResponseDto,
  AdminCustomersQueryDto,
  AdminCustomersResponseDto,
  AdminDashboardResponseDto,
  AdminProductsResponseDto,
  AdminReceiptDetailResponseDto,
  AdminReceiptsQueryDto,
  AdminReceiptsResponseDto,
  CloudLoginRequestDto,
  DailySalesReportQueryDto,
  DailySalesReportResponseDto,
} from '@mezon/contracts';

/** C29: a product photo as the cabinet receives it. */
export interface ProductPhoto {
  readonly productId: string;
  readonly mime: string;
  readonly dataBase64: string;
}

/** Editable fields of a product, for the cabinet's product form. */
export interface ProductDetail {
  readonly productId: string;
  readonly name: string;
  readonly unit: string;
  readonly sku: string | null;
  readonly categoryId: string | null;
  readonly categoryName: string | null;
  /** True when stock is not counted (a dish, a service). */
  readonly unlimited: boolean;
  readonly hasVariants: boolean;
  readonly barcodes: readonly string[];
}

export interface CatalogCategory {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
}

/** What the product form sends; price is in tiyin. */
export interface ProductFormBody {
  name?: string;
  unit?: string;
  price?: string;
  sku?: string | null;
  categoryName?: string;
  unlimited?: boolean;
  barcodes?: string[];
}

export interface AdminUser {
  readonly id: string;
  readonly organizationId: string;
  readonly role: 'owner' | 'manager';
  readonly name: string;
}

/** API failure with the HTTP status, so the UI can show a localized message (T2.7a R3). */
export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AdminApiError';
  }
}

export class AdminApiClient {
  private accessToken: string | null = null;
  private onUnauthorized: (() => void) | null = null;
  private impersonating = false;

  setAccessToken(token: string | null) {
    this.accessToken = token;
  }

  /**
   * A platform superadmin entered this organization with a short-lived token. That token is never
   * refreshed: the refresh cookie in this browser, if any, belongs to somebody else's session.
   */
  startImpersonation(token: string) {
    this.accessToken = token;
    this.impersonating = true;
  }

  isImpersonating(): boolean {
    return this.impersonating;
  }

  setOnUnauthorized(callback: () => void) {
    this.onUnauthorized = callback;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
    retryOn401 = true,
  ): Promise<T> {
    const headers = new Headers(options.headers ?? {});
    headers.set('Accept', 'application/json');

    if (this.accessToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${this.accessToken}`);
    }

    const res = await fetch(endpoint, {
      ...options,
      headers,
      credentials: 'include',
    });

    if (res.status === 401 && retryOn401 && endpoint !== '/api/v1/admin/auth/login') {
      try {
        if (this.impersonating) throw new Error('Impersonation tokens are not refreshed');
        const refreshed = await this.refresh();
        this.accessToken = refreshed.accessToken;
        headers.set('Authorization', `Bearer ${this.accessToken}`);
        return this.request<T>(endpoint, { ...options, headers }, false);
      } catch {
        this.accessToken = null;
        this.onUnauthorized?.();
        throw new AdminApiError(401, 'Sessiya muddati tugadi. Iltimos, qaytadan kiring.');
      }
    }

    if (!res.ok) {
      let errMsg = `Server xatosi: ${res.status}`;
      try {
        const errJson = (await res.json()) as { message?: string; error?: string };
        errMsg = errJson.message ?? errJson.error ?? errMsg;
      } catch {
        // ignore
      }
      throw new AdminApiError(res.status, errMsg);
    }

    return res.json() as Promise<T>;
  }

  async login(payload: CloudLoginRequestDto): Promise<{ accessToken: string; user: AdminUser }> {
    const res = await this.request<{ accessToken: string; user: AdminUser }>(
      '/api/v1/admin/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      false,
    );
    this.accessToken = res.accessToken;
    return res;
  }

  async refresh(): Promise<{ accessToken: string }> {
    const res = await fetch('/api/v1/admin/auth/refresh', {
      method: 'POST',
      headers: {
        'X-Mezon-Admin': '1', // A3 CSRF guard
        Accept: 'application/json',
      },
      credentials: 'include',
    });

    if (!res.ok) {
      throw new Error('Refresh failed');
    }

    const data = (await res.json()) as { accessToken: string };
    this.accessToken = data.accessToken;
    return data;
  }

  async logout(): Promise<void> {
    if (this.impersonating) {
      // Nothing to revoke on the server, and the cookie session (if any) is not ours to end.
      this.accessToken = null;
      this.impersonating = false;
      return;
    }
    try {
      await fetch('/api/v1/admin/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Mezon-Admin': '1' }, // A3 CSRF guard
      });
    } finally {
      this.accessToken = null;
    }
  }

  /** Changes the signed-in user's own password; every other session of the user ends. */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await this.request<unknown>('/api/v1/admin/auth/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Mezon-Admin': '1' },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }

  async getDashboard(params?: {
    storeId?: string;
    tz?: string;
  }): Promise<AdminDashboardResponseDto> {
    const query = new URLSearchParams();
    if (params?.storeId) query.set('storeId', params.storeId);
    if (params?.tz) query.set('tz', params.tz);
    const qs = query.toString() ? `?${query.toString()}` : '';
    return this.request<AdminDashboardResponseDto>(`/api/v1/admin/dashboard${qs}`);
  }

  async getReceipts(params?: AdminReceiptsQueryDto): Promise<AdminReceiptsResponseDto> {
    const query = new URLSearchParams();
    if (params?.storeId) query.set('storeId', params.storeId);
    if (params?.status) query.set('status', params.status);
    if (params?.cursor) query.set('cursor', params.cursor);
    if (params?.limit) query.set('limit', params.limit.toString());
    const qs = query.toString() ? `?${query.toString()}` : '';
    return this.request<AdminReceiptsResponseDto>(`/api/v1/admin/receipts${qs}`);
  }

  async getReceiptDetail(receiptId: string): Promise<AdminReceiptDetailResponseDto> {
    return this.request<AdminReceiptDetailResponseDto>(`/api/v1/admin/receipts/${receiptId}`);
  }

  async getCustomers(params?: AdminCustomersQueryDto): Promise<AdminCustomersResponseDto> {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.cursor) query.set('cursor', params.cursor);
    if (params?.limit) query.set('limit', params.limit.toString());
    const qs = query.toString() ? `?${query.toString()}` : '';
    return this.request<AdminCustomersResponseDto>(`/api/v1/admin/customers${qs}`);
  }

  async getCustomerDetail(customerId: string): Promise<AdminCustomerDetailResponseDto> {
    return this.request<AdminCustomerDetailResponseDto>(`/api/v1/admin/customers/${customerId}`);
  }

  async getDailySalesReport(
    params?: DailySalesReportQueryDto,
  ): Promise<DailySalesReportResponseDto> {
    const query = new URLSearchParams();
    if (params?.fromDate) query.set('fromDate', params.fromDate);
    if (params?.toDate) query.set('toDate', params.toDate);
    if (params?.limit) query.set('limit', params.limit.toString());
    const qs = query.toString() ? `?${query.toString()}` : '';
    return this.request<DailySalesReportResponseDto>(`/api/v1/admin/reports/daily${qs}`);
  }

  // T4.7 licence
  async getLicence(): Promise<LicenceInfo> {
    return this.request<LicenceInfo>('/api/v1/admin/licence');
  }

  // T2.8 Telegram
  async getTelegramStatus(): Promise<TelegramStatus> {
    return this.request<TelegramStatus>('/api/v1/admin/telegram/status');
  }

  async createTelegramLink(): Promise<TelegramLink> {
    return this.request<TelegramLink>('/api/v1/admin/telegram/link', { method: 'POST' });
  }

  async deleteTelegramLink(): Promise<void> {
    await this.request<unknown>('/api/v1/admin/telegram/link', { method: 'DELETE' });
  }

  // ---- V2 online shop (cabinet side) ----
  async getShop(): Promise<{ shop: AdminShopSettingsDto | null }> {
    return this.request('/api/v1/admin/shop');
  }

  async saveShop(body: SaveAdminShopRequestDto): Promise<{ shop: AdminShopSettingsDto | null }> {
    return this.request('/api/v1/admin/shop', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async getShopProducts(): Promise<{ items: AdminShopProductDto[] }> {
    return this.request('/api/v1/admin/shop/products');
  }

  async setShopProducts(
    productIds: readonly string[],
    isPublished: boolean,
  ): Promise<{ changed: number }> {
    return this.request('/api/v1/admin/shop/products', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productIds, isPublished }),
    });
  }

  /** Stage 5: every product's menu card (modifiers, served hours, preparation minutes). */
  // ---- stage 10: business type and modules ----
  async getBusinessTypes(): Promise<BusinessTypeListResponseDto> {
    return this.request('/api/v1/business/types');
  }

  async getBusinessProfile(): Promise<MerchantProfileResponseDto> {
    return this.request('/api/v1/business/profile');
  }

  async saveBusinessProfile(
    body: SaveMerchantProfileRequestDto,
  ): Promise<MerchantProfileResponseDto> {
    return this.request('/api/v1/business/profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // ---- stage 9: online B2B buyers ----
  async getB2bBuyers(): Promise<B2bBuyersResponseDto> {
    return this.request('/api/v1/admin/b2b/buyers');
  }

  async searchB2bCustomers(q: string): Promise<B2bCustomersResponseDto> {
    return this.request(`/api/v1/admin/b2b/customers?q=${encodeURIComponent(q)}`);
  }

  async saveB2bBuyer(body: SaveB2bBuyerRequestDto): Promise<SaveB2bBuyerResponseDto> {
    return this.request('/api/v1/admin/b2b/buyers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // ---- stage 8: trade permits ----
  async getPermits(): Promise<TradePermitsResponseDto> {
    return this.request('/api/v1/admin/permits');
  }

  async savePermit(body: SaveTradePermitRequestDto): Promise<unknown> {
    return this.request('/api/v1/admin/permits', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // ---- stage 7: services and booking ----
  async getBookingSetup(): Promise<BookingSetupResponseDto> {
    return this.request('/api/v1/admin/booking/setup');
  }

  async saveBookingResource(
    body: SaveBookingResourceRequestDto,
  ): Promise<{ resource: BookingResourceDto }> {
    return this.request('/api/v1/admin/booking/resources', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async saveBookingService(
    body: SaveBookingServiceRequestDto,
  ): Promise<{ service: BookingServiceDto }> {
    return this.request('/api/v1/admin/booking/services', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async getBookings(fromMs: number, toMs: number): Promise<{ bookings: BookingDto[] }> {
    return this.request(`/api/v1/admin/bookings?from=${String(fromMs)}&to=${String(toMs)}`);
  }

  async createBooking(body: CreateCabinetBookingRequestDto): Promise<{ booking: BookingDto }> {
    return this.request('/api/v1/admin/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async setBookingStatus(id: string, status: BookingStatusDto): Promise<{ booking: BookingDto }> {
    return this.request(`/api/v1/admin/bookings/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  }

  async getShopMenus(): Promise<{ menus: (ShopProductMenuDto & { productId: string })[] }> {
    return this.request('/api/v1/admin/shop/menus');
  }

  async saveShopMenu(productId: string, menu: ShopProductMenuDto): Promise<unknown> {
    return this.request(`/api/v1/admin/shop/products/${encodeURIComponent(productId)}/menu`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(menu),
    });
  }

  /** The kitchen's stop list: an option ran out, or is back. */
  async setMenuOptionAvailable(
    productId: string,
    optionId: string,
    available: boolean,
  ): Promise<unknown> {
    return this.request(
      `/api/v1/admin/shop/products/${encodeURIComponent(productId)}/menu/options/${encodeURIComponent(optionId)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ available }),
      },
    );
  }

  /** Stage 6: the weighed quantities of goods sold by measure (milli-units). */
  async weighShopOrder(
    id: string,
    lines: readonly { lineId: string; qty: string }[],
    allowOver = false,
  ): Promise<{ order: ShopOrderDto }> {
    return this.request(`/api/v1/admin/shop/orders/${encodeURIComponent(id)}/weights`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lines, ...(allowOver ? { allowOver: true } : {}) }),
    });
  }

  async getShopOrders(status: 'open' | 'all' = 'open'): Promise<{ orders: ShopOrderDto[] }> {
    return this.request(`/api/v1/admin/shop/orders?status=${status}`);
  }

  /** The merchant's own courier for an order (null clears it). */
  async setShopOrderCourier(
    id: string,
    courier: { name: string; phone: string | null } | null,
  ): Promise<{ order: ShopOrderDto; courierPath?: string | null }> {
    return this.request(`/api/v1/admin/shop/orders/${encodeURIComponent(id)}/courier`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ courier }),
    });
  }

  async setShopOrderStatus(
    id: string,
    status: ShopOrderStatusDto,
  ): Promise<{ order: ShopOrderDto }> {
    return this.request(`/api/v1/admin/shop/orders/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  }

  /** Staff enter an order taken by phone or at the counter. */
  async createShopOrder(body: {
    customerName: string;
    customerPhone: string;
    fulfilment: 'pickup' | 'delivery';
    address?: string;
    note?: string;
    lines: { productId: string; qty: string }[];
    deliveryZone?: string;
    paymentMethod?: 'cash' | 'card' | 'transfer';
  }): Promise<{ order: ShopOrderDto }> {
    return this.request('/api/v1/admin/shop/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** A branch's stock (kept in the cabinet when the branch has no kassa). */
  async getBranchStock(storeId: string): Promise<BranchStock> {
    return this.request(`/api/v1/admin/stock?storeId=${encodeURIComponent(storeId)}`);
  }

  async recordBranchStock(body: {
    storeId: string;
    kind: 'receive' | 'writeoff';
    reason: string;
    note: string | null;
    lines: { productId: string; variantId: string | null; qty: string; unitCost?: string }[];
  }): Promise<{ entryId: string; moves: number }> {
    return this.request('/api/v1/admin/stock/moves', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async getProducts(params?: {
    search?: string;
    cursor?: string;
    limit?: number;
  }): Promise<AdminProductsResponseDto> {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.cursor) query.set('cursor', params.cursor);
    if (params?.limit) query.set('limit', params.limit.toString());
    const qs = query.toString() ? `?${query.toString()}` : '';
    return this.request<AdminProductsResponseDto>(`/api/v1/admin/products${qs}`);
  }

  /** T2.7b: new sale price (tiyin) — reaches every kassa by sync. */
  async changeProductPrice(
    productId: string,
    body: { newPrice: string; reason?: string },
  ): Promise<{ changed: boolean; oldPrice: string | null; newPrice: string }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}/price`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async getCategories(): Promise<{ categories: CatalogCategory[] }> {
    return this.request('/api/v1/admin/categories');
  }

  /** Editable fields of these products (at most 40 ids). */
  async getProductDetails(ids: readonly string[]): Promise<{ items: ProductDetail[] }> {
    return this.request(
      `/api/v1/admin/products/details?ids=${ids.map(encodeURIComponent).join(',')}`,
    );
  }

  /** A new product made in the cabinet; reaches every kassa by sync. */
  async createProduct(body: ProductFormBody): Promise<{ productId: string }> {
    return this.request('/api/v1/admin/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async updateProduct(productId: string, body: ProductFormBody): Promise<{ changed: boolean }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async deleteProduct(productId: string): Promise<{ deleted: true }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}`, {
      method: 'DELETE',
    });
  }

  /** C29: live photos of these products (at most 40 ids). */
  async getProductImages(ids: readonly string[]): Promise<{ images: ProductPhoto[] }> {
    return this.request(
      `/api/v1/admin/products/images?ids=${ids.map(encodeURIComponent).join(',')}`,
    );
  }

  async setProductImage(
    productId: string,
    body: { mime: 'image/jpeg' | 'image/webp' | 'image/png'; dataBase64: string },
  ): Promise<{ saved: true }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async deleteProductImage(productId: string): Promise<{ deleted: true }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}/image`, {
      method: 'DELETE',
    });
  }

  async getDevices(): Promise<{ devices: CabinetDevice[] }> {
    return this.request('/api/v1/admin/devices');
  }

  /** Owner only (the server refuses a manager). */
  async revokeDevice(id: string): Promise<void> {
    await this.request(`/api/v1/admin/devices/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    });
  }

  /** A product's own price, its variants and every branch override. */
  async getBranchPrices(productId: string): Promise<BranchPrices> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}/branch-prices`);
  }

  async getSaleRules(productId: string): Promise<{ rules: SaleRules }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}/sale-rules`);
  }

  async setSaleRules(
    productId: string,
    rules: Omit<SaleRules, 'productId'>,
  ): Promise<{ rules: SaleRules }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}/sale-rules`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(rules),
    });
  }

  /** Sets (price null + on sale = clears) a branch's price and availability. */
  async setBranchPrice(
    productId: string,
    storeId: string,
    body: { variantId: string | null; salePrice: string | null; isAvailable: boolean },
  ): Promise<{ override: BranchOverride | null }> {
    return this.request(
      `/api/v1/admin/products/${encodeURIComponent(productId)}/branch-prices/${encodeURIComponent(storeId)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    );
  }

  /** The merchant's own settings; with a branch, the values in force there. */
  async getMerchantSettings(storeId?: string | null): Promise<{ settings: MerchantSetting[] }> {
    const q = storeId ? `?storeId=${encodeURIComponent(storeId)}` : '';
    return this.request(`/api/v1/admin/settings${q}`);
  }

  /** Sets (or with `null` clears) the organization's or a branch's own value. */
  async setMerchantSetting(
    key: string,
    value: unknown,
    storeId?: string | null,
  ): Promise<{ setting: MerchantSetting | null }> {
    return this.request(`/api/v1/admin/settings/${encodeURIComponent(key)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value, ...(storeId ? { storeId } : {}) }),
    });
  }

  async getStores(): Promise<{ stores: { id: string; name: string; isActive: boolean }[] }> {
    return this.request('/api/v1/stores');
  }

  /** One-time code a new kassa types to connect to the cloud (owner only, plan limits apply). */
  async createPairingCode(body: {
    storeId: string;
    name: string;
  }): Promise<{ code: string; expiresAtMs: number; storeName: string }> {
    return this.request('/api/v1/devices/pairing-codes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  /** C27: the organization's cloud kassa ("kompyutersiz kassa"), owner actions need the kassa PIN. */
  async getCloudKassa(): Promise<CloudKassaStatus> {
    return this.request('/api/v1/admin/cloud-kassa');
  }

  async setupCloudKassa(body: { fullName: string; pin: string }): Promise<CloudKassaPhoneCode> {
    return this.postJson('/api/v1/admin/cloud-kassa/setup', body);
  }

  async cloudKassaPhoneCode(pin: string): Promise<CloudKassaPhoneCode> {
    return this.postJson('/api/v1/admin/cloud-kassa/phone-code', { pin });
  }

  async linkCloudKassaCabinet(pin: string): Promise<{ cabinet: string }> {
    return this.postJson('/api/v1/admin/cloud-kassa/link-cabinet', { pin });
  }

  private postJson<T>(endpoint: string, body: unknown): Promise<T> {
    return this.request(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  async getStaff(): Promise<{ staff: CabinetStaff[] }> {
    return this.request('/api/v1/admin/staff');
  }

  async getPriceChanges(productId: string): Promise<{ changes: PriceChange[] }> {
    return this.request(`/api/v1/admin/products/${encodeURIComponent(productId)}/price-changes`);
  }

  async createCustomerTelegramLink(customerId: string): Promise<TelegramLink> {
    return this.request<TelegramLink>(
      `/api/v1/admin/customers/${encodeURIComponent(customerId)}/telegram-link`,
      { method: 'POST' },
    );
  }
}

export interface LicenceInfo {
  readonly state: 'trial' | 'active' | 'grace' | 'expired';
  readonly plan: 'start' | 'business' | 'pro' | null;
  readonly limits: { readonly maxStores: number | null; readonly maxDevices: number | null };
  readonly endsAtMs: string | null;
  readonly daysLeft: number | null;
  readonly invalidLicence: boolean;
  readonly usage: { readonly stores: number; readonly devices: number };
  readonly invoices: readonly {
    readonly period: string;
    readonly plan: string;
    readonly amountTiyin: string;
    readonly status: 'issued' | 'paid' | 'void';
  }[];
}

export type CloudKassaStatus =
  | { available: false }
  | { available: true; reachable: false }
  | {
      available: true;
      reachable: true;
      domain: string;
      needsSetup: boolean;
      cabinetLinked: boolean;
    };

export interface CloudKassaPhoneCode {
  code: string;
  expiresAtMs: number;
  domain: string;
  /** Only after setup: `linked`, `store_has_kassa` or another reason it was not linked. */
  cabinet?: string;
}

export interface CabinetDevice {
  readonly id: string;
  readonly name: string;
  readonly storeName: string | null;
  readonly platform: string;
  readonly appVersion: string;
  readonly status: string;
  readonly lastSeenAtMs: string;
}

export interface BranchOverride {
  readonly id: string;
  readonly storeId: string;
  readonly variantId: string | null;
  readonly salePrice: string | null;
  readonly isAvailable: boolean;
}

/** A product's sale rules (quantities in milli-units as strings, 1000 = 1 unit). */
export interface SaleRules {
  readonly productId: string;
  readonly minAge: number | null;
  readonly prescriptionRequired: boolean;
  readonly onlineSaleAllowed: boolean;
  readonly deliveryAllowed: boolean;
  readonly qtyStep: string | null;
  readonly minQty: string | null;
  readonly approxWeight: boolean;
  readonly markingRequired: boolean;
  readonly licenceKind: string | null;
}

export interface BranchStockItem {
  readonly productId: string;
  readonly variantId: string | null;
  readonly name: string;
  readonly variantName: string | null;
  readonly unit: string;
  readonly trackBatches: boolean;
  /** Milli-units. */
  readonly qty: string;
  /** Average cost of one unit, tiyin. */
  readonly avgCost: string | null;
}

export interface BranchStock {
  readonly storeId: string;
  readonly hasKassa: boolean;
  readonly items: readonly BranchStockItem[];
  readonly moves: readonly {
    readonly id: string;
    readonly name: string;
    readonly unit: string;
    readonly qty: string;
    readonly cost: string;
    readonly reason: string;
    readonly sourceType: string;
    readonly note: string | null;
    readonly createdAtMs: string;
  }[];
}

export interface BranchPrices {
  readonly productId: string;
  readonly salePrice: string;
  readonly variants: readonly { id: string; name: string; salePrice: string | null }[];
  readonly overrides: readonly BranchOverride[];
}

/** One merchant setting as the cabinet shows it (see the cloud's merchant settings routes). */
export interface MerchantSetting {
  readonly key: string;
  readonly group: string;
  readonly title: string;
  readonly hint: string | null;
  readonly options: Readonly<Record<string, string>> | null;
  readonly unit: 'money' | 'minutes' | 'meters' | 'percent' | 'count' | null;
  readonly scopes: readonly ('organization' | 'store')[];
  /** JSON Schema of the value. */
  readonly schema: JsonSchema | null;
  readonly defaultValue: unknown;
  readonly value: unknown;
  readonly source: 'platform' | 'region' | 'organization' | 'store' | 'default';
  readonly organizationValue: unknown;
  readonly storeValue: unknown;
}

export interface JsonSchema {
  readonly type?: string | readonly string[];
  readonly enum?: readonly unknown[];
  readonly items?: JsonSchema;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minItems?: number;
  readonly anyOf?: readonly JsonSchema[];
}

export interface CabinetStaff {
  readonly id: string;
  readonly username: string;
  readonly fullName: string;
  readonly role: string;
  readonly isActive: boolean;
}

export interface PriceChange {
  readonly id: string;
  readonly oldPrice: string | null;
  readonly newPrice: string;
  readonly changedByName: string | null;
  readonly reason: string | null;
  readonly createdAtMs: string;
}

export interface TelegramStatus {
  readonly enabled: boolean;
  readonly linked: boolean;
  readonly linkedAtMs: string | null;
}

export interface TelegramLink {
  readonly code: string;
  /** Null when the bot username is not configured. */
  readonly url: string | null;
  readonly expiresAtMs: string;
}

export const adminApi = new AdminApiClient();
