import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '../redis/redis.service';

export type RoutingProfile = 'driving' | 'bike' | 'foot';
export type MapLayer = 'satellite' | 'labels' | 'streets';

export interface RouteResult {
  distanceMeters: number;
  durationSeconds: number;
  geometry: [number, number][]; // [lat, lng][]
  source: 'OSRM' | 'FALLBACK';
}

const SPEED_MPS: Record<RoutingProfile, number> = {
  driving: 8.33, // ~30 km/h city average
  bike: 3.88, // ~14 km/h
  foot: 1.38, // ~5 km/h
};

@Injectable()
export class GeoService {
  private readonly logger = new Logger(GeoService.name);
  private readonly osrmUrl: string;
  private readonly tileTemplates: Record<MapLayer, string>;

  constructor(
    private readonly config: ConfigService,
    private readonly redis: RedisService,
  ) {
    this.osrmUrl =
      this.config.get<string>('OSRM_URL') ?? 'http://localhost:5050';
    this.tileTemplates = {
      satellite:
        this.config.get<string>('SATELLITE_TILE_URL') ??
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      labels:
        this.config.get<string>('LABELS_TILE_URL') ??
        'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
      streets:
        this.config.get<string>('STREETS_TILE_URL') ??
        'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    };
  }

  haversineMeters(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number,
  ): number {
    const R = 6371000;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return Math.round(R * c);
  }

  async calculateRoute(
    fromLat: number,
    fromLng: number,
    toLat: number,
    toLng: number,
    profile: RoutingProfile = 'driving',
  ): Promise<RouteResult> {
    const osrmEndpoint = `${this.osrmUrl.replace(/\/$/, '')}/route/v1/${profile}/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
    try {
      const response = await fetch(osrmEndpoint, {
        signal: AbortSignal.timeout(2000),
      });
      if (response.ok) {
        const data = (await response.json()) as {
          code?: string;
          routes?: Array<{
            distance: number;
            duration: number;
            geometry?: { coordinates?: [number, number][] };
          }>;
        };
        if (data.code === 'Ok' && data.routes && data.routes.length > 0) {
          const route = data.routes[0];
          const coords: [number, number][] = (
            route.geometry?.coordinates ?? []
          ).map(([lng, lat]) => [lat, lng]);
          return {
            distanceMeters: Math.max(100, Math.round(route.distance)),
            durationSeconds: Math.max(30, Math.round(route.duration)),
            geometry:
              coords.length > 1
                ? coords
                : this.interpolatePoints(fromLat, fromLng, toLat, toLng),
            source: 'OSRM',
          };
        }
      }
    } catch (err) {
      this.logger.debug(
        `OSRM unavailable (${(err as Error).message}), using road-factor fallback`,
      );
    }

    const straightMeters = this.haversineMeters(fromLat, fromLng, toLat, toLng);
    const roadMeters = Math.max(100, Math.round(straightMeters * 1.28));
    const speed = SPEED_MPS[profile] ?? SPEED_MPS.driving;
    const durationSeconds = Math.max(60, Math.round(roadMeters / speed));

    return {
      distanceMeters: roadMeters,
      durationSeconds,
      geometry: this.interpolatePoints(fromLat, fromLng, toLat, toLng),
      source: 'FALLBACK',
    };
  }

  private interpolatePoints(
    lat1: number,
    lng1: number,
    lat2: number,
    lng2: number,
    segments = 4,
  ): [number, number][] {
    const points: [number, number][] = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      points.push([
        Number((lat1 + (lat2 - lat1) * t).toFixed(6)),
        Number((lng1 + (lng2 - lng1) * t).toFixed(6)),
      ]);
    }
    return points;
  }

  getMapConfig(baseUrl: string) {
    const cleanBase = baseUrl.replace(/\/$/, '');
    return {
      city: "Kattaqo'rg'on",
      center: { lat: 39.8989, lng: 66.2561 },
      defaultZoom: 14,
      minZoom: 11,
      maxZoom: 19,
      layers: {
        satellite: `${cleanBase}/api/v1/geo/tiles/satellite/{z}/{x}/{y}`,
        labels: `${cleanBase}/api/v1/geo/tiles/labels/{z}/{x}/{y}`,
        streets: `${cleanBase}/api/v1/geo/tiles/streets/{z}/{x}/{y}`,
      },
    };
  }

  async getTile(
    layer: string,
    z: number,
    x: number,
    y: number,
  ): Promise<{ buffer: Buffer; contentType: string }> {
    if (layer !== 'satellite' && layer !== 'labels' && layer !== 'streets') {
      throw new BadRequestException('Noto‘g‘ri xarita qatlami');
    }
    if (
      !Number.isInteger(z) ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      z < 0 ||
      z > 20 ||
      x < 0 ||
      y < 0
    ) {
      throw new BadRequestException('Noto‘g‘ri tile koordinatalari');
    }

    const cacheKey = `tile:${layer}:${z}:${x}:${y}`;
    const cached = await this.redis.client.get(cacheKey);
    if (cached) {
      const parsed = JSON.parse(cached) as {
        data: string;
        contentType: string;
      };
      return {
        buffer: Buffer.from(parsed.data, 'base64'),
        contentType: parsed.contentType,
      };
    }

    const template = this.tileTemplates[layer];
    const url = template
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y));

    const res = await fetch(url, {
      headers: { 'User-Agent': 'GuzarExpress/1.0' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new BadRequestException(`Tile yuklab bo‘lmadi (${res.status})`);
    }
    const contentType = res.headers.get('content-type') ?? 'image/png';
    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    await this.redis.client.set(
      cacheKey,
      JSON.stringify({ data: buffer.toString('base64'), contentType }),
      'EX',
      60 * 60 * 24 * 7,
    );

    return { buffer, contentType };
  }
}
