import * as Cesium from 'cesium';
import { api } from '@/api/client';
import { createImageryProvider, type ImageryProviderSpec } from './providers/ImageryProviders';
import { compositeTerrain } from './compositeTerrain';

/** A terrain with no stated coverage is taken to be global: it is what a hand-configured server looks like. */
const isGlobal = (bounds?: number[]) => !bounds || bounds[2] - bounds[0] >= 359;

export type ManagedCesiumLayer =
  | { kind: 'imagery'; value: Cesium.ImageryLayer }
  | { kind: 'datasource'; value: Cesium.DataSource }
  | { kind: 'primitive'; value: Cesium.Cesium3DTileset }
  | { kind: 'terrain'; value: Cesium.TerrainProvider; bounds?: number[]; surfaceModel?: string };

/** What a published source carries about itself (config.provenance, written by `app.geodata publish`). */
export interface LayerExtras {
  /** Cesium3DTileStyle JSON. Colours are kept when the opacity slider moves. */
  style?: Record<string, unknown>;
  /** Shown in the map's credit line while the layer is on - CC BY and ODbL require it. */
  attribution?: string;
  /** [west, south, east, north] in degrees, for Zoom to on layers that have no extent of their own. */
  bounds?: number[];
  /** 'DSM' for a surface model (buildings and trees included), 'DTM' for bare earth. */
  surfaceModel?: string;
}

export class LayerManager {
  private managed = new Map<string, ManagedCesiumLayer>();
  /** layerId -> "entityId:slot" -> the colour the entity had before any opacity scaling. */
  private originalColors = new Map<string, Map<string, Cesium.Color>>();
  private styles = new Map<string, Record<string, unknown>>();
  private credits = new Map<string, Cesium.Credit>();
  /** Told which surface model is under the globe whenever terrain changes (null: none / unknown). */
  onTerrainChanged?: (surfaceModel: string | null) => void;  /** The terrain the globe had before any terrain row took over (configured default or ellipsoid). */
  private terrainBaseline?: Cesium.TerrainProvider;
  /** The one terrain row currently on the globe. Cesium draws a single terrain, so rows take turns. */
  private activeTerrain?: string;
  constructor(private viewer: Cesium.Viewer) {}

  async addImagery(id: string, spec: ImageryProviderSpec, opacity = 1) {
    this.remove(id);
    const provider = await createImageryProvider(spec);
    // A provider that starts deep (Blue Marble's regional level 8) needs the layer told not to
    // draw it on coarser terrain tiles, or Cesium requests thousands of tiles at the first frame.
    const layer = new Cesium.ImageryLayer(provider, { minimumTerrainLevel: spec.minimumTerrainLevel });
    this.viewer.imageryLayers.add(layer);
    layer.alpha = opacity;
    this.managed.set(id, { kind: 'imagery', value: layer });
    return layer;
  }

  async addGeoJSON(id: string, input: string | object, options?: { clampToGround?: boolean; cluster?: boolean }) {
    this.remove(id);
    const source = await Cesium.GeoJsonDataSource.load(input as any, {
      clampToGround: options?.clampToGround ?? true,
      stroke: Cesium.Color.fromCssColorString('#4cb9ff'),
      fill: Cesium.Color.fromCssColorString('#3280b8').withAlpha(0.35),
      strokeWidth: 2,
      markerColor: Cesium.Color.fromCssColorString('#42d392'),
    });
    if (options?.cluster) {
      source.clustering.enabled = true;
      source.clustering.pixelRange = 42;
      source.clustering.minimumClusterSize = 3;
      source.clustering.clusterEvent.addEventListener((entities, cluster) => {
        cluster.label.show = true;
        cluster.label.text = String(entities.length);
        cluster.label.fillColor = Cesium.Color.WHITE;
        cluster.billboard.show = true;
        cluster.billboard.image = this.clusterImage(entities.length);
        cluster.billboard.verticalOrigin = Cesium.VerticalOrigin.CENTER;
      });
    }
    await this.viewer.dataSources.add(source);
    this.managed.set(id, { kind: 'datasource', value: source });
    return source;
  }

  async addKml(id: string, input: string | Blob) {
    this.remove(id);
    const source = await Cesium.KmlDataSource.load(input as any, {
      camera: this.viewer.scene.camera,
      canvas: this.viewer.scene.canvas,
      clampToGround: true,
    });
    await this.viewer.dataSources.add(source);
    this.managed.set(id, { kind: 'datasource', value: source });
    return source;
  }

  async addCzml(id: string, input: string | object) {
    this.remove(id);
    const source = await Cesium.CzmlDataSource.load(input as any);
    await this.viewer.dataSources.add(source);
    this.managed.set(id, { kind: 'datasource', value: source });
    return source;
  }

