import type {
  AddressStore,
  CustomerAddressRow,
  LandmarkRow,
  LandmarkStatus,
} from '@mezon/db-cloud';
import { type UnixMs, type UuidV7, unixMsFromBigInt } from '@mezon/domain';
import { DeterministicUuidV7Generator } from '@mezon/test-utils';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { AuthenticatedAccount } from '../identity/identity-service.js';
import { createSettingsRegistry } from '../settings/definitions.js';
import type { SettingDefinition } from '../settings/registry.js';
import { registerAddressRoutes } from './address-routes.js';
import { type AddressActor, AddressError, AddressService } from './address-service.js';
import { ADDRESS_SETTINGS } from './address-settings.js';
import { type FetchLike, type Geocoder, NoGeocoder, NominatimGeocoder } from './geocoder.js';
import { buildSearchText, foldForSearch, matchRank, searchTokens } from './search-fold.js';

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment */

const idGen = new DeterministicUuidV7Generator();
const REGION = idGen.nextId();
const OTHER_REGION = idGen.nextId();

/** The storage contract kept in memory: the service rules are tested without PostgreSQL. */
class MemoryAddressStore implements AddressStore {
  readonly addresses: (CustomerAddressRow & { archived: boolean })[] = [];
  readonly landmarks: LandmarkRow[] = [];
  readonly regions = new Set<string>([REGION, OTHER_REGION]);

  regionExists(regionId: string) {
    return Promise.resolve(this.regions.has(regionId));
  }
  private live(accountId: string) {
    return this.addresses.filter((a) => a.accountId === accountId && !a.archived);
  }
  listAddresses(accountId: UuidV7) {
    return Promise.resolve(
      [...this.live(accountId)].sort((a, b) => Number(b.isDefault) - Number(a.isDefault)),
    );
  }
  getAddress(accountId: UuidV7, addressId: string) {
    return Promise.resolve(this.live(accountId).find((a) => a.id === addressId) ?? null);
  }
  createAddress(p: Parameters<AddressStore['createAddress']>[0]) {
    const makeDefault = p.makeDefault || this.live(p.accountId).length === 0;
    if (makeDefault) this.clearDefault(p.accountId);
    const row = {
      id: idGen.nextId() as string,
      accountId: p.accountId as string,
      ...p.fields,
      isDefault: makeDefault,
      lastUsedAtMs: null,
      createdAtMs: BigInt(p.nowMs),
      updatedAtMs: BigInt(p.nowMs),
      archived: false,
    };
    this.addresses.push(row);
    return Promise.resolve(row);
  }
  updateAddress(p: Parameters<AddressStore['updateAddress']>[0]) {
    const i = this.addresses.findIndex(
      (a) => a.accountId === p.accountId && a.id === p.addressId && !a.archived,
    );
    const old = this.addresses[i];
    if (!old) return Promise.resolve(null);
    const next = { ...old, ...p.fields, updatedAtMs: BigInt(p.nowMs) };
    this.addresses[i] = next;
    return Promise.resolve(next);
  }
  setDefaultAddress(accountId: UuidV7, addressId: string) {
    const target = this.live(accountId).find((a) => a.id === addressId);
    if (!target) return Promise.resolve(null);
    this.clearDefault(accountId);
    const i = this.addresses.findIndex((a) => a.id === addressId);
    const next = { ...target, isDefault: true };
    this.addresses[i] = next;
    return Promise.resolve(next);
  }
  archiveAddress(accountId: UuidV7, addressId: string) {
    const i = this.addresses.findIndex(
      (a) => a.accountId === accountId && a.id === addressId && !a.archived,
    );
    const old = this.addresses[i];
    if (!old) return Promise.resolve(false);
    this.addresses[i] = { ...old, archived: true, isDefault: false };
    const heir = this.live(accountId)[0];
    if (old.isDefault && heir) {
      this.addresses[this.addresses.findIndex((a) => a.id === heir.id)] = {
        ...heir,
        isDefault: true,
      };
    }
    return Promise.resolve(true);
  }
  private clearDefault(accountId: string) {
    this.addresses.forEach((a, i) => {
      if (a.accountId === accountId) this.addresses[i] = { ...a, isDefault: false };
    });
  }
  findLandmarkCandidates(p: Parameters<AddressStore['findLandmarkCandidates']>[0]) {
    return Promise.resolve(
      this.landmarks
        .filter(
          (l) =>
            l.status === 'active' &&
            l.regionId === p.regionId &&
            p.tokens.every((t) => l.searchText.includes(t)),
        )
        .slice(0, p.limit),
    );
  }
  getLandmark(landmarkId: string) {
    return Promise.resolve(this.landmarks.find((l) => l.id === landmarkId) ?? null);
  }
  listLandmarks(p: Parameters<AddressStore['listLandmarks']>[0]) {
    return Promise.resolve(
      this.landmarks.filter(
        (l) => l.regionId === p.regionId && (p.status === null || l.status === p.status),
      ),
    );
  }
  createLandmark(p: Parameters<AddressStore['createLandmark']>[0]) {
    const row: LandmarkRow = {
      id: idGen.nextId(),
      ...p.fields,
      status: p.status,
      createdByAccountId: p.createdByAccountId,
      createdAtMs: BigInt(p.nowMs),
      updatedAtMs: BigInt(p.nowMs),
    };
    this.landmarks.push(row);
    return Promise.resolve(row);
  }
  updateLandmark(p: Parameters<AddressStore['updateLandmark']>[0]) {
    const i = this.landmarks.findIndex((l) => l.id === p.landmarkId);
    const old = this.landmarks[i];
    if (!old) return Promise.resolve(null);
    const next: LandmarkRow = { ...old, ...p.fields, status: p.status };
    this.landmarks[i] = next;
    return Promise.resolve(next);
  }
  countProposedBy(accountId: string, sinceMs: UnixMs) {
    return Promise.resolve(
      this.landmarks.filter(
        (l) => l.createdByAccountId === accountId && l.createdAtMs >= BigInt(sinceMs),
      ).length,
    );
  }
}

