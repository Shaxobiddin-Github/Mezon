import { ConfigService } from '@nestjs/config';
import { GeoService } from './geo.service';

describe('GeoService', () => {
  const mockConfig = {
    get: (key: string) => {
      if (key === 'OSRM_URL') return 'http://127.0.0.1:59999'; // unreachable port
      return undefined;
    },
  } as unknown as ConfigService;

  const mockRedis = { client: {} } as any;
  const geoService = new GeoService(mockConfig, mockRedis);

  it('computes realistic Kattaqorgon Haversine distance', () => {
    // Umid Kafe (39.8989, 66.2561) -> Osh Markazi (39.9035, 66.2610)
    const meters = geoService.haversineMeters(39.8989, 66.2561, 39.9035, 66.261);
    expect(meters).toBeGreaterThan(500);
    expect(meters).toBeLessThan(900);
  });

  it('falls back cleanly to road-factor estimate when OSRM is unreachable', async () => {
    const route = await geoService.calculateRoute(
      39.8989,
      66.2561,
      39.915,
      66.275,
      'driving',
    );
    expect(route.source).toBe('FALLBACK');
    expect(route.distanceMeters).toBeGreaterThan(2000);
    expect(route.durationSeconds).toBeGreaterThan(60);
    expect(route.geometry.length).toBe(5);
  });
});