  async add3DTiles(id: string, url: string, extras: LayerExtras = {}) {
    this.remove(id);
    const tileset = await Cesium.Cesium3DTileset.fromUrl(url);
    this.viewer.scene.primitives.add(tileset);
    this.managed.set(id, { kind: 'primitive', value: tileset });
    if (extras.style) {
      this.styles.set(id, extras.style);
      tileset.style = new Cesium.Cesium3DTileStyle(extras.style);
    }
    this.setCredit(id, extras.attribution);
    return tileset;
  }

  /**
   * Terrain as a layer row, so it can be switched off and on like everything else in Base maps.
   *
   * Cesium draws exactly one terrain, so terrain rows are mutually exclusive: every row keeps its
   * provider loaded, `setVisible(id, true)` makes that one the globe's terrain (the panel switches
   * the other rows off), and switching the active row off puts back what the globe had before any
   * row took over - the configured default terrain, or the smooth ellipsoid.
   *
   * `visible: false` loads the provider without taking over, so a hidden row realised after a
   * visible one at start-up cannot steal the globe.
   */
  async addTerrain(id: string, url: string, extras: LayerExtras = {}, visible = true) {
    this.remove(id);
    const provider = await Cesium.CesiumTerrainProvider.fromUrl(url, { requestVertexNormals: true });
    this.terrainBaseline ??= this.viewer.terrainProvider;
    this.managed.set(id, { kind: 'terrain', value: provider, bounds: extras.bounds, surfaceModel: extras.surfaceModel });
    this.setCredit(id, extras.attribution, false);
    if (visible) this.setVisible(id, true);
    return provider;
  }

  /** Ids of terrain rows other than `id` - what the panel switches off when `id` comes on. */
  otherTerrains(id: string) {
    return [...this.managed].filter(([other, item]) => other !== id && item.kind === 'terrain').map(([other]) => other);
  }

  private setCredit(id: string, text?: string, show = true) {
    const old = this.credits.get(id);
    if (old) this.viewer.creditDisplay.removeStaticCredit(old);
    this.credits.delete(id);
    if (!text) return;
    const credit = new Cesium.Credit(text, true);
    this.credits.set(id, credit);
    if (show) this.viewer.creditDisplay.addStaticCredit(credit);
  }

  async addWfs(id: string, url: string, typeName: string) {
    const geojson = await api.loadWfs(url, typeName);
    return this.addGeoJSON(id, geojson, { clampToGround: true, cluster: false });
  }

  setVisible(id: string, visible: boolean) {
    const item = this.managed.get(id);
    if (!item) return;
    if (item.kind === 'terrain') {
      if (visible) {
        if (this.activeTerrain && this.activeTerrain !== id) this.showCredit(this.activeTerrain, false);
        // A regional terrain goes on top of a global one when there is one; alone it would turn the
        // rest of the world into smooth sea level (see compositeTerrain).
        const world = item.bounds && !isGlobal(item.bounds)
          ? [...this.managed.values()].find(other => other.kind === 'terrain' && isGlobal(other.bounds))
          : undefined;
        this.viewer.terrainProvider = world?.kind === 'terrain' ? compositeTerrain(world.value, item.value, item.bounds!) : item.value;
        this.activeTerrain = id;
        this.onTerrainChanged?.(item.surfaceModel ?? null);
      } else if (this.activeTerrain === id) {
        this.viewer.terrainProvider = this.terrainBaseline ?? new Cesium.EllipsoidTerrainProvider();
        this.activeTerrain = undefined;
        this.onTerrainChanged?.(null);
      }
      this.showCredit(id, visible && this.activeTerrain === id);
      return;
    }
    this.showCredit(id, visible);
    item.value.show = visible;
  }

  private showCredit(id: string, show: boolean) {
    const credit = this.credits.get(id);
    if (!credit) return;
    this.viewer.creditDisplay.removeStaticCredit(credit);
    if (show) this.viewer.creditDisplay.addStaticCredit(credit);
  }

  /** Reads the colour a property currently resolves to, unwrapping ColorMaterialProperty. */
  private static resolveColor(source: unknown, now: Cesium.JulianDate): Cesium.Color | undefined {
    if (!source) return undefined;
    if (source instanceof Cesium.Color) return source;
    if (source instanceof Cesium.ColorMaterialProperty) return source.color?.getValue(now);
    const property = source as Cesium.Property;
    if (typeof property.getValue !== 'function') return undefined;
    const value = property.getValue(now);
    if (value instanceof Cesium.Color) return value;
    return (value as { color?: Cesium.Color } | undefined)?.color;
  }

