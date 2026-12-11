import type { BusinessModuleInfoDto, BusinessTypeDto, MerchantProfileDto } from '@mezon/contracts';
import { create } from 'zustand';
import { adminApi } from '../api-client.js';

/**
 * Stage 10: the organization's business type and modules, and the server's module catalog
 * (which cabinet sections each module opens). Loaded once after sign-in; the menu reads it.
 */
interface BusinessState {
  readonly loaded: boolean;
  readonly types: readonly BusinessTypeDto[];
  readonly catalog: readonly BusinessModuleInfoDto[];
  readonly profile: MerchantProfileDto | null;
  readonly load: () => Promise<void>;
  readonly setProfile: (profile: MerchantProfileDto | null) => void;
}

export const useBusinessStore = create<BusinessState>((set) => ({
  loaded: false,
  types: [],
  catalog: [],
  profile: null,
  load: async () => {
    try {
      const [types, profile] = await Promise.all([
        adminApi.getBusinessTypes(),
        adminApi.getBusinessProfile(),
      ]);
      set({
        loaded: true,
        types: types.businessTypes,
        catalog: types.moduleCatalog ?? [],
        profile: profile.profile,
      });
    } catch {
      // Without the answer the cabinet shows every section, as before stage 10.
      set({ loaded: true });
    }
  },
  setProfile: (profile) => {
    set({ profile });
  },
}));

/**
 * Sections to hide: those some module opens but none of the organization's modules does.
 * Without a chosen business type nothing is hidden.
 */
export function hiddenTabs(
  profile: Pick<MerchantProfileDto, 'modules'> | null,
  catalog: readonly { readonly key: string; readonly cabinetTabs: readonly string[] }[],
): ReadonlySet<string> {
  if (profile === null || catalog.length === 0) return new Set();
  const optional = new Set(catalog.flatMap((m) => m.cabinetTabs));
  const on = new Set(profile.modules as readonly string[]);
  const shown = new Set(catalog.filter((m) => on.has(m.key)).flatMap((m) => m.cabinetTabs));
  return new Set([...optional].filter((tab) => !shown.has(tab)));
}
