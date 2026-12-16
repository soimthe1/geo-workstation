import * as Cesium from 'cesium';
import { CesiumManager } from '@/cesium/CesiumManager';

/**
 * The tile grid: which tile the viewer is actually asking your server for.
 *
 * This is Cesium's own `TileCoordinatesImageryProvider`, and unlike the graticule it is not a
 * cartographic grid at all — it draws the *tile pyramid*, labelling every tile with its level, x
 * and y, and subdividing as you zoom. On a connected install it is a curiosity. On an air-gapped
 * one, where every base map is a server somebody set up by hand, it answers the two questions that
 * actually cost hours:
 *
 *   1. **"My layer is configured and nothing appears."** Read the level/x/y off the tile you are
 *      looking at, then check whether that file exists on the server. `/7/83/54.png` either is
 *      there or it is not, and that turns a guess into a lookup.
 *   2. **"It loads, but the imagery is in the wrong place."** Almost always a tiling-scheme
 *      mismatch. Switch this between Web Mercator and Geographic: whichever one makes the tile
 *      boundaries line up with the seams in the imagery is the scheme the server is really using.
 *      That also catches the TMS y-flip, where the numbers count from the bottom rather than the
 *      top.
 *
 * It is deliberately not a layer. It never enters the layer tree, a workspace or an export, and it
 * is not saved — it is an instrument you hold against the map while diagnosing a server, and a
 * diagnostic left switched on by accident would be the most confusing thing on screen.
 */

export type TileGridScheme = 'webmercator' | 'geographic';

/** The layer currently on the globe, so it can be taken off again. */
let active: Cesium.ImageryLayer | null = null;

export function tileGridScheme(): TileGridScheme | null {
  return active ? (active as unknown as { __scheme: TileGridScheme }).__scheme : null;
}

/** Puts the tile grid on the globe, or takes it off with `null`. */
export function setTileGrid(scheme: TileGridScheme | null): boolean {
  const manager = CesiumManager.instance;
  if (!manager) return false;
  const { imageryLayers } = manager.viewer;

  if (active) {
    // Removed rather than hidden: an imagery layer left in place still costs tile requests and
    // still shifts every index below it, and code elsewhere reaches for layers by index.
    imageryLayers.remove(active, true);
    active = null;
  }
  if (!scheme) return false;

  const provider = new Cesium.TileCoordinatesImageryProvider({
    tilingScheme: scheme === 'geographic'
      ? new Cesium.GeographicTilingScheme()
      : new Cesium.WebMercatorTilingScheme(),
    // Cesium's default yellow, kept on purpose. This is the colour every Cesium developer already
    // associates with "this is the debug grid", and it is not a colour this application uses for
    // anything meaningful — so it cannot be confused with an affiliation or a state.
    color: Cesium.Color.YELLOW,
  });

  active = imageryLayers.addImageryProvider(provider);
  (active as unknown as { __scheme: TileGridScheme }).__scheme = scheme;
  return true;
}
