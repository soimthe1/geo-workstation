import * as Cesium from 'cesium';
import { runtimeConfig } from '@/config/runtime';
import { useWorkstationStore } from '@/store/workstationStore';
import { createFrameCoalescer, useMapReadoutStore } from '@/store/mapReadoutStore';
import type { MapCommand, ModelAsset, ToolMode } from '@/types/domain';
import { CameraManager } from './CameraManager';
import { DrawingManager } from './DrawingManager';
import { FeatureManager } from './FeatureManager';
import { HeatmapManager } from './HeatmapManager';
import { LayerManager } from './LayerManager';
import { ModelManager } from './ModelManager';
import { ScenarioManager } from './ScenarioManager';
import { SelectionManager } from './SelectionManager';
import { TerrainManager } from './TerrainManager';
import { TimelineManager } from './TimelineManager';
import { PersistenceManager } from './PersistenceManager';
import { EditManager } from './EditManager';
import { ToolController } from './ToolController';
import { GraticuleManager } from './GraticuleManager';
import { ImageOverlayManager } from './ImageOverlayManager';
import { TrackHistory } from './TrackHistory';
import { WatchAreaManager } from './WatchAreaManager';
import { addFallbackBaseMap } from './mapSources';
import { RangeBearingManager } from './RangeBearingManager';
import { MeasurementManager } from './MeasurementManager';
import { TerrainAnalysis } from './TerrainAnalysis';
import { SymbolManager } from './SymbolManager';
import { SymbolPackage, composeSymbol } from '@/milstd/SymbolPackage';
import { HistoryManager } from './HistoryManager';
import { GeometryActions } from './GeometryActions';

/** localStorage key for the default base map's visibility, set from the Layers panel. */
export const BASE_MAP_KEY = 'geoworkstation.baseMap';

/** Metres-per-pixel to the denominator of a 1:N map scale, assuming 96 DPI. */
const PIXELS_PER_METRE_AT_96DPI = 3779.527559;

export class CesiumManager {
  static instance: CesiumManager | null = null;
  readonly viewer: Cesium.Viewer;
  readonly camera: CameraManager;
  readonly layers: LayerManager;
  readonly drawings: DrawingManager;
  readonly features: FeatureManager;
  readonly terrain: TerrainManager;
  readonly models: ModelManager;
  readonly scenario: ScenarioManager;
  readonly timeline: TimelineManager;
  readonly heatmap: HeatmapManager;
  readonly measurement: MeasurementManager;
  /** Persistent range-and-bearing lines, which outlive a measurement and can follow a mover. */
  readonly rangeBearing: RangeBearingManager;
  /** The lat/lon or MGRS grid drawn over the map. Off until asked for. */
  readonly graticule: GraticuleManager;
  /** Named ground the plan is measured against; the ring is read back off the drawn shape. */
  readonly watchAreas: WatchAreaManager;
  /** The ground-clamped trail a mover leaves behind it, which a CZML path cannot provide. */
  readonly tracks: TrackHistory;
  /** Scanned maps and photographs draped on the terrain. */
  readonly overlays: ImageOverlayManager;
  readonly analysis: TerrainAnalysis;
  readonly symbols: SymbolManager;
  readonly selection: SelectionManager;
  readonly persistence: PersistenceManager;
  readonly editor: EditManager;
  /** Single owner of canvas input; see ToolController for why there is exactly one. */
  readonly tools: ToolController;
  /** One undo stack covering create, delete, move and reshape. */
  readonly history: HistoryManager;
  readonly geometry: GeometryActions;

  private fpsFrames = 0;
  private fpsStarted = performance.now();
  private readonly scheduleCameraReadout: ReturnType<typeof createFrameCoalescer<{ altitude: number; scale: number }>>;
  private readonly disposers: Array<() => void> = [];