/** Settings with overrides; a region override applies to that region only. */
class FakeSettings {
  private readonly values = new Map<string, unknown>();
  set<T>(definition: SettingDefinition<T>, value: T, regionId?: string): this {
    this.values.set(regionId ? `${definition.key}@${regionId}` : definition.key, value);
    return this;
  }
  get<T>(definition: SettingDefinition<T>, context?: { regionId?: string | null }): Promise<T> {
    const scoped = context?.regionId ? `${definition.key}@${context.regionId}` : null;
    if (scoped !== null && this.values.has(scoped)) {
      return Promise.resolve(this.values.get(scoped) as T);
    }
    return Promise.resolve(
      this.values.has(definition.key)
        ? (this.values.get(definition.key) as T)
        : definition.defaultValue,
    );
  }
}

const clock = { nowMs: (): UnixMs => unixMsFromBigInt(1_796_400_000_000n) };

function setup(geocoder?: Geocoder) {
  const store = new MemoryAddressStore();
  const settings = new FakeSettings();
  const failures: unknown[] = [];
  const service = new AddressService({
    store,
    settings,
    clock,
    ...(geocoder ? { geocoder: () => geocoder } : {}),
    onGeocoderError: (err) => failures.push(err),
  });
  return { store, settings, service, failures };
}

const customer = (): AddressActor => ({ accountId: idGen.nextId(), staffRegions: null });
const staff = (regions: 'all' | string[] = 'all'): AddressActor => ({
  accountId: idGen.nextId(),
  staffRegions: regions,
});

const address = (over: Record<string, unknown> = {}) => ({
  label: 'Uy',
  regionId: REGION,
  addressText: "Mustaqillik ko'chasi 12",
  landmarkId: null,
  landmarkText: "Eski bozor ro'parasi",
  entrance: null,
  floor: null,
  apartment: null,
  courierNote: null,
  location: null,
  ...over,
});

const landmark = (over: Record<string, unknown> = {}) => ({
  regionId: REGION,
  name: { 'uz-Latn': 'Eski bozor' },
  aliases: [] as string[],
  kind: 'bazaar',
  location: { lat: 39.9, lon: 66.26 },
  ...over,
});

