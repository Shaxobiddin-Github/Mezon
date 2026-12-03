import { create } from 'zustand';
import { type AdminUser, adminApi } from '../api-client.js';
import { type CabinetEnterPayload, decodeCabinetEnterHash } from '../platform/api.js';

/** True only for a token the platform issued for "enter the organization" (it carries `imp`). */
function hasImpersonationClaim(token: string): boolean {
  try {
    const part = token.split('.')[1] ?? '';
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
    return typeof (JSON.parse(json) as { imp?: unknown }).imp === 'string';
  } catch {
    return false;
  }
}

/**
 * Reads the hand-off a superadmin's "enter" click left in the URL fragment and removes it from the
 * address bar at once, so the token does not stay in the history or get copied with the link.
 */
function takeEnterPayload(): CabinetEnterPayload | null {
  const payload = decodeCabinetEnterHash(window.location.hash);
  if (!payload) return null;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  return hasImpersonationClaim(payload.token) ? payload : null;
}

interface AuthState {
  user: AdminUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** Set while a platform superadmin works inside this organization; the name of that organization. */
  impersonatedOrganization: string | null;
  login: (login: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  checkSession: () => Promise<void>;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  isAuthenticated: false,
  isLoading: true,
  impersonatedOrganization: null,

  login: async (login, password) => {
    const res = await adminApi.login({ login, password });
    set({
      user: res.user,
      isAuthenticated: true,
      isLoading: false,
    });
  },

  logout: async () => {
    await adminApi.logout();
    set({
      impersonatedOrganization: null,
      user: null,
      isAuthenticated: false,
      isLoading: false,
    });
  },

  checkSession: async () => {
    const entered = takeEnterPayload();
    if (entered) {
      adminApi.startImpersonation(entered.token);
      set({
        user: entered.user,
        isAuthenticated: true,
        isLoading: false,
        impersonatedOrganization: entered.organizationName,
      });
      return;
    }
    if (adminApi.isImpersonating()) return;
    try {
      const refreshed = await adminApi.refresh();
      adminApi.setAccessToken(refreshed.accessToken);
      // To get user info, we can make a lightweight dashboard query
      set({ isAuthenticated: true, isLoading: false });
    } catch {
      set({ user: null, isAuthenticated: false, isLoading: false });
    }
  },
}));

adminApi.setOnUnauthorized(() => {
  useAuthStore.setState({
    impersonatedOrganization: null,
    user: null,
    isAuthenticated: false,
    isLoading: false,
  });
});