  private constructor(container: HTMLElement) {
    if (runtimeConfig.cesiumIonToken) Cesium.Ion.defaultAccessToken = runtimeConfig.cesiumIonToken;
    this.viewer = new Cesium.Viewer(container, {
      baseLayerPicker: false,
      baseLayer: false,
      animation: false,
      timeline: false,
      fullscreenButton: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      infoBox: false,
      selectionIndicator: false,
      shouldAnimate: false,
      // The application owns the clock. Left on, Cesium hands the clock — start, stop, range and
      // playback multiplier — to whichever time-aware data source was added last, so loading a
      // scenario silently changed the playback speed out from under the transport controls.
      automaticallyTrackDataSourceClocks: false,
    });
    this.viewer.scene.globe.depthTestAgainstTerrain = true;
    this.viewer.scene.fog.enabled = true;
    this.viewer.scene.screenSpaceCameraController.enableCollisionDetection = true;

    this.camera = new CameraManager(this.viewer);
    this.layers = new LayerManager(this.viewer);
    this.drawings = new DrawingManager(this.viewer);
    this.features = new FeatureManager(this.viewer);
    this.terrain = new TerrainManager(this.viewer);
    // A terrain row in Base maps knows whether it is a surface model; Analysis reads it from here.
    this.layers.onTerrainChanged = surfaceModel => { this.terrain.surfaceModel = surfaceModel; };    this.models = new ModelManager(this.viewer);
    this.scenario = new ScenarioManager(this.viewer);
    this.timeline = new TimelineManager(this.viewer);
    this.heatmap = new HeatmapManager(this.viewer);
    this.measurement = new MeasurementManager(this.viewer, this.drawings);
    this.rangeBearing = new RangeBearingManager(this.viewer);
    this.graticule = new GraticuleManager(this.viewer);
    this.watchAreas = new WatchAreaManager(this.viewer);
    this.tracks = new TrackHistory(this.viewer);
    this.overlays = new ImageOverlayManager(this.viewer);
    this.analysis = new TerrainAnalysis(this.viewer);
    this.symbols = new SymbolManager(this.viewer);
    this.persistence = new PersistenceManager(this.viewer);
    this.editor = new EditManager(this.viewer);
    this.selection = new SelectionManager(
      this.viewer,
      entity => useWorkstationStore.getState().setSelectedFeatureId(entity?.id ?? null),
    );

    this.history = new HistoryManager();
    this.geometry = new GeometryActions(this.viewer, this.history, this.selection, this.editor);

    // Every geometry mutation reports itself so a single stack can reverse it.
    this.drawings.onCreate = (entity, extras) => {
      this.geometry.recordCreate(entity, extras);
      // Select what was just drawn. Besides matching what every drawing tool does, this avoids
      // a real gap: Cesium compiles a ground-clamped shape's primitive asynchronously, so for a
      // moment after finishing, the new shape cannot be picked and clicking it does nothing.
      this.selection.select(entity);
    };
    this.editor.onCommit = (entity, before, after) => this.geometry.recordEdit(entity, before, after);

    // Dragging a symbol or a placed model moves it directly. A model also carries a stored
    // placement that the Properties panel edits, so that has to follow the entity or the next
    // property change would snap the model back to where it was dropped.
    this.selection.onMoved = entity => {
      const now = Cesium.JulianDate.now();
      const kind = entity.properties?.kind?.getValue(now);
      const position = entity.position?.getValue(now);
      if (kind !== 'model' || !position) return;
      const carto = Cesium.Cartographic.fromCartesian(position);
      this.models.update(String(entity.id), {
        longitude: Cesium.Math.toDegrees(carto.longitude),
        latitude: Cesium.Math.toDegrees(carto.latitude),
      });
    };

    this.tools = new ToolController(this.viewer);
    this.tools.register(this.selection);
    this.tools.register(this.drawings);
    this.tools.register(this.editor);
    this.tools.observeMode((mode, hint) => useWorkstationStore.getState().setToolMode(mode, hint));
    this.tools.bindShortcuts({
      delete: () => { if (this.deleteSelected()) useWorkstationStore.getState().setToast({ type: 'info', message: 'Deleted. Ctrl+Z to undo.' }); },
      undo: () => { const label = this.undo(); if (label) useWorkstationStore.getState().setToast({ type: 'info', message: `Undo: ${label}` }); },
      redo: () => { const label = this.redo(); if (label) useWorkstationStore.getState().setToast({ type: 'info', message: `Redo: ${label}` }); },
    });

    this.scheduleCameraReadout = createFrameCoalescer<{ altitude: number; scale: number }>(
      ({ altitude, scale }) => useMapReadoutStore.getState().setCameraView(altitude, scale),
    );

    this.installObservers();
  }