describe('address search folding: Latin, Cyrillic and Russian give one spelling', () => {
  it.each([
    ["Kattaqo'rg'on", 'Каттақўрғон', 'Каттакурган'],
    ['Toshkent', 'Тошкент', 'Ташкент'],
    ['Eski bozor', 'Эски бозор', 'Эски базар'],
    ['Buxoro', 'Бухоро', 'Бухара'],
    ['Mustaqillik', 'Мустақиллик', 'Мустакиллик'],
    ['Shifoxona', 'Шифохона', 'Шифохона'],
    ['Yunusobod', 'Юнусобод', 'Юнусабад'],
    ['Registon', 'Регистон', 'Регистан'],
  ])('%s = %s = %s', (latin, cyrillic, russian) => {
    expect(foldForSearch(cyrillic)).toBe(foldForSearch(latin));
    expect(foldForSearch(russian)).toBe(foldForSearch(latin));
  });

  it('treats every apostrophe the same and ignores case and punctuation', () => {
    const forms = ["Qo'qon", 'Qoʻqon', 'Qo‘qon', 'Qo`qon', "QO'QON", " qo'qon, "];
    expect(new Set(forms.map(foldForSearch)).size).toBe(1);
  });

  it('keeps different names different', () => {
    expect(foldForSearch('Samarqand')).not.toBe(foldForSearch('Namangan'));
    expect(foldForSearch('5-maktab')).toBe('5 maktab');
  });

  it('splits a query into unique folded words and limits their number', () => {
    expect(searchTokens('  Эски   bozor эски ')).toEqual(['eski', 'bazar']);
    expect(searchTokens('a b c d e f g h')).toHaveLength(6);
    expect(searchTokens(" ' , ")).toEqual([]);
  });

  it('builds the stored search text from every name and ranks the closest match first', () => {
    const text = buildSearchText(['Eski bozor', 'Эски бозор', 'Старый базар']);
    expect(text.split('\n')).toEqual(['eski bazar', 'stari bazar']);
    expect(matchRank(text, 'эски базар')).toBe(0);
    expect(matchRank(text, 'стар')).toBe(1);
    expect(matchRank(text, 'bozor')).toBe(2);
    expect(matchRank(text, 'zar')).toBe(3);
  });
});

describe('geocoder adapter', () => {
  it('sends nothing anywhere when no provider is chosen', async () => {
    const none = new NoGeocoder();
    expect(await none.search()).toEqual([]);
    expect(await none.reverse()).toBeNull();
  });

  it('asks Nominatim and keeps only usable answers', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn: FetchLike = (url, init) => {
      calls.push({ url, headers: init.headers });
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            {
              lat: '39.9',
              lon: '66.26',
              name: 'Eski bozor',
              display_name: 'Eski bozor, Kattaqo‘rg‘on',
            },
            { lat: 'x', lon: '66', name: 'Broken' },
            { lat: '39.8', lon: '66.2', display_name: 'Registon, Samarqand' },
          ]),
      });
    };
    const geocoder = new NominatimGeocoder({
      baseUrl: 'https://geo.example.test/',
      userAgent: 'address-search/1.0',
      timeoutMs: 1000,
      fetchFn,
    });
    const places = await geocoder.search({
      text: 'eski bozor',
      locale: 'ru',
      limit: 5,
      countryCodes: ['uz'],
    });
    expect(places).toEqual([
      {
        title: 'Eski bozor',
        subtitle: 'Eski bozor, Kattaqo‘rg‘on',
        location: { lat: 39.9, lon: 66.26 },
        provider: 'nominatim',
      },
      {
        title: 'Registon',
        subtitle: 'Registon, Samarqand',
        location: { lat: 39.8, lon: 66.2 },
        provider: 'nominatim',
      },
    ]);
    const url = new URL(calls[0]?.url ?? '');
    expect(url.origin + url.pathname).toBe('https://geo.example.test/search');
    expect(url.searchParams.get('q')).toBe('eski bozor');
    expect(url.searchParams.get('countrycodes')).toBe('uz');
    expect(calls[0]?.headers['user-agent']).toBe('address-search/1.0');
    expect(calls[0]?.headers['accept-language']).toMatch(/^ru/);
  });

  it('fails loudly on a bad answer, so the caller can fall back', async () => {
    const geocoder = new NominatimGeocoder({
      baseUrl: 'https://geo.example.test',
      userAgent: 'address-search/1.0',
      timeoutMs: 1000,
      fetchFn: () => Promise.resolve({ ok: false, status: 503, json: () => Promise.resolve({}) }),
    });
    await expect(
      geocoder.search({ text: 'x', locale: 'uz-Latn', limit: 1, countryCodes: [] }),
    ).rejects.toThrow('503');
  });
});

