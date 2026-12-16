import * as Cesium from 'cesium';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import type { LayerExtras } from '@/cesium/LayerManager';
import type { ImageryProviderSpec } from '@/cesium/providers/ImageryProviders';
import { useWorkstationStore } from '@/store/workstationStore';
import type { LayerState, MapSource } from '@/types/domain';

/**
 * Turning the installation's saved sources into what is actually on the globe.
 *
 * This runs once, at startup, before any workspace is opened, because on an air-gapped machine
 * these are the only reason there is a map at all. A workspace is one operator's picture and can
 * be deleted or replaced by somebody experimenting; the list of things that make the globe show
 * ground must not depend on that.
 *
 * Every failure here is survivable and reported rather than thrown. A tile server that is down at
 * eight in the morning should cost the operator that one layer, not the application.
 */

/** The overlay group saved sources are filed under, so they are visibly not workspace layers. */
export const BASE_OVERLAY = 'basemaps';

/** Marks a layer as backed by a saved source, so panel edits know to write back. */
export function sourceIdOf(layer: LayerState): string | null {
  const id = layer.metadata?.sourceId;
  return typeof id === 'string' ? id : null;
}

/** A saved source as the layer record the rest of the application already understands. */
export function toLayer(source: MapSource): LayerState {
  return {
    id: `source:${source.id}`,
    name: source.name,
    layer_type: source.kind,
    overlay_id: BASE_OVERLAY,
    visible: source.visible,
    opacity: source.opacity,
    sort_order: source.sort_order,
    config: { url: source.url, ...source.config },
    // The link back. Without it the Layers panel could not tell a saved source from a layer that
    // only exists in this session, and would either persist everything or nothing.
    // `provenance` is what an imported layer says about itself (source, release, licence, ...).
    metadata: { sourceId: source.id, saved: true, provenance: source.config?.provenance },
  };
}

/** The facts a published geodata layer needs at draw time, read from its provenance. */
export function extrasOf(layer: LayerState): LayerExtras {
  const prov = (layer.metadata?.provenance ?? {}) as Record<string, any>;
  return {
    style: layer.config.style,
    attribution: prov.attribution,
    bounds: prov.coverage_bbox,
    surfaceModel: prov.surface_model,
  };
}

/** What each bundled dataset is called when it is missing (config.bundled keys, see app/geodata.py). */
const BUNDLED_NAMES: Record<string, string> = {
  'terrain-world': 'World terrain (ETOPO 2022)',
  'bluemarble-world': 'Blue Marble imagery',
  'bluemarble-detail': 'Blue Marble imagery',
};

/** The command that regenerates them - shown wherever a missing dataset is reported. */
export const BUNDLED_FIX = '.\\scripts\\dev.ps1 geodata-bundled';

/**
 * Bundled sources whose files are not actually there.
 *
 * data/bundled is not in git and is delivered as a folder, so a fresh checkout, or a server the
 * folder was never copied to, has the Base-maps rows but no data. The probe reads each row's entry file and
 * checks what came back, not just the status: the dev server answers a missing file with the
 * application page and 200, which a status check would call present.
 */
export async function missingBundled(sources: MapSource[]): Promise<Set<string>> {
  const missing = new Set<string>();
  await Promise.all(sources.filter(s => s.config?.bundled).map(async s => {
    // A pack row is checked by its manifest: its level-0 tile may legitimately not exist (a detail
    // layer that starts at level 8), and the manifest is written last, so a half-copied pack fails.
    const packFolder = s.config?.provenance?.pack ? /^(.*\/bundled\/[^/]+\/)/.exec(s.url)?.[1] : undefined;
    const probe = packFolder ? `${packFolder}pack.json`
      : s.kind === 'terrain' ? `${s.url.replace(/\/?$/, '/')}layer.json`
      : s.url.replace('{z}', '0').replace('{x}', '0').replace('{y}', '0');
    try {
      const response = await fetch(probe);
      const type = response.headers.get('content-type') ?? '';
      const ok = response.ok && (packFolder ? (await response.json()).format === 'geoworkstation-pack/1'
        : s.kind === 'terrain' ? Array.isArray((await response.json()).available)
        : type.startsWith('image/'));
      if (!ok) missing.add(s.id);
    } catch {
      missing.add(s.id);
    }
  }));
  return missing;
}

/** The terrain to fall back to: highest pack `priority` first, then the order the panel shows. */
export function bestTerrain(sources: MapSource[]): MapSource | undefined {
  return sources.filter(s => s.kind === 'terrain')
    .sort((a, b) => (b.config?.priority ?? 0) - (a.config?.priority ?? 0) || a.sort_order - b.sort_order)[0];
}

/**
 * Loads every enabled source and puts it on the globe.
 *
 * Returns what failed, so the caller can say so once rather than raising a toast per server.
 */