  /**
   * Scales layer alpha without destroying authored styling.
   *
   * The first time a layer's opacity is touched we snapshot each entity's original colour,
   * so repeated slider movements scale from the original rather than compounding.
   */
  setOpacity(id: string, opacity: number) {
    const item = this.managed.get(id);
    if (!item) return;

    if (item.kind === 'imagery') {
      item.value.alpha = opacity;
      return;
    }

    if (item.kind === 'terrain') return;

    if (item.kind === 'primitive') {
      // A published tileset's colours mean something (buildings: how the height is known), so the
      // slider changes the alpha of each colour instead of replacing the style with plain white.
      const base = this.styles.get(id);
      item.value.style = new Cesium.Cesium3DTileStyle(base
        ? JSON.parse(JSON.stringify(base).replace(/color\('([^']+)'(?:,\s*[\d.]+)?\)/g, `color('$1', ${opacity})`))
        : { color: `color('#ffffff', ${opacity})` });
      return;
    }

    const now = Cesium.JulianDate.now();
    let snapshot = this.originalColors.get(id);
    if (!snapshot) {
      snapshot = new Map();
      this.originalColors.set(id, snapshot);
    }

    // Returns the entity's original colour for this slot, snapshotting it on first use.
    const original = (slot: string, current: unknown): Cesium.Color | undefined => {
      const cached = snapshot.get(slot);
      if (cached) return cached;
      const resolved = LayerManager.resolveColor(current, now);
      if (!resolved) return undefined;
      const clone = Cesium.Color.clone(resolved, new Cesium.Color());
      snapshot.set(slot, clone);
      return clone;
    };

    for (const entity of item.value.entities.values) {
      const { polygon, polyline, point, billboard, label } = entity;

      if (polygon) {
        const fill = original(`${entity.id}:polygon.fill`, polygon.material);
        if (fill) polygon.material = new Cesium.ColorMaterialProperty(fill.withAlpha(fill.alpha * opacity));
        const outline = original(`${entity.id}:polygon.outline`, polygon.outlineColor);
        if (outline) polygon.outlineColor = new Cesium.ConstantProperty(outline.withAlpha(outline.alpha * opacity));
      }

      if (polyline) {
        const stroke = original(`${entity.id}:polyline`, polyline.material);
        if (stroke) polyline.material = new Cesium.ColorMaterialProperty(stroke.withAlpha(stroke.alpha * opacity));
      }

      if (point) {
        const fill = original(`${entity.id}:point`, point.color);
        if (fill) point.color = new Cesium.ConstantProperty(fill.withAlpha(fill.alpha * opacity));
      }

      if (billboard) {
        const tint = original(`${entity.id}:billboard`, billboard.color) ?? Cesium.Color.WHITE;
        billboard.color = new Cesium.ConstantProperty(tint.withAlpha(tint.alpha * opacity));
      }

      if (label) {
        const fill = original(`${entity.id}:label.fill`, label.fillColor);
        if (fill) label.fillColor = new Cesium.ConstantProperty(fill.withAlpha(fill.alpha * opacity));
        const outline = original(`${entity.id}:label.outline`, label.outlineColor);
        if (outline) label.outlineColor = new Cesium.ConstantProperty(outline.withAlpha(outline.alpha * opacity));
      }
    }
  }

  async zoomTo(id: string) {
    const item = this.managed.get(id);
    if (!item) return false;
    if (item.kind === 'terrain') {
      if (!item.bounds) return false;
      const [w, s, e, n] = item.bounds;
      // flyTo, not an awaited zoomTo: an interrupted flight must not leave a caller hanging.
      this.viewer.camera.flyTo({ destination: Cesium.Rectangle.fromDegrees(w, s, e, n) });
      return true;
    }
    return this.viewer.zoomTo(item.value as any);
  }

  remove(id: string) {
    const item = this.managed.get(id);
    if (!item) return;
    if (item.kind === 'imagery') this.viewer.imageryLayers.remove(item.value, true);
    else if (item.kind === 'datasource') this.viewer.dataSources.remove(item.value, true);
    else if (item.kind === 'terrain') this.setVisible(id, false);
    else this.viewer.scene.primitives.remove(item.value);
    this.setCredit(id);
    this.managed.delete(id);
    this.originalColors.delete(id);
    this.styles.delete(id);
  }

  clearOperational() {
    // Saved map sources (`source:`) are the installation's, not the workspace's: they stay.
    [...this.managed.keys()].filter(id => id !== '__base__' && !id.startsWith('source:')).forEach(id => this.remove(id));
  }

  /**
   * `ids` arrive in UI order, where index 0 is the top of the layer list.
   * Cesium renders the LAST imagery layer in its collection on top, so we raise in reverse:
   * the final raiseToTop call must be for ids[0] so that it ends up visually topmost.
   * Non-imagery layers keep their own render collections and are unaffected.
   */
  reorder(ids: string[]) {
    for (let i = ids.length - 1; i >= 0; i--) {
      const item = this.managed.get(ids[i]);
      if (item?.kind === 'imagery') this.viewer.imageryLayers.raiseToTop(item.value);
    }
  }

  has(id: string) { return this.managed.has(id); }
  get(id: string) { return this.managed.get(id); }

  private clusterImage(count: number): string {
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.beginPath(); ctx.arc(32, 32, 27, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(20, 117, 178, .82)'; ctx.fill();
    ctx.strokeStyle = 'white'; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = 'white'; ctx.font = 'bold 18px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(count), 32, 32);
    return canvas.toDataURL();
  }
}