describe('address settings', () => {
  it('registers with everything switched off and no outside provider', () => {
    const registry = createSettingsRegistry();
    for (const definition of Object.values(ADDRESS_SETTINGS)) {
      expect(registry.setting(definition.key)).toBeDefined();
    }
    expect(ADDRESS_SETTINGS.savedEnabled.defaultValue).toBe(false);
    expect(ADDRESS_SETTINGS.landmarksEnabled.defaultValue).toBe(false);
    expect(ADDRESS_SETTINGS.proposalsEnabled.defaultValue).toBe(false);
    expect(ADDRESS_SETTINGS.geocoderProvider.defaultValue).toBe('none');
    expect(registry.secret('addresses.geocoder.api_key')).toBeDefined();
  });
});

describe('saved addresses', () => {
  it('are refused until the setting is switched on', async () => {
    const { service } = setup();
    await expect(service.listAddresses(customer())).rejects.toMatchObject({
      code: 'ADDRESSES_DISABLED',
      statusCode: 404,
    });
  });

  it('keep exactly one default, and hand it over when the default is deleted', async () => {
    const { service, settings } = setup();
    settings.set(ADDRESS_SETTINGS.savedEnabled, true);
    const me = customer();
    const home = await service.createAddress(me, address());
    const work = await service.createAddress(me, address({ label: 'Ish' }));
    expect(home.isDefault).toBe(true);
    expect(work.isDefault).toBe(false);

    const third = await service.createAddress(me, address({ label: 'Ona uyi', isDefault: true }));
    let list = await service.listAddresses(me);
    expect(list.filter((a) => a.isDefault).map((a) => a.id)).toEqual([third.id]);

    await service.setDefaultAddress(me, work.id);
    await service.deleteAddress(me, work.id);
    list = await service.listAddresses(me);
    expect(list).toHaveLength(2);
    expect(list.filter((a) => a.isDefault)).toHaveLength(1);
  });

  it("never show or change another customer's address", async () => {
    const { service, settings } = setup();
    settings.set(ADDRESS_SETTINGS.savedEnabled, true);
    const owner = customer();
    const stranger = customer();
    const mine = await service.createAddress(owner, address());
    expect(await service.listAddresses(stranger)).toEqual([]);
    for (const attempt of [
      service.updateAddress(stranger, mine.id, address({ addressText: 'Boshqa' })),
      service.setDefaultAddress(stranger, mine.id),
      service.deleteAddress(stranger, mine.id),
    ]) {
      await expect(attempt).rejects.toMatchObject({ code: 'ADDRESS_NOT_FOUND' });
    }
    expect((await service.listAddresses(owner))[0]?.addressText).toBe(mine.addressText);
  });

  it('stop at the configured number and refuse an unknown region or landmark', async () => {
    const { service, settings } = setup();
    settings.set(ADDRESS_SETTINGS.savedEnabled, true).set(ADDRESS_SETTINGS.savedMaxPerAccount, 2);
    const me = customer();
    await service.createAddress(me, address());
    await expect(
      service.createAddress(me, address({ regionId: idGen.nextId() })),
    ).rejects.toMatchObject({ code: 'REGION_NOT_FOUND' });
    await expect(
      service.createAddress(me, address({ landmarkId: idGen.nextId() })),
    ).rejects.toMatchObject({ code: 'LANDMARK_NOT_FOUND' });
    await service.createAddress(me, address());
    await expect(service.createAddress(me, address())).rejects.toMatchObject({
      code: 'ADDRESS_LIMIT_REACHED',
      statusCode: 409,
    });
  });
});

