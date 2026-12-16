import { describe, expect, it } from 'vitest';
import { TerrainAnalysis } from '@/cesium/TerrainAnalysis';
import { MeasurementManager, formatArea, formatBearing, formatDistance } from '@/cesium/MeasurementManager';
import * as Cesium from 'cesium';

describe('route densification', () => {
  it('inserts intermediate points so terrain between the clicks is actually sampled', () => {
    // Roughly 100 km apart.
    const route = [
      { longitude: 8.0, latitude: 47.0 },
      { longitude: 8.0, latitude: 47.9 },
    ];
    const dense = TerrainAnalysis.densify(route, 1000);

    // The original two-point route would have produced a two-point "profile" that cannot show a
    // ridge between the endpoints. This is the whole reason the old panel was useless.
    expect(dense.length).toBeGreaterThan(50);
    expect(dense[0].latitude).toBeCloseTo(47.0, 4);
    expect(dense.at(-1)!.latitude).toBeCloseTo(47.9, 4);
  });

  it('keeps the sample count bounded on very long routes', () => {
    const dense = TerrainAnalysis.densify(
      [{ longitude: 0, latitude: 0 }, { longitude: 90, latitude: 0 }], 10,
    );
    // Terrain requests are the expensive part, so the spacing widens rather than the count growing.
    expect(dense.length).toBeLessThanOrEqual(420);
  });

  it('returns the input unchanged when there is nothing to interpolate', () => {
    expect(TerrainAnalysis.densify([{ longitude: 1, latitude: 2 }], 100)).toHaveLength(1);
  });
});

describe('measurement maths', () => {
  const at = (lon: number, lat: number) => Cesium.Cartesian3.fromDegrees(lon, lat);

  it('measures a known geodesic distance', () => {
    // One degree of latitude is about 111.2 km at 47.5°N.
    const metres = MeasurementManager.geodesicDistance([at(8, 47), at(8, 48)]);
    expect(metres / 1000).toBeGreaterThan(110);
    expect(metres / 1000).toBeLessThan(111.5);
  });

  it('sums every segment of a multi-leg line', () => {
    const single = MeasurementManager.geodesicDistance([at(8, 47), at(8, 47.5)]);
    const double = MeasurementManager.geodesicDistance([at(8, 47), at(8, 47.5), at(8, 48)]);
    expect(double).toBeGreaterThan(single * 1.9);
  });

  it('measures area of a one-degree box near the equator', () => {
    const area = MeasurementManager.polygonArea([at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
    // A 1x1 degree cell at the equator is roughly 12,300 km².
    expect(area / 1e6).toBeGreaterThan(12_000);
    expect(area / 1e6).toBeLessThan(12_500);
  });

  it('reports due north as a zero bearing and due east as ninety', () => {
    expect(MeasurementManager.bearing(at(8, 47), at(8, 48))).toBeCloseTo(0, 1);
    expect(MeasurementManager.bearing(at(8, 0), at(9, 0))).toBeCloseTo(90, 1);
  });

  it('never displays a due-north bearing as 360 degrees', () => {
    expect(formatBearing(359.9999)).toBe('0.0°');
    expect(formatBearing(0)).toBe('0.0°');
    expect(formatBearing(359.9)).toBe('359.9°');
    expect(formatBearing(90.04)).toBe('90.0°');
  });

  it('formats values at a sensible scale', () => {
    expect(formatDistance(250)).toBe('250.0 m');
    expect(formatDistance(2500)).toBe('2.500 km');
    expect(formatArea(500)).toBe('500 m²');
    expect(formatArea(50_000)).toBe('5.00 ha');
    expect(formatArea(5_000_000)).toBe('5.000 km²');
  });
});