  static async create(container: HTMLElement) {
    if (CesiumManager.instance) return CesiumManager.instance;
    const manager = new CesiumManager(container);
    CesiumManager.instance = manager;
    await manager.configureDefaults();
    manager.camera.home();

    // Handles for the browser console and the end-to-end harness. Stripped from an ordinary
    // production build by the bundler's dead-code elimination.
    // Test hooks: always in development; in a production build only when built with
    // VITE_TEST_HOOKS=1 (the browser suites run against a real image that way).
    if (import.meta.env.DEV || import.meta.env.VITE_TEST_HOOKS === '1') {
      (window as unknown as Record<string, unknown>).__cesium = manager;
      (window as unknown as Record<string, unknown>).Cesium = Cesium;
      (window as unknown as Record<string, unknown>).__store = useWorkstationStore;
      // The application's own symbology instance. A test that reaches it with a dynamic import
      // gets a second copy of the module under Vite's dev server — different static state, so it
      // would be asserting about a package the application never loaded.
      (window as unknown as Record<string, unknown>).__milstd = { SymbolPackage, composeSymbol };
      // Modules the suites call directly. They used `import('/src/...')`, which only the dev
      // server can answer; a built image has no /src, so those suites could not run against it.
      (window as unknown as Record<string, unknown>).__modules = {
        scenarioContext: () => import('../components/scenario/scenarioContext'),
        workspace: () => import('../hooks/useWorkspace'),
      };
    }

    return manager;
  }

  /** Switches the exclusive canvas interaction mode. */
  setToolMode(mode: ToolMode) {
    this.tools.setMode(mode);
  }

  /** Deletes whatever is selected. Returns false when nothing was selected. */
  deleteSelected(): boolean {
    const id = this.selection.selectedEntityId;
    if (!id) return false;
    return this.geometry.remove(id);
  }

  /** Puts the selected feature into vertex-editing mode. */
  editSelected(): boolean {
    const id = this.selection.selectedEntityId;
    if (!id) return false;
    const entity = this.viewer.entities.getById(id);
    if (!entity) return false;
    this.editor.enable(entity);
    return true;
  }

  undo() {
    const label = this.history.undo();
    this.selection.refresh();
    return label;
  }

  redo() {
    const label = this.history.redo();
    this.selection.refresh();
    return label;
  }

  /**
   * Arms a one-shot globe click and resolves with the clicked position.
   * Resolves `null` if the user presses Escape or switches tools.
   */
  pickPoint(hint: string) {
    return this.tools.pickPointOnce(hint);
  }

  /**
   * As `pickPoint`, but also reports what was clicked on.
   *
   * Used where a tool can attach to a moving thing rather than to a patch of ground — a
   * range-and-bearing line anchored to a scenario mover follows it through playback.
   */
  pickFeature(hint: string) {
    return this.tools.captureOnce(hint);
  }

  /**
   * The imagery and terrain the globe starts with.
   *
   * The order matters, and it changed: this used to reach for `tile.openstreetmap.org` whenever
   * offline mode was not explicitly configured, which on an air-gapped machine means every tile
   * request fails and the operator is looking at a blue sphere with a console full of network
   * errors. Nothing in the interface said why.
   *
   * Now the last resort is imagery that ships with Cesium itself, so there is *always* a map. It
   * is deliberately low resolution — recognisable continents, obviously a placeholder as soon as
   * you zoom — which is the right impression for "no source is configured yet".
   */
  private async configureDefaults() {
    // The floor under everything: imagery shipped inside Cesium, always present, always at the
    // bottom. It used to be added only when the configured base map *failed to start* - but OSM on
    // an air-gapped machine starts fine and then gets no tiles, and a hidden base map with no
    // imagery pack installed left nothing at all: a blank blue sphere either way. Whatever is
    // missing, switched off or unreachable, the world is still on screen underneath.
    await addFallbackBaseMap(this.viewer);
    try {
      if (runtimeConfig.mapMode === 'offline' && runtimeConfig.localTmsUrl) {
        await this.layers.addImagery('__base__', { id: '__base__', name: 'Internal Base Map', type: 'xyz', url: runtimeConfig.localTmsUrl });
      } else if (runtimeConfig.mapMode === 'offline') {
        // Offline and nothing configured: the floor above is the base map. Adding it again here
        // stacked a second copy of the same imagery.
      } else {
        await this.layers.addImagery('__base__', { id: '__base__', name: 'OpenStreetMap', type: 'osm', url: runtimeConfig.osmUrl });
      }
      // Switched off in the Layers panel, e.g. to see Blue Marble or a scanned map without OSM
      // underneath. A per-browser preference: storage can be blocked, and then the map simply shows.
      try { if (localStorage.getItem(BASE_MAP_KEY) === 'off') this.layers.setVisible('__base__', false); } catch { /* storage unavailable */ }
    } catch (error) {
      // Not a toast. A base map that could not load is a state the operator needs to *see*, and
      // the bundled imagery underneath shows them where they are while the panel explains the rest.
      console.warn('[cesium] configured base imagery failed; the bundled imagery remains:', error);
    }

    try {
      if (runtimeConfig.mapMode === 'offline' && runtimeConfig.localTerrainUrl) {
        await this.terrain.setTerrain({ type: 'url', url: runtimeConfig.localTerrainUrl });
      } else if (runtimeConfig.defaultTerrainProvider === 'cesium' && runtimeConfig.cesiumIonToken) {
        await this.terrain.setTerrain({ type: 'cesium-ion', token: runtimeConfig.cesiumIonToken });
      } else {
        await this.terrain.setTerrain({ type: 'ellipsoid' });
      }
    } catch {
      await this.terrain.setTerrain({ type: 'ellipsoid' });
      useWorkstationStore.getState().setToast({ type: 'info', message: 'Terrain provider unavailable; using ellipsoid terrain.' });
    }
  }