describe('landmarks and address search', () => {
  const open = () => {
    const ctx = setup();
    ctx.settings.set(ADDRESS_SETTINGS.landmarksEnabled, true, REGION);
    return ctx;
  };

  it('is switched on region by region', async () => {
    const { service } = open();
    const me = customer();
    const found = await service.search(me, { query: 'bozor', regionId: REGION, locale: 'ru' });
    expect(found.landmarks).toEqual([]);
    await expect(
      service.search(me, { query: 'bozor', regionId: OTHER_REGION, locale: 'ru' }),
    ).rejects.toMatchObject({ code: 'LANDMARKS_DISABLED' });
  });

  it('finds a landmark typed in Latin, Cyrillic or Russian, best match first', async () => {
    const { service } = open();
    const admin = staff();
    await service.createLandmark(
      admin,
      landmark({ name: { 'uz-Latn': 'Eski bozor' }, aliases: ['Старый рынок'] }),
    );
    await service.createLandmark(
      admin,
      landmark({ name: { 'uz-Latn': 'Bozor yonidagi dorixona' }, kind: 'pharmacy' }),
    );
    await service.createLandmark(admin, landmark({ name: { ru: 'Школа №5' }, kind: 'school' }));
    const me = customer();
    const names = async (query: string) =>
      (await service.search(me, { query, regionId: REGION, locale: 'uz-Latn' })).landmarks.map(
        (l) => Object.values(l.name)[0],
      );

    expect(await names('eski bozor')).toEqual(['Eski bozor']);
    expect(await names('Эски бозор')).toEqual(['Eski bozor']);
    expect(await names('эски базар')).toEqual(['Eski bozor']);
    expect(await names('старый')).toEqual(['Eski bozor']);
    expect(await names('bozor')).toEqual(['Bozor yonidagi dorixona', 'Eski bozor']);
    expect(await names('shkola 5')).toEqual(['Школа №5']);
    // Shorter than the configured minimum: nothing is searched.
    expect(await names('b')).toEqual([]);
  });

  it('includes matching saved addresses only when saving is switched on', async () => {
    const { service, settings } = open();
    settings.set(ADDRESS_SETTINGS.savedEnabled, true);
    const me = customer();
    await service.createAddress(me, address());
    const query = { query: 'мустакиллик', regionId: REGION, locale: 'ru' };
    expect((await service.search(me, query)).saved).toHaveLength(1);
    expect((await service.search(customer(), query)).saved).toHaveLength(0);
    settings.set(ADDRESS_SETTINGS.savedEnabled, false);
    expect((await service.search(me, query)).saved).toHaveLength(0);
  });

  it('asks the geocoder only where a provider is chosen, and survives its failure', async () => {
    let asked = 0;
    const geocoder: Geocoder = {
      provider: 'nominatim',
      search: (q) => {
        asked += 1;
        if (q.text === 'boom') return Promise.reject(new Error('down'));
        return Promise.resolve([
          { title: q.text, subtitle: null, location: { lat: 1, lon: 2 }, provider: 'nominatim' },
        ]);
      },
      reverse: () => Promise.resolve(null),
    };
    const { service, settings, failures } = setup(geocoder);
    settings.set(ADDRESS_SETTINGS.landmarksEnabled, true);
    const me = customer();
    await service.createLandmark(staff(), landmark({ name: { 'uz-Latn': 'Boom markazi' } }));

    const off = await service.search(me, { query: 'bozor', regionId: REGION, locale: 'ru' });
    expect(off).toMatchObject({ geocoder: 'none', places: [], geocoderFailed: false });
    expect(asked).toBe(0);

    settings.set(ADDRESS_SETTINGS.geocoderProvider, 'nominatim', REGION);
    const on = await service.search(me, { query: 'bozor', regionId: REGION, locale: 'ru' });
    expect(on.places.map((p) => p.title)).toEqual(['bozor']);
    expect(asked).toBe(1);
    const elsewhere = await service.search(me, {
      query: 'bozor',
      regionId: OTHER_REGION,
      locale: 'ru',
    });
    expect(elsewhere.geocoder).toBe('none');

    const broken = await service.search(me, { query: 'boom', regionId: REGION, locale: 'ru' });
    expect(broken.geocoderFailed).toBe(true);
    expect(broken.landmarks).toHaveLength(1);
    expect(failures).toHaveLength(1);
  });

  it('lets only staff of the region manage the list', async () => {
    const { service } = open();
    const me = customer();
    await expect(service.createLandmark(me, landmark())).rejects.toMatchObject({
      code: 'LANDMARK_FORBIDDEN',
      statusCode: 403,
    });
    await expect(
      service.listLandmarks(me, { regionId: REGION, status: null, limit: 50, offset: 0 }),
    ).rejects.toBeInstanceOf(AddressError);

    const local = staff([OTHER_REGION]);
    await expect(service.createLandmark(local, landmark())).rejects.toMatchObject({
      code: 'LANDMARK_FORBIDDEN',
    });
    const created = await service.createLandmark(staff([REGION]), landmark());
    await expect(service.updateLandmark(local, created.id, landmark())).rejects.toMatchObject({
      code: 'LANDMARK_FORBIDDEN',
    });
    await expect(
      service.createLandmark(staff(), landmark({ regionId: idGen.nextId() })),
    ).rejects.toMatchObject({ code: 'REGION_NOT_FOUND' });
  });

  it('keeps a customer proposal hidden until staff accept it, and limits proposals per day', async () => {
    const { service, settings } = open();
    settings
      .set(ADDRESS_SETTINGS.proposalsEnabled, true, REGION)
      .set(ADDRESS_SETTINGS.proposalsPerDay, 1);
    const me = customer();
    const proposed = await service.createLandmark(
      me,
      // A customer cannot publish by asking for it.
      landmark({ name: { 'uz-Cyrl': 'Янги масжид' }, status: 'active' }),
    );
    expect(proposed.status).toBe('proposed');
    const query = { query: 'yangi masjid', regionId: REGION, locale: 'uz-Latn' };
    expect((await service.search(me, query)).landmarks).toHaveLength(0);
    await expect(service.createLandmark(me, landmark())).rejects.toMatchObject({
      code: 'LANDMARK_PROPOSAL_LIMIT',
      statusCode: 429,
    });

    const admin = staff();
    const waiting = await service.listLandmarks(admin, {
      regionId: REGION,
      status: 'proposed',
      limit: 50,
      offset: 0,
    });
    expect(waiting.map((l) => l.id)).toEqual([proposed.id]);
    await service.updateLandmark(
      admin,
      proposed.id,
      landmark({ name: { 'uz-Cyrl': 'Янги масжид' }, aliases: ['Новая мечеть'], status: 'active' }),
    );
    expect((await service.search(me, query)).landmarks).toHaveLength(1);
    expect((await service.search(me, { ...query, query: 'новая мечеть' })).landmarks).toHaveLength(
      1,
    );

    await service.updateLandmark(admin, proposed.id, landmark({ status: 'hidden' }));
    expect((await service.search(me, query)).landmarks).toHaveLength(0);
  });
});