export async function loadSavedSources(): Promise<{ loaded: number; failed: string[] }> {
  const manager = CesiumManager.instance;
  if (!manager) return { loaded: 0, failed: [] };

  let sources: MapSource[];
  try {
    sources = await api.listMapSources();
  } catch {
    // The backend being unreachable is already reported by the connection indicator. Repeating it
    // here as a failed-layer message would point the operator at the wrong problem.
    return { loaded: 0, failed: [] };
  }

  const store = useWorkstationStore.getState();
  const failed: string[] = [];
  let loaded = 0;

  // Imagery is applied bottom-first so `sort_order` means what the panel shows.
  const ordered = sources.filter(s => s.enabled).sort((a, b) => a.sort_order - b.sort_order);

  // Every row is listed at once, marked as loading, and filled in as its source arrives. Sources
  // are put on the globe one at a time (imagery order is stacking order), so on a slow server the
  // panel used to stay empty for seconds with nothing saying anything was happening.
  for (const source of ordered) {
    store.addLayer(toLayer(source));
    store.setLayerLoading(`source:${source.id}`, true);
  }

  // Missing bundled data is a build problem with one known fix, not a dead server: it is reported
  // as such (status strip, Layers panel) and its rows are listed switched off for this session only,
  // so the saved choice is still there once the data is.
  const absent = await missingBundled(ordered);
  store.setBundledMissing([...new Set(ordered.filter(s => absent.has(s.id))
    .map(s => BUNDLED_NAMES[s.config.bundled] ?? s.name))]);
  for (const source of ordered.filter(s => absent.has(s.id))) {
    store.updateLayer(`source:${source.id}`, { visible: false });
    store.setLayerLoading(`source:${source.id}`, false);
  }
  const loadable = ordered.filter(s => !absent.has(s.id));

  // The saved terrain's pack is not on this machine (not copied yet, or removed): use the best
  // terrain that is, for this session only, so the operator still has relief and analysis works.
  // Only a *missing* pack falls back - somebody who switched every terrain off chose that.
  if (ordered.some(s => s.kind === 'terrain' && s.visible && absent.has(s.id))
      && !loadable.some(s => s.kind === 'terrain' && s.visible)) {
    const best = bestTerrain(loadable);
    if (best) best.visible = true;
  }
  // Buildings on with no terrain would be drawn against the bare ellipsoid, which is not the ground
  // (they sit at true height, hundreds of metres above it in the Alps): bring the best terrain with
  // them, for this session.
  if (loadable.some(s => s.kind === '3dtiles' && s.visible) && !loadable.some(s => s.kind === 'terrain' && s.visible)) {
    const best = bestTerrain(loadable);
    if (best) best.visible = true;
  }

  // Terrain rows are mutually exclusive (Cesium draws one terrain). If more than one is saved as
  // visible - an import publishes a new terrain while the bundled world terrain is on - the one
  // highest in the list wins and the others are switched off, here and on the server, so the
  // panel never shows two eyes open for one globe.
  const visibleTerrain = loadable.filter(s => s.kind === 'terrain' && s.visible);
  for (const loser of visibleTerrain.slice(0, -1)) {
    loser.visible = false;
    api.updateMapSource(loser.id, { visible: false }).catch(() => undefined);
  }

  for (const source of loadable) {
    try {
      const layer = toLayer(source);
      // The fallback above may have changed `visible` on the source after the row was listed.
      store.updateLayer(layer.id, { visible: layer.visible });
      await realize(layer);
      loaded += 1;
    } catch (error) {
      failed.push(source.name);
      // Left in the panel deliberately, switched off. A source that failed to load is a fact the
      // operator needs — silently dropping it makes a configured layer look like it was never
      // configured, and they go and add it again.
      store.updateLayer(`source:${source.id}`, { visible: false });
      console.warn(`[map-sources] ${source.name} failed to load:`, error);
    } finally {
      store.setLayerLoading(`source:${source.id}`, false);
    }
  }

  return { loaded, failed };
}

/**
 * Puts one layer on the globe.
 *
 * A near-duplicate of `realizeLayer` in `useWorkspace`, and deliberately not shared with it: that
 * one also handles heatmaps, models, drawings and imported files, and dragging all of it into
 * start-up would mean a failure in any of them could stop the base map appearing.
 */
