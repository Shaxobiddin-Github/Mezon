import type {
  AddressStore,
  CustomerAddressFields,
  CustomerAddressRow,
  LandmarkFields,
  LandmarkRow,
  LandmarkStatus,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import type { SettingDefinition } from '../settings/registry.js';
import type { SettingContext } from '../settings/settings-service.js';
import { ADDRESS_SETTINGS } from './address-settings.js';
import {
  type FetchLike,
  type GeoPoint,
  type GeocodedPlace,
  type Geocoder,
  type GeocoderProvider,
  createGeocoder,
} from './geocoder.js';
import {
  buildSearchText,
  foldForSearch,
  matchesAllTokens,
  rankBySearchText,
  searchTokens,
} from './search-fold.js';

export type AddressErrorCode =
  | 'ADDRESSES_DISABLED'
  | 'LANDMARKS_DISABLED'
  | 'ADDRESS_NOT_FOUND'
  | 'ADDRESS_LIMIT_REACHED'
  | 'REGION_NOT_FOUND'
  | 'LANDMARK_NOT_FOUND'
  | 'LANDMARK_FORBIDDEN'
  | 'LANDMARK_PROPOSAL_LIMIT';

export class AddressError extends Error {
  constructor(
    readonly code: AddressErrorCode,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'AddressError';
  }
}

export type LandmarkNames = Partial<Record<'uz-Latn' | 'uz-Cyrl' | 'ru', string>>;

export interface AddressInput {
  readonly label: string | null;
  readonly regionId: string | null;
  readonly addressText: string;
  readonly landmarkId: string | null;
  readonly landmarkText: string | null;
  readonly entrance: string | null;
  readonly floor: string | null;
  readonly apartment: string | null;
  readonly courierNote: string | null;
  readonly location: GeoPoint | null;
  readonly isDefault?: boolean | undefined;
}

export interface LandmarkInput {
  readonly regionId: string;
  readonly name: LandmarkNames;
  readonly aliases: readonly string[];
  readonly kind: string;
  readonly location: GeoPoint | null;
  readonly status?: LandmarkStatus | undefined;
}

export interface AddressDto {
  readonly id: string;
  readonly label: string | null;
  readonly regionId: string | null;
  readonly addressText: string;
  readonly landmarkId: string | null;
  readonly landmarkText: string | null;
  readonly entrance: string | null;
  readonly floor: string | null;
  readonly apartment: string | null;
  readonly courierNote: string | null;
  readonly location: GeoPoint | null;
  readonly isDefault: boolean;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface LandmarkDto {
  readonly id: string;
  readonly regionId: string;
  readonly name: LandmarkNames;
  readonly aliases: readonly string[];
  readonly kind: string;
  readonly location: GeoPoint | null;
  readonly status: LandmarkStatus;
}

export interface AddressSearchResult {
  readonly saved: readonly AddressDto[];
  readonly landmarks: readonly LandmarkDto[];
  readonly places: readonly GeocodedPlace[];
  readonly geocoder: GeocoderProvider;
  /** The outside provider did not answer; the rest of the result is still good. */
  readonly geocoderFailed: boolean;
}

/** Who is asking: the signed-in account and where it may manage landmarks. */
export interface AddressActor {
  readonly accountId: UuidV7;
  /** `null` = not platform staff. `'all'` = every region. Otherwise the listed regions. */
  readonly staffRegions: 'all' | readonly string[] | null;
}

export interface AddressSettingsReader {
  get<T>(definition: SettingDefinition<T>, context?: SettingContext): Promise<T>;
}

export interface AddressServiceDeps {
  readonly store: AddressStore;
  readonly settings: AddressSettingsReader;
  readonly clock: { nowMs(): UnixMs };
  /** Tests put a fake provider here; otherwise the provider named by the setting is built. */
  readonly geocoder?: (provider: GeocoderProvider) => Geocoder;
  readonly fetchFn?: FetchLike;
  readonly onGeocoderError?: (err: unknown, provider: GeocoderProvider) => void;
}

const DAY_MS = 86_400_000n;

function parseNames(raw: string): LandmarkNames {
  try {
    const value = JSON.parse(raw) as unknown;
    if (value === null || typeof value !== 'object') return {};
    const out: LandmarkNames = {};
    for (const key of ['uz-Latn', 'uz-Cyrl', 'ru'] as const) {
      const name = (value as Record<string, unknown>)[key];
      if (typeof name === 'string' && name !== '') out[key] = name;
    }
    return out;
  } catch {
    return {};
  }
}

function parseAliases(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function point(lat: number | null, lon: number | null): GeoPoint | null {
  return lat === null || lon === null ? null : { lat, lon };
}

export function toAddressDto(row: CustomerAddressRow): AddressDto {
  return {
    id: row.id,
    label: row.label,
    regionId: row.regionId,
    addressText: row.addressText,
    landmarkId: row.landmarkId,
    landmarkText: row.landmarkText,
    entrance: row.entrance,
    floor: row.floor,
    apartment: row.apartment,
    courierNote: row.courierNote,
    location: point(row.lat, row.lon),
    isDefault: row.isDefault,
    createdAtMs: Number(row.createdAtMs),
    updatedAtMs: Number(row.updatedAtMs),
  };
}

export function toLandmarkDto(row: LandmarkRow): LandmarkDto {
  return {
    id: row.id,
    regionId: row.regionId,
    name: parseNames(row.nameJson),
    aliases: parseAliases(row.aliasesJson),
    kind: row.kind,
    location: point(row.lat, row.lon),
    status: row.status,
  };
}

/**
 * Rules of addresses and landmarks: what is switched on, how many addresses a customer may
 * keep, who may edit the shared landmark list, and how a search is put together from saved
 * addresses, landmarks and (when a provider is chosen) a geocoder.
 */
export class AddressService {
  constructor(private readonly deps: AddressServiceDeps) {}

  // ---- saved addresses -------------------------------------------------------------------

  async listAddresses(actor: AddressActor): Promise<AddressDto[]> {
    await this.requireSaved();
    return (await this.deps.store.listAddresses(actor.accountId)).map(toAddressDto);
  }

  async createAddress(actor: AddressActor, input: AddressInput): Promise<AddressDto> {
    await this.requireSaved();
    const { store, settings, clock } = this.deps;
    const [existing, max] = await Promise.all([
      store.listAddresses(actor.accountId),
      settings.get(ADDRESS_SETTINGS.savedMaxPerAccount),
    ]);
    if (existing.length >= max) {
      throw new AddressError(
        'ADDRESS_LIMIT_REACHED',
        409,
        `No more than ${String(max)} saved addresses`,
      );
    }
    const fields = await this.addressFields(input);
    const row = await store.createAddress({
      accountId: actor.accountId,
      fields,
      makeDefault: input.isDefault === true,
      nowMs: clock.nowMs(),
    });
    return toAddressDto(row);
  }

  async updateAddress(
    actor: AddressActor,
    addressId: string,
    input: AddressInput,
  ): Promise<AddressDto> {
    await this.requireSaved();
    const { store, clock } = this.deps;
    const fields = await this.addressFields(input);
    const nowMs = clock.nowMs();
    let row = await store.updateAddress({ accountId: actor.accountId, addressId, fields, nowMs });
    if (row && input.isDefault === true && !row.isDefault) {
      row = await store.setDefaultAddress(actor.accountId, addressId, nowMs);
    }
    if (!row) throw new AddressError('ADDRESS_NOT_FOUND', 404, 'Address not found');
    return toAddressDto(row);
  }

  async setDefaultAddress(actor: AddressActor, addressId: string): Promise<AddressDto> {
    await this.requireSaved();
    const row = await this.deps.store.setDefaultAddress(
      actor.accountId,
      addressId,
      this.deps.clock.nowMs(),
    );
    if (!row) throw new AddressError('ADDRESS_NOT_FOUND', 404, 'Address not found');
    return toAddressDto(row);
  }

  async deleteAddress(actor: AddressActor, addressId: string): Promise<void> {
    await this.requireSaved();
    const done = await this.deps.store.archiveAddress(
      actor.accountId,
      addressId,
      this.deps.clock.nowMs(),
    );
    if (!done) throw new AddressError('ADDRESS_NOT_FOUND', 404, 'Address not found');
  }

  // ---- search ----------------------------------------------------------------------------

  async search(
    actor: AddressActor,
    input: { readonly query: string; readonly regionId: string; readonly locale: string },
  ): Promise<AddressSearchResult> {
    const { store, settings } = this.deps;
    const context = { regionId: input.regionId };
    await this.requireLandmarks(input.regionId);
    const [minLength, maxResults, savedEnabled, provider] = await Promise.all([
      settings.get(ADDRESS_SETTINGS.searchMinQueryLength),
      settings.get(ADDRESS_SETTINGS.searchMaxResults),
      settings.get(ADDRESS_SETTINGS.savedEnabled),
      settings.get(ADDRESS_SETTINGS.geocoderProvider, context),
    ]);
    const query = input.query.trim();
    const tokens = searchTokens(query);
    const empty: AddressSearchResult = {
      saved: [],
      landmarks: [],
      places: [],
      geocoder: provider,
      geocoderFailed: false,
    };
    if (tokens.length === 0 || foldForSearch(query).length < minLength) return empty;

    const [candidates, savedRows, geocoded] = await Promise.all([
      // More candidates than results: the best match is chosen here, not by the database.
      store.findLandmarkCandidates({
        regionId: input.regionId,
        tokens,
        limit: Math.min(200, maxResults * 5),
      }),
      savedEnabled ? store.listAddresses(actor.accountId) : Promise.resolve([]),
      this.geocode(provider, query, input.locale, maxResults),
    ]);
    const saved = savedRows.filter((a) =>
      matchesAllTokens(
        foldForSearch([a.label, a.addressText, a.landmarkText].filter(Boolean).join(' ')),
        tokens,
      ),
    );
    return {
      saved: saved.slice(0, maxResults).map(toAddressDto),
      landmarks: rankBySearchText(candidates, query).slice(0, maxResults).map(toLandmarkDto),
      places: geocoded.places,
      geocoder: provider,
      geocoderFailed: geocoded.failed,
    };
  }

  /** The address of a point on the map, when a geocoder is chosen; otherwise null. */
  async reverse(input: {
    readonly location: GeoPoint;
    readonly regionId: string;
    readonly locale: string;
  }): Promise<{ place: GeocodedPlace | null; geocoder: GeocoderProvider }> {
    await this.requireLandmarks(input.regionId);
    const provider = await this.deps.settings.get(ADDRESS_SETTINGS.geocoderProvider, {
      regionId: input.regionId,
    });
    if (provider === 'none') return { place: null, geocoder: provider };
    try {
      const geocoder = await this.geocoderFor(provider);
      return { place: await geocoder.reverse(input.location, input.locale), geocoder: provider };
    } catch (err) {
      this.deps.onGeocoderError?.(err, provider);
      return { place: null, geocoder: provider };
    }
  }

  // ---- landmarks -------------------------------------------------------------------------

  async listLandmarks(
    actor: AddressActor,
    input: {
      readonly regionId: string;
      readonly status: LandmarkStatus | null;
      readonly limit: number;
      readonly offset: number;
    },
  ): Promise<LandmarkDto[]> {
    this.requireStaff(actor, input.regionId);
    return (await this.deps.store.listLandmarks(input)).map(toLandmarkDto);
  }

  /**
   * Staff add a landmark straight away. A customer may only propose one, and only where
   * proposals are switched on; it stays invisible until a staff member accepts it.
   */
  async createLandmark(actor: AddressActor, input: LandmarkInput): Promise<LandmarkDto> {
    const { store, settings, clock } = this.deps;
    const nowMs = clock.nowMs();
    if (!(await store.regionExists(input.regionId))) {
      throw new AddressError('REGION_NOT_FOUND', 400, 'Region not found');
    }
    let status: LandmarkStatus;
    if (isStaffOf(actor, input.regionId)) {
      status = input.status ?? 'active';
    } else {
      await this.requireLandmarks(input.regionId);
      const context = { regionId: input.regionId };
      if (!(await settings.get(ADDRESS_SETTINGS.proposalsEnabled, context))) {
        throw new AddressError('LANDMARK_FORBIDDEN', 403, 'Only staff may add landmarks');
      }
      const [perDay, sent] = await Promise.all([
        settings.get(ADDRESS_SETTINGS.proposalsPerDay),
        store.countProposedBy(actor.accountId, unixMsFromBigInt(BigInt(nowMs) - DAY_MS)),
      ]);
      if (sent >= perDay) {
        throw new AddressError('LANDMARK_PROPOSAL_LIMIT', 429, 'Too many proposals today');
      }
      status = 'proposed';
    }
    const row = await store.createLandmark({
      fields: landmarkFields(input),
      status,
      createdByAccountId: actor.accountId,
      nowMs,
    });
    return toLandmarkDto(row);
  }

  /** Edit, accept a proposal (`status: 'active'`) or hide a landmark. Staff only. */
  async updateLandmark(
    actor: AddressActor,
    landmarkId: string,
    input: LandmarkInput,
  ): Promise<LandmarkDto> {
    const { store, clock } = this.deps;
    const current = await store.getLandmark(landmarkId);
    if (!current) throw new AddressError('LANDMARK_NOT_FOUND', 404, 'Landmark not found');
    this.requireStaff(actor, current.regionId);
    if (input.regionId !== current.regionId) {
      this.requireStaff(actor, input.regionId);
      if (!(await store.regionExists(input.regionId))) {
        throw new AddressError('REGION_NOT_FOUND', 400, 'Region not found');
      }
    }
    const row = await store.updateLandmark({
      landmarkId,
      fields: landmarkFields(input),
      status: input.status ?? current.status,
      reviewedByAccountId: actor.accountId,
      nowMs: clock.nowMs(),
    });
    if (!row) throw new AddressError('LANDMARK_NOT_FOUND', 404, 'Landmark not found');
    return toLandmarkDto(row);
  }

  // ---- helpers ---------------------------------------------------------------------------

  private async requireSaved(): Promise<void> {
    if (!(await this.deps.settings.get(ADDRESS_SETTINGS.savedEnabled))) {
      throw new AddressError('ADDRESSES_DISABLED', 404, 'Saved addresses are switched off');
    }
  }

  private async requireLandmarks(regionId: string): Promise<void> {
    if (!(await this.deps.settings.get(ADDRESS_SETTINGS.landmarksEnabled, { regionId }))) {
      throw new AddressError('LANDMARKS_DISABLED', 404, 'Landmarks are switched off here');
    }
  }

  private requireStaff(actor: AddressActor, regionId: string): void {
    if (!isStaffOf(actor, regionId)) {
      throw new AddressError('LANDMARK_FORBIDDEN', 403, 'Only staff may manage landmarks');
    }
  }

  private async addressFields(input: AddressInput): Promise<CustomerAddressFields> {
    const { store } = this.deps;
    if (input.regionId !== null && !(await store.regionExists(input.regionId))) {
      throw new AddressError('REGION_NOT_FOUND', 400, 'Region not found');
    }
    if (input.landmarkId !== null) {
      const landmark = await store.getLandmark(input.landmarkId);
      if (!landmark || landmark.status === 'hidden') {
        throw new AddressError('LANDMARK_NOT_FOUND', 400, 'Landmark not found');
      }
    }
    return {
      label: input.label,
      regionId: input.regionId,
      addressText: input.addressText,
      landmarkId: input.landmarkId,
      landmarkText: input.landmarkText,
      entrance: input.entrance,
      floor: input.floor,
      apartment: input.apartment,
      courierNote: input.courierNote,
      lat: input.location?.lat ?? null,
      lon: input.location?.lon ?? null,
    };
  }

  private async geocoderFor(provider: GeocoderProvider): Promise<Geocoder> {
    if (this.deps.geocoder) return this.deps.geocoder(provider);
    const { settings } = this.deps;
    const [baseUrl, userAgent, timeoutMs] = await Promise.all([
      settings.get(ADDRESS_SETTINGS.geocoderNominatimBaseUrl),
      settings.get(ADDRESS_SETTINGS.geocoderUserAgent),
      settings.get(ADDRESS_SETTINGS.geocoderTimeoutMs),
    ]);
    return createGeocoder(provider, {
      baseUrl,
      userAgent,
      timeoutMs,
      ...(this.deps.fetchFn ? { fetchFn: this.deps.fetchFn } : {}),
    });
  }

  /** A provider that is down or slow must not break the search of our own landmarks. */
  private async geocode(
    provider: GeocoderProvider,
    text: string,
    locale: string,
    limit: number,
  ): Promise<{ places: GeocodedPlace[]; failed: boolean }> {
    if (provider === 'none') return { places: [], failed: false };
    try {
      const geocoder = await this.geocoderFor(provider);
      const countryCodes = await this.deps.settings.get(ADDRESS_SETTINGS.geocoderCountryCodes);
      return {
        places: await geocoder.search({ text, locale, limit, countryCodes }),
        failed: false,
      };
    } catch (err) {
      this.deps.onGeocoderError?.(err, provider);
      return { places: [], failed: true };
    }
  }
}

function isStaffOf(actor: AddressActor, regionId: string): boolean {
  if (actor.staffRegions === null) return false;
  return actor.staffRegions === 'all' || actor.staffRegions.includes(regionId);
}

function landmarkFields(input: LandmarkInput): LandmarkFields {
  const names = Object.values(input.name).filter((n): n is string => typeof n === 'string');
  return {
    regionId: input.regionId,
    nameJson: JSON.stringify(input.name),
    aliasesJson: JSON.stringify(input.aliases),
    searchText: buildSearchText([...names, ...input.aliases]),
    kind: input.kind,
    lat: input.location?.lat ?? null,
    lon: input.location?.lon ?? null,
  };
}
