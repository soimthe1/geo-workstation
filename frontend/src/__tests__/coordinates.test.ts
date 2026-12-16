import { describe, expect, it } from 'vitest';
import { toDms, webMercatorToWgs84, wgs84ToUtm, wgs84ToWebMercator } from '@/utils/coordinates';

describe('coordinate conversion', () => {
  it('round trips web mercator', () => {
    const [x,y] = wgs84ToWebMercator(8.5417,47.3769);
    const [lon,lat] = webMercatorToWgs84(x,y);
    expect(lon).toBeCloseTo(8.5417,5); expect(lat).toBeCloseTo(47.3769,5);
  });
  it('formats DMS and computes UTM zone', () => {
    expect(toDms(47.3769,'lat')).toContain('N');
    expect(wgs84ToUtm(8.5417,47.3769).epsg).toBe('EPSG:32632');
  });
});