export async function realize(layer: LayerState) {
  const manager = CesiumManager.instance;
  if (!manager) return;

  const { config } = layer;
  if (layer.layer_type === 'terrain') {
    await manager.layers.addTerrain(layer.id, String(config.url), extrasOf(layer), layer.visible);
  } else if (layer.layer_type === '3dtiles') {
    await manager.layers.add3DTiles(layer.id, String(config.url), extrasOf(layer));
    manager.layers.setOpacity(layer.id, layer.opacity);
  } else if (layer.layer_type === 'geojson') {
    // Clamped, because a served boundary file is almost always something on the ground rather
    // than something in the air, and an unclamped ring floats through the hills it outlines.
    // `cluster` lets a pack of hundreds of points (towns) read as counts at country scale.
    await manager.layers.addGeoJSON(layer.id, String(config.url), { clampToGround: true, cluster: Boolean(config.cluster) });
  } else {
    // `url` is passed explicitly rather than left to the spread: `config` is an untyped bag, so
    // the compiler cannot see that the required field is in there, and neither can a reader.
    await manager.layers.addImagery(layer.id, {
      ...config,
      id: layer.id,
      name: layer.name,
      type: layer.layer_type as ImageryProviderSpec['type'],
      url: String(config.url ?? ''),
      credit: extrasOf(layer).attribution,
    });
    manager.layers.setOpacity(layer.id, layer.opacity);
  }
  manager.layers.setVisible(layer.id, layer.visible);
}

/**
 * The imagery shown when nothing is configured.
 *
 * Added first, so it is always the bottom layer: whatever pack is missing, switched off or
 * unreachable, the world is still on screen. Blue Marble 0-5 ships in the frontend image itself
 * (public/basemap), so it needs no network, no backend, no pack and no file the operator has to
 * find; Cesium's own Natural Earth II (0.5 MB, three levels) is the last resort behind it.
 *
 * The alternative was a blue sphere, and a new operator faced with a blue sphere concludes the
 * application is broken rather than that it is waiting to be configured.
 */
/**
 * The rest of Blue Marble, from the bundled pack where it is installed: the world to level 7 and, when
 * the pack was built with a detail region, that window at level 8 (~500 m). The window is read from
 * the pack's detail.json, written by the same builder that cut the tiles, so the two cannot disagree.
 * Part of the floor, not a Layers row - two rows of the same picture
 * on top of a floor that was already Blue Marble were three ways to switch one thing off.
 * Probed once, so a deployment without the pack does not 404 on every tile.
 */
async function addBundledBlueMarble(viewer: Cesium.Viewer): Promise<void> {
  try {
    // GET: the pack route answers HEAD with 405. One ~20 KB tile, once.
    const probe = await fetch('/bundled/bluemarble/6/0/0.jpg');
    if (!probe.ok) return;
  } catch {
    return;
  }
  // Gated by minimumTerrainLevel rather than the provider's minimumLevel: a minimumLevel of 6 makes
  // Cesium fetch thousands of level-6 tiles while the camera still shows the whole globe.
  const add = (index: number, minimumTerrainLevel: number, options: Partial<Cesium.UrlTemplateImageryProvider.ConstructorOptions>) =>
    viewer.imageryLayers.add(new Cesium.ImageryLayer(new Cesium.UrlTemplateImageryProvider({
      url: '/bundled/bluemarble/{z}/{x}/{y}.jpg', tilingScheme: new Cesium.GeographicTilingScheme(),
      credit: 'NASA Earth Observatory Blue Marble', ...options,
    }), { minimumTerrainLevel }), index);
  // Directly above the level 0-5 layer, so even when this runs after a saved source was added it
  // stays part of the floor and never covers anything.
  add(1, 5, { maximumLevel: 7 });
  try {
    const detail = await fetch('/bundled/bluemarble/detail.json');
    const bbox = detail.ok ? (await detail.json())?.bbox : null;
    if (Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite)) {
      add(2, 7, { minimumLevel: 8, maximumLevel: 8, rectangle: Cesium.Rectangle.fromDegrees(bbox[0], bbox[1], bbox[2], bbox[3]) });
    }
  } catch {
    // No detail window: levels 0-7 are the whole floor.
  }
}

export async function addFallbackBaseMap(viewer: Cesium.Viewer): Promise<boolean> {
  try {
    // Blue Marble levels 0-5 (~15 MB, ~2.4 km a pixel), shipped inside the frontend image in
    // public/basemap - the one base layer no deployment can be missing. Cut from the bundled
    // Blue Marble pack; the pack takes over from level 6 where it is installed.
    viewer.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
      url: '/basemap/bluemarble/{z}/{x}/{y}.jpg',
      tilingScheme: new Cesium.GeographicTilingScheme(),
      maximumLevel: 5,
      credit: 'NASA Earth Observatory Blue Marble',
    }));
    await addBundledBlueMarble(viewer);
    return true;
  } catch (error) {
    console.warn('[map-sources] built-in Blue Marble unavailable, using Natural Earth:', error);
  }
  try {
    const provider = await Cesium.TileMapServiceImageryProvider.fromUrl(
      Cesium.buildModuleUrl('Assets/Textures/NaturalEarthII'),
    );
    viewer.imageryLayers.addImageryProvider(provider);
    return true;
  } catch (error) {
    console.warn('[map-sources] bundled Natural Earth imagery unavailable:', error);
    return false;
  }
}
