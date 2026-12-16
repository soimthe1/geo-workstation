import * as Cesium from 'cesium';

/**
 * Detail terrain (an imported Copernicus bundle) inside its coverage, the world terrain outside it.
 *
 * Cesium draws exactly one terrain provider. A bundle's tileset covers only its own bbox, but its
 * coarse tiles still have to exist (level 0 is half the planet), and outside the bbox they hold the
 * geoid - smooth sea level. Switched on alone, the bundle therefore flattened every mountain on
 * Earth in order to show one square of detail. Here a tile comes from the bundle
 * only when it lies wholly inside the bbox; everything else, including every coarse level, comes
 * from the world terrain. Seams along the edge are covered by the tiles' skirts.
 *
 * Both are heightmap-1.0 on the same geographic tiling scheme, which is what makes tiles from one
 * interchangeable with tiles from the other.
 */
export function compositeTerrain(
  base: Cesium.TerrainProvider, detail: Cesium.TerrainProvider, bounds: number[],
): Cesium.TerrainProvider {
  const [w, s, e, n] = bounds.map(Cesium.Math.toRadians);
  const eps = 1e-12;
  const scheme = base.tilingScheme;
  const inside = (x: number, y: number, level: number) => {
    const r = scheme.tileXYToRectangle(x, y, level);
    return r.west >= w - eps && r.east <= e + eps && r.south >= s - eps && r.north <= n + eps;
  };
  const pick = (x: number, y: number, level: number) =>
    inside(x, y, level) && detail.getTileDataAvailable(x, y, level) ? detail : base;
  const available = (x: number, y: number, level: number) => pick(x, y, level).getTileDataAvailable(x, y, level);

  // sampleTerrainMostDetailed asks this for the deepest level at a point, then requests that tile.
  // Walking down from the deepest either side offers avoids naming a tile neither one has - near
  // the bbox edge the bundle's deep tiles straddle it and the world terrain stops at level 9.
  const availability = {
    isTileAvailable: (level: number, x: number, y: number) => available(x, y, level) ?? false,
    computeMaximumLevelAtPosition: (position: Cesium.Cartographic) => {
      let level = Math.max(
        base.availability?.computeMaximumLevelAtPosition(position) ?? 0,
        detail.availability?.computeMaximumLevelAtPosition(position) ?? 0,
      );
      for (; level > 0; level--) {
        const tile = scheme.positionToTileXY(position, level);
        if (tile && available(tile.x, tile.y, level)) break;
      }
      return level;
    },
    computeBestAvailableLevelOverRectangle: (rectangle: Cesium.Rectangle) =>
      base.availability?.computeBestAvailableLevelOverRectangle(rectangle) ?? 0,
  };

  return {
    get tilingScheme() { return scheme; },
    get errorEvent() { return base.errorEvent; },
    get credit() { return base.credit; },
    // Either side may carry a water mask; a tile without one simply gets no animated sea.
    get hasWaterMask() { return base.hasWaterMask || detail.hasWaterMask; },
    get hasVertexNormals() { return base.hasVertexNormals && detail.hasVertexNormals; },
    get availability() { return availability; },
    getLevelMaximumGeometricError: (level: number) => base.getLevelMaximumGeometricError(level),
    getTileDataAvailable: available,
    loadTileDataAvailability: (x: number, y: number, level: number) => pick(x, y, level).loadTileDataAvailability(x, y, level),
    requestTileGeometry: (x: number, y: number, level: number, request?: Cesium.Request) =>
      pick(x, y, level).requestTileGeometry(x, y, level, request),
  } as unknown as Cesium.TerrainProvider;
}
