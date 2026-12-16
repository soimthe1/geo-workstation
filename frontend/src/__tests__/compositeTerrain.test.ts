import * as Cesium from 'cesium';
import { describe, expect, it } from 'vitest';
import { compositeTerrain } from '@/cesium/compositeTerrain';

/** A provider that answers availability up to `maxLevel` and names itself as its tile data. */
function fake(name: string, maxLevel: number) {
  return {
    tilingScheme: new Cesium.GeographicTilingScheme(),
    getTileDataAvailable: (_x: number, _y: number, level: number) => level <= maxLevel,
    availability: { computeMaximumLevelAtPosition: () => maxLevel },
    requestTileGeometry: () => Promise.resolve(name),
    getLevelMaximumGeometricError: () => 1,
  } as unknown as Cesium.TerrainProvider;
}

// A Copernicus bundle around Bern: one degree square, levels 0-13, geoid outside the square.
const BERN = [7, 46, 8, 47];

describe('compositeTerrain', () => {
  const terrain = compositeTerrain(fake('world', 9), fake('copdem', 13), BERN);
  const tileAt = (lon: number, lat: number, level: number) =>
    terrain.tilingScheme.positionToTileXY(Cesium.Cartographic.fromDegrees(lon, lat), level)!;
  const source = (lon: number, lat: number, level: number) => {
    const t = tileAt(lon, lat, level);
    return terrain.requestTileGeometry(t.x, t.y, level) as unknown as Promise<string>;
  };

  it('keeps the world terrain on coarse tiles, which would otherwise flatten the planet to the geoid', async () => {
    expect(await source(7.4, 46.4, 0)).toBe('world');
    expect(await source(7.4, 46.4, 5)).toBe('world');
    expect(await source(7.6586, 45.9763, 9)).toBe('world'); // the Matterhorn, outside the bundle
  });

  it('uses the bundle for tiles wholly inside its coverage, beyond the world terrain\'s depth', async () => {
    expect(await source(7.4, 46.4, 9)).toBe('copdem');
    expect(await source(7.4, 46.4, 13)).toBe('copdem');
    const t = tileAt(7.4, 46.4, 13);
    expect(terrain.getTileDataAvailable(t.x, t.y, 13)).toBe(true);
  });

  it('never names a level neither provider has, so terrain sampling does not request a missing tile', () => {
    const inside = terrain.availability!.computeMaximumLevelAtPosition(Cesium.Cartographic.fromDegrees(7.4, 46.4));
    const outside = terrain.availability!.computeMaximumLevelAtPosition(Cesium.Cartographic.fromDegrees(9, 46.4));
    expect(inside).toBe(13);
    expect(outside).toBe(9);
  });
});
