/**
 * Geocoding behind an adapter. Which provider answers is a setting (`addresses.geocoder.provider`),
 * so a paid one can be added later as one more class here without touching the callers. The
 * default is `none`: the platform works from its own landmark list and sends nothing outside.
 */

export const GEOCODER_PROVIDERS = ['none', 'nominatim'] as const;
export type GeocoderProvider = (typeof GEOCODER_PROVIDERS)[number];

export interface GeoPoint {
  readonly lat: number;
  readonly lon: number;
}

export interface GeocodedPlace {
  readonly title: string;
  readonly subtitle: string | null;
  readonly location: GeoPoint;
  readonly provider: GeocoderProvider;
}

export interface GeocodeSearchQuery {
  readonly text: string;
  /** `uz-Latn`, `uz-Cyrl` or `ru`. */
  readonly locale: string;
  readonly limit: number;
  /** ISO 3166-1 alpha-2, lower case. Empty = anywhere. */
  readonly countryCodes: readonly string[];
}

export interface Geocoder {
  readonly provider: GeocoderProvider;
  search(query: GeocodeSearchQuery): Promise<GeocodedPlace[]>;
  reverse(point: GeoPoint, locale: string): Promise<GeocodedPlace | null>;
}

/** No provider: search finds landmarks only. */
export class NoGeocoder implements Geocoder {
  readonly provider = 'none' as const;

  search(): Promise<GeocodedPlace[]> {
    return Promise.resolve([]);
  }

  reverse(): Promise<GeocodedPlace | null> {
    return Promise.resolve(null);
  }
}

export type FetchLike = (
  url: string,
  init: { readonly headers: Record<string, string>; readonly signal: AbortSignal },
) => Promise<{ readonly ok: boolean; readonly status: number; json(): Promise<unknown> }>;

export interface HttpGeocoderOptions {
  readonly baseUrl: string;
  readonly userAgent: string;
  readonly timeoutMs: number;
  readonly fetchFn?: FetchLike;
}

function acceptLanguage(locale: string): string {
  return locale === 'ru' ? 'ru,uz;q=0.8' : 'uz,ru;q=0.8';
}

function validPoint(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180
  );
}

interface NominatimItem {
  readonly lat?: unknown;
  readonly lon?: unknown;
  readonly name?: unknown;
  readonly display_name?: unknown;
}

/**
 * Nominatim (OpenStreetMap). Free; the public server allows about one request a second, so a
 * real region should point `addresses.geocoder.nominatim_base_url` at its own instance.
 */
export class NominatimGeocoder implements Geocoder {
  readonly provider = 'nominatim' as const;
  private readonly fetchFn: FetchLike;

  constructor(private readonly options: HttpGeocoderOptions) {
    this.fetchFn = options.fetchFn ?? ((url, init) => fetch(url, init));
  }

  async search(query: GeocodeSearchQuery): Promise<GeocodedPlace[]> {
    const params = new URLSearchParams({
      q: query.text,
      format: 'jsonv2',
      limit: String(query.limit),
    });
    if (query.countryCodes.length > 0) params.set('countrycodes', query.countryCodes.join(','));
    const body = await this.get(`/search?${params.toString()}`, query.locale);
    if (!Array.isArray(body)) return [];
    const places: GeocodedPlace[] = [];
    for (const item of body as NominatimItem[]) {
      const place = this.toPlace(item);
      if (place) places.push(place);
    }
    return places.slice(0, query.limit);
  }

  async reverse(point: GeoPoint, locale: string): Promise<GeocodedPlace | null> {
    const params = new URLSearchParams({
      lat: String(point.lat),
      lon: String(point.lon),
      format: 'jsonv2',
    });
    const body = await this.get(`/reverse?${params.toString()}`, locale);
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
    return this.toPlace(body);
  }

  private toPlace(item: NominatimItem): GeocodedPlace | null {
    const lat = Number(item.lat);
    const lon = Number(item.lon);
    const display = typeof item.display_name === 'string' ? item.display_name.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const title = (name || display.split(',')[0] || '').slice(0, 200);
    if (!validPoint(lat, lon) || title === '') return null;
    return {
      title,
      subtitle: display !== '' && display !== title ? display.slice(0, 300) : null,
      location: { lat, lon },
      provider: this.provider,
    };
  }

  private async get(pathAndQuery: string, locale: string): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const res = await this.fetchFn(`${this.options.baseUrl.replace(/\/+$/, '')}${pathAndQuery}`, {
        headers: {
          accept: 'application/json',
          'accept-language': acceptLanguage(locale),
          'user-agent': this.options.userAgent,
        },
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`Geocoder answered ${String(res.status)}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }
}

export function createGeocoder(provider: GeocoderProvider, options: HttpGeocoderOptions): Geocoder {
  switch (provider) {
    case 'nominatim':
      return new NominatimGeocoder(options);
    case 'none':
      return new NoGeocoder();
  }
}