  private installObservers() {
    // Mouse position readout is published by ToolController, which already picks once per frame.
    const onCameraChanged = () => {
      const height = this.viewer.camera.positionCartographic.height;
      const canvas = this.viewer.scene.canvas;
      const fov = (this.viewer.camera.frustum as Cesium.PerspectiveFrustum).fovy || Cesium.Math.toRadians(60);
      const metersPerPixel = (2 * height * Math.tan(fov / 2)) / Math.max(canvas.clientHeight, 1);
      this.scheduleCameraReadout({ altitude: height, scale: metersPerPixel * PIXELS_PER_METRE_AT_96DPI });
    };
    this.viewer.camera.changed.addEventListener(onCameraChanged);
    this.disposers.push(() => this.viewer.camera.changed.removeEventListener(onCameraChanged));


    const onPostRender = () => {
      this.fpsFrames += 1;
      const now = performance.now();
      if (now - this.fpsStarted > 1000) {
        useMapReadoutStore.getState().setFps(Math.round((this.fpsFrames * 1000) / (now - this.fpsStarted)));
        this.fpsFrames = 0;
        this.fpsStarted = now;
      }
    };
    this.viewer.scene.postRender.addEventListener(onPostRender);
    this.disposers.push(() => this.viewer.scene.postRender.removeEventListener(onPostRender));
  }

  async applyCommand(command: MapCommand, models: ModelAsset[] = []) {
    const p = command.payload || {};
    switch (command.action) {
      case 'flyTo': return this.camera.flyTo(p.longitude, p.latitude, p.altitude, p.heading, p.pitch);
      case 'setSceneMode': return this.camera.setSceneMode(p.mode);
      case 'setLayerVisibility': this.layers.setVisible(p.layer_id || p.layerId, Boolean(p.visible)); return;
      case 'removeFeature': this.features.remove(p.id || p.featureId); return;
      case 'selectFeature': this.selection.selectById(p.id || p.featureId); return;
      case 'placeModel': {
        const asset = models.find(m => m.id === p.model_id || m.id === p.modelId);
        if (!asset) throw new Error(`Model not found: ${p.model_id || p.modelId}`);
        return this.models.place(asset, {
          id: p.id || `external-model-${Date.now()}`, modelId: asset.id,
          longitude: p.longitude, latitude: p.latitude, altitude: p.altitude || 0,
          heading: p.heading || 0, pitch: p.pitch || 0, roll: p.roll || 0, scale: p.scale || asset.default_scale,
        });
      }
      case 'addFeature': {
        if (p.geojson) return this.layers.addGeoJSON(p.id || `external-${Date.now()}`, p.geojson);
        return;
      }
      case 'loadScenario': return this.scenario.load(p.czml);
      case 'playScenario': this.scenario.play(); return;
      case 'pauseScenario': this.scenario.pause(); return;
      default: return;
    }
  }

  destroy() {
    for (const dispose of this.disposers) dispose();
    this.disposers.length = 0;
    this.scheduleCameraReadout.cancel();
    this.tools.destroy();
    this.measurement.destroy();
    this.rangeBearing.destroy();
    this.graticule.destroy();
    this.watchAreas.destroy();
    this.tracks.destroy();
    this.overlays.destroy();
    this.drawings.destroy();
    this.editor.destroy();
    this.selection.destroy();
    useMapReadoutStore.getState().reset();
    this.viewer.destroy();
    CesiumManager.instance = null;
  }
}