describe('address HTTP routes', () => {
  const build = async () => {
    const ctx = setup();
    const accountId = idGen.nextId();
    const staffId = idGen.nextId();
    const auth = (id: UuidV7, memberships: unknown[]): AuthenticatedAccount =>
      ({ account: { id, locale: 'uz-Latn' }, memberships, session: {} }) as any;
    const app = Fastify();
    registerAddressRoutes(app, {
      service: ctx.service,
      authenticate: (token) => {
        if (token === 'customer') return Promise.resolve(auth(accountId, []));
        if (token === 'staff') {
          return Promise.resolve(
            auth(staffId, [{ kind: 'platform_staff', status: 'active', regionId: null }]),
          );
        }
        if (token === 'suspended-staff') {
          return Promise.resolve(
            auth(staffId, [{ kind: 'platform_staff', status: 'suspended', regionId: null }]),
          );
        }
        return Promise.reject(new Error('unexpected token'));
      },
    });
    const call = async (method: any, url: string, who: string | null, payload?: unknown) => {
      const res = await app.inject({
        method,
        url: `/api/v1/addresses${url}`,
        headers: who ? { authorization: `Bearer ${who}` } : {},
        payload: payload as object | undefined,
      });
      return { status: res.statusCode, body: JSON.parse(res.payload) };
    };
    return { ...ctx, call };
  };

  it('needs a signed-in account and answers 404 while switched off', async () => {
    const { call } = await build();
    expect((await call('GET', '/saved', null)).status).toBe(401);
    const off = await call('GET', '/saved', 'customer');
    expect(off.status).toBe(404);
    expect(off.body.code).toBe('ADDRESSES_DISABLED');
    const search = await call('GET', `/search?q=bozor&regionId=${REGION}`, 'customer');
    expect(search.body.code).toBe('LANDMARKS_DISABLED');
  });

  it('saves, edits, searches and deletes through the API', async () => {
    const { call, settings } = await build();
    settings.set(ADDRESS_SETTINGS.savedEnabled, true).set(ADDRESS_SETTINGS.landmarksEnabled, true);

    const bad = await call('POST', '/saved', 'customer', { addressText: '   ' });
    expect(bad.status).toBe(400);
    const extra = await call('POST', '/saved', 'customer', { addressText: 'A', accountId: 'x' });
    expect(extra.status).toBe(400);

    const created = await call('POST', '/saved', 'customer', {
      label: ' Uy ',
      addressText: "Mustaqillik ko'chasi 12",
      entrance: '',
      location: { lat: 39.9, lon: 66.26 },
    });
    expect(created.status).toBe(200);
    expect(created.body.address).toMatchObject({
      label: 'Uy',
      entrance: null,
      isDefault: true,
      location: { lat: 39.9, lon: 66.26 },
    });
    const id = created.body.address.id as string;

    const edited = await call('PUT', `/saved/${id}`, 'customer', {
      addressText: 'Navoiy 5',
      courierNote: "Qo'ng'iroq qiling",
    });
    expect(edited.body.address).toMatchObject({ addressText: 'Navoiy 5', label: null });
    expect((await call('PUT', '/saved/not-an-id', 'customer', { addressText: 'A' })).status).toBe(
      400,
    );

    const denied = await call('POST', '/landmarks', 'customer', {
      regionId: REGION,
      name: { 'uz-Latn': 'Eski bozor' },
    });
    expect(denied.status).toBe(403);
    expect(
      (await call('POST', '/landmarks', 'suspended-staff', { regionId: REGION, name: { ru: 'Х' } }))
        .status,
    ).toBe(403);
    expect((await call('POST', '/landmarks', 'staff', { regionId: REGION, name: {} })).status).toBe(
      400,
    );
    const added = await call('POST', '/landmarks', 'staff', {
      regionId: REGION,
      name: { 'uz-Latn': 'Navoiy bog‘i', ru: 'Парк Навои' },
      kind: 'park',
    });
    expect(added.status).toBe(200);

    const found = await call(
      'GET',
      `/search?q=${encodeURIComponent('навои')}&regionId=${REGION}`,
      'customer',
    );
    expect(found.status).toBe(200);
    expect(found.body.landmarks).toHaveLength(1);
    expect(found.body.saved).toHaveLength(1);
    expect(found.body).toMatchObject({ geocoder: 'none', places: [] });

    const reverse = await call('GET', `/reverse?lat=39.9&lon=66.26&regionId=${REGION}`, 'customer');
    expect(reverse.body).toEqual({ place: null, geocoder: 'none' });
    expect(
      (await call('GET', `/reverse?lat=99&lon=66&regionId=${REGION}`, 'customer')).status,
    ).toBe(400);

    expect((await call('GET', `/landmarks?regionId=${REGION}`, 'customer')).status).toBe(403);
    const listed = await call('GET', `/landmarks?regionId=${REGION}`, 'staff');
    expect(listed.body.landmarks).toHaveLength(1);

    expect((await call('DELETE', `/saved/${id}`, 'customer')).body).toEqual({ ok: true });
    expect((await call('DELETE', `/saved/${id}`, 'customer')).status).toBe(404);
    expect((await call('GET', '/saved', 'customer')).body.addresses).toEqual([]);
  });
});
