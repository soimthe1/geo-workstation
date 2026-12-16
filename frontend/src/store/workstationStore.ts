import { create } from 'zustand';
import type {
  BookmarkState, GeocodePlace, LayerState, OverlayState, ScenarioSchema, ScenarioTask, ThemeMode,
  ToolMode, WorkspaceDetail,
} from '@/types/domain';
import type { Observer } from '@/cesium/TerrainGrid';
import { DEFAULT_SIDC, type Sidc } from '@/milstd/sidc';
import { newId } from '@/utils/ids';
import type { CoordinateSystem } from '@/utils/coordinates';

/**
 * Application state that changes at human speed.
 *
 * Per-frame map readouts (mouse position, camera altitude, scale, FPS) deliberately live in
 * `mapReadoutStore` instead — see the comment there. Keeping them out of this store is what
 * stops the whole component tree re-rendering on every pointer move.
 */
export type ActivePanel =
  | 'layers' | 'features' | 'properties' | 'data' | 'models' | 'scenario' | 'analysis'
  | 'symbology' | 'history';

export type ConnectionStatus = 'connected' | 'disconnected' | 'connecting';

/**
 * Re-exported rather than declared, so the list of formats and the code that renders them cannot
 * disagree. `utils/coordinates` owns both.
 */
export type { CoordinateSystem } from '@/utils/coordinates';

/** A completed measurement, kept here so it survives the dialog closing and reopening. */
export interface MeasurementEntry {
  id: string;
  kind: 'distance' | 'area' | 'bearing';
  text: string;
  detail: string;
}

/**
 * A persistent range-and-bearing line.
 *
 * Distinct from a measurement, which answers a question once and is then a label on the map. An
 * R&B line is a standing relationship between two things — a start line and an objective, an
 * observation post and a route — that stays on the display and keeps answering as the picture
 * changes. When an end is anchored to a scenario mover it re-reads during playback.
 */
export interface RangeBearingEntry {
  id: string;
  name: string;
  /** Both ends, as they were authored. An anchored end carries the entity it follows. */
  from: RangeBearingEnd;
  to: RangeBearingEnd;
  /** Last computed readout, kept so the panel can list values without touching Cesium. */
  readout: string;
  visible: boolean;
}

export interface RangeBearingEnd {
  longitude: number;
  latitude: number;
  /** Set when this end follows something on the map rather than staying where it was put. */
  entityId?: string | null;
  label: string;
}

/** How the map grid is drawn, if at all. */
export type GraticuleMode = 'off' | 'latlon' | 'mgrs';

/**
 * A named piece of ground the plan is measured against.
 *
 * Deliberately just a *name attached to a drawing*. The ring is read back off the shape every time
 * events are recomputed, so reshaping the polygon moves the area and deleting it removes it — all
 * of which the drawing tools, the editor, the undo stack and workspace saving already handle. A
 * copied-out ring would have gone stale the first time anybody dragged a corner.
 */
export interface WatchAreaState {
  /** The drawn shape this is a name for. */
  featureId: string;
  name: string;
}

/**
 * The patch of ground the Analysis panel's area tools work on, and the observers looking at it.
 *
 * Held here rather than in the panel so that glancing at another right-panel tab does not throw
 * away a carefully placed set of observation posts and a sampled terrain grid.
 */
export interface TerrainWorkspaceState {
  centre: { longitude: number; latitude: number } | null;
  radiusKm: number;
  resolution: number;
  observers: Observer[];
  /** Height applied to the next observer placed. */
  observerHeight: number;
  /** Height of whatever is being looked for, in metres. */
  targetHeight: number;
}

/** What the symbology panel is currently building. Kept here so it survives a panel switch. */
export interface SymbologyState {
  sidc: Sidc;
  /** The chain of function-id prefixes chosen in the cascading dropdowns. */
  functionPath: string[];
  designation: string;
  /**
   * How large a symbol is drawn on the map, in pixels.
   *
   * The artwork is 128 px square, which is its authoring resolution rather than a display size —
   * drawing it at 1:1 produced symbols that swamped the map. Tactical symbols mark a position, so
   * this is a fixed screen size that does not change with zoom.
   */
  symbolSize: number;
}

/** Offered sizes. Medium is the default and is what most tactical displays use. */
export const SYMBOL_SIZES = [
  { label: 'Small', pixels: 32 },
  { label: 'Medium', pixels: 44 },
  { label: 'Large', pixels: 64 },
] as const;

export interface ToastMessage {
  type: 'info' | 'success' | 'error';
  message: string;
}

interface WorkstationState {
  theme: ThemeMode;
  activePanel: ActivePanel;
  rightPanelOpen: boolean;
  dialogs: Record<string, boolean>;
  workspaceId: string | null;
  workspaceName: string;
  layers: LayerState[];
  overlays: OverlayState[];
  bookmarks: BookmarkState[];
  selectedFeatureId: string | null;
  selectedLayerId: string | null;
  selectedModelId: string | null;
  coordinateSystem: CoordinateSystem;
  connectionStatus: ConnectionStatus;
  /** Bundled datasets (data/bundled) that have a Base-maps row but whose files are absent. */
  bundledMissing: string[];
  /** The exclusive canvas interaction mode. Owned here, enforced by ToolController. */
  toolMode: ToolMode;
  /** Short label describing what the active tool expects the user to do next. */
  toolHint: string | null;
  timelineVisible: boolean;
  currentScenario: ScenarioSchema | null;
  scenarioCzml: any[];
  scenarioPlaying: boolean;
  scenarioSpeed: number;
  /**
   * A task-list change requested from outside the Scenario Studio — today, by dragging a bar on
   * the mission timeline.
   *
   * The studio owns the scenario being edited in its own state, and the timeline lives elsewhere
   * in the shell. Rather than hoisting the whole editor into the store (a large change with a lot
   * of surface), a drag posts its result here and the studio applies it. `nonce` makes two
   * identical drags distinguishable, so dragging a bar back to where it was still triggers a
   * recompile.
   */
  scenarioEdit: { entityId: string; tasks: ScenarioTask[]; summary: string; nonce: number } | null;
  toast: ToastMessage | null;
  measurements: MeasurementEntry[];
  rangeBearings: RangeBearingEntry[];
  graticule: GraticuleMode;
  /** Whether the scratch sheet is over the map. Nothing drawn on it is ever saved. */
  sketching: boolean;
  watchAreas: WatchAreaState[];
  /** How much of a mover's history the map draws behind it, in minutes. 0 is off. */
  breadcrumbMinutes: number;
  /**
   * Places found through the geocoder this session.
   *
   * Two jobs. It is the recent list in the search box, and it is what teaches the AI scenario
   * panel that a name the operator has used exists — `scenarioContext` sends it alongside the
   * static gazetteer, so "move ALPHA to the Matterhorn" refers to somewhere the model has been told
   * about rather than somewhere it has to invent.
   */
  recentPlaces: GeocodePlace[];
  terrainWorkspace: TerrainWorkspaceState;
  symbology: SymbologyState;

  setTheme: (theme: ThemeMode) => void;
  setActivePanel: (panel: ActivePanel) => void;
  setRightPanelOpen: (open: boolean) => void;
  openDialog: (name: string) => void;
  closeDialog: (name: string) => void;
  setCoordinateSystem: (value: CoordinateSystem) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  setBundledMissing: (names: string[]) => void;
  /** Layer rows that are listed but still being put on the globe (start-up loads them one by one). */
  loadingLayers: string[];
  setLayerLoading: (id: string, loading: boolean) => void;
  /** True from launch until the base maps are connected and the first view's tiles are in. Once. */
  baseMapsLoading: boolean;
  setBaseMapsLoading: (loading: boolean) => void;
  setToolMode: (mode: ToolMode, hint?: string | null) => void;
  setLayers: (layers: LayerState[]) => void;
  addLayer: (layer: LayerState) => void;
  updateLayer: (id: string, patch: Partial<LayerState>) => void;
  removeLayer: (id: string) => void;
  reorderLayers: (ids: string[]) => void;
  setOverlays: (overlays: OverlayState[]) => void;
  addOverlay: (name: string) => string;
  setBookmarks: (bookmarks: BookmarkState[]) => void;
  addBookmark: (bookmark: BookmarkState) => void;
  removeBookmark: (id: string) => void;
  setSelectedFeatureId: (id: string | null) => void;
  setSelectedLayerId: (id: string | null) => void;
  setSelectedModelId: (id: string | null) => void;
  setScenario: (scenario: ScenarioSchema | null, czml?: any[]) => void;
  setScenarioPlaying: (playing: boolean) => void;
  requestScenarioEdit: (entityId: string, tasks: ScenarioTask[], summary: string) => void;
  clearScenarioEdit: () => void;
  setScenarioSpeed: (speed: number) => void;
  setTimelineVisible: (visible: boolean) => void;
  setToast: (toast: ToastMessage | null) => void;
  addMeasurement: (entry: MeasurementEntry) => void;
  removeMeasurement: (id: string) => void;
  clearMeasurements: () => void;
  addRangeBearing: (entry: RangeBearingEntry) => void;
  updateRangeBearing: (id: string, patch: Partial<RangeBearingEntry>) => void;
  removeRangeBearing: (id: string) => void;
  clearRangeBearings: () => void;
  setGraticule: (mode: GraticuleMode) => void;
  setSketching: (sketching: boolean) => void;
  addWatchArea: (area: WatchAreaState) => void;
  renameWatchArea: (featureId: string, name: string) => void;
  removeWatchArea: (featureId: string) => void;
  setBreadcrumbMinutes: (minutes: number) => void;
  rememberPlace: (place: GeocodePlace) => void;
  patchTerrainWorkspace: (patch: Partial<TerrainWorkspaceState>) => void;
  patchSymbology: (patch: Partial<SymbologyState>) => void;
  loadWorkspace: (workspace: WorkspaceDetail) => void;
  newWorkspace: () => void;
  setWorkspaceIdentity: (id: string | null, name: string) => void;
}

/** Rows backed by saved map sources (ids `source:<id>`, see cesium/mapSources.ts). */
const baseMapRows = (layers: LayerState[]) => layers.filter(l => String(l.id).startsWith('source:'));
const withBaseMaps = (overlays: OverlayState[]) =>
  overlays.some(o => o.id === 'basemaps') ? overlays : [defaultOverlays[0], ...overlays];

const defaultOverlays: OverlayState[] = [
  // The installation's own sources, loaded at startup and stored on the server. Listed first
  // because they are underneath everything else on the globe.
  { id: 'basemaps', name: 'Base maps', visible: true, sort_order: -1 },
  { id: 'operational', name: 'Operational Layers', visible: true, sort_order: 0 },
  { id: 'scenario', name: 'Scenario', visible: true, sort_order: 1 },
  { id: 'drawings', name: 'User Drawings', visible: true, sort_order: 2 },
];

export const useWorkstationStore = create<WorkstationState>((set, get) => ({
  theme: 'dark', activePanel: 'layers', rightPanelOpen: true, dialogs: {},
  workspaceId: null, workspaceName: 'Untitled Workspace', layers: [], overlays: defaultOverlays, bookmarks: [],
  selectedFeatureId: null, selectedLayerId: null, selectedModelId: null,
  coordinateSystem: 'WGS84', connectionStatus: 'connecting', bundledMissing: [], loadingLayers: [], baseMapsLoading: true,
  toolMode: 'navigate', toolHint: null,
  timelineVisible: false, currentScenario: null, scenarioCzml: [], scenarioPlaying: false, scenarioSpeed: 1,
  scenarioEdit: null,
  toast: null, measurements: [], rangeBearings: [], graticule: 'off', recentPlaces: [],
  watchAreas: [], breadcrumbMinutes: 0, sketching: false,
  terrainWorkspace: {
    centre: null, radiusKm: 6, resolution: 96, observers: [], observerHeight: 2, targetHeight: 2,
  },
  symbology: { sidc: DEFAULT_SIDC, functionPath: [], designation: '', symbolSize: 44 },

  setTheme: theme => set({ theme }),
  setActivePanel: activePanel => set({ activePanel, rightPanelOpen: true }),
  setRightPanelOpen: rightPanelOpen => set({ rightPanelOpen }),
  openDialog: name => set(s => ({ dialogs: { ...s.dialogs, [name]: true } })),
  closeDialog: name => set(s => ({ dialogs: { ...s.dialogs, [name]: false } })),
  setCoordinateSystem: coordinateSystem => set({ coordinateSystem }),
  setBundledMissing: bundledMissing => set({ bundledMissing }),
  setBaseMapsLoading: baseMapsLoading => set({ baseMapsLoading }),
  setLayerLoading: (id, loading) => set(s => ({
    loadingLayers: loading ? [...new Set([...s.loadingLayers, id])] : s.loadingLayers.filter(x => x !== id),
  })),
  setConnectionStatus: connectionStatus =>
    set(s => (s.connectionStatus === connectionStatus ? s : { connectionStatus })),
  setToolMode: (toolMode, toolHint = null) =>
    set(s => (s.toolMode === toolMode && s.toolHint === toolHint ? s : { toolMode, toolHint })),
  setLayers: layers => set({ layers }),
  addLayer: layer => set(s => ({ layers: [...s.layers, layer] })),
  updateLayer: (id, patch) => set(s => ({ layers: s.layers.map(layer => (layer.id === id ? { ...layer, ...patch } : layer)) })),
  removeLayer: id => set(s => ({
    layers: s.layers.filter(layer => layer.id !== id),
    selectedLayerId: s.selectedLayerId === id ? null : s.selectedLayerId,
  })),
  reorderLayers: ids => set(s => ({
    layers: ids
      .map((id, index) => {
        const layer = s.layers.find(l => l.id === id);
        return layer ? { ...layer, sort_order: index } : null;
      })
      .filter((layer): layer is LayerState => layer !== null),
  })),
  setOverlays: overlays => set({ overlays }),
  addOverlay: name => {
    const id = newId('overlay');
    set(s => ({ overlays: [...s.overlays, { id, name, visible: true, sort_order: s.overlays.length }] }));
    return id;
  },
  setBookmarks: bookmarks => set({ bookmarks }),
  addBookmark: bookmark => set(s => ({ bookmarks: [...s.bookmarks, bookmark] })),
  removeBookmark: id => set(s => ({ bookmarks: s.bookmarks.filter(b => b.id !== id) })),
  setSelectedFeatureId: selectedFeatureId =>
    set(s => (s.selectedFeatureId === selectedFeatureId ? s : { selectedFeatureId })),
  setSelectedLayerId: selectedLayerId => set({ selectedLayerId }),
  setSelectedModelId: selectedModelId => set({ selectedModelId }),
  setScenario: (currentScenario, czml = []) =>
    set({ currentScenario, scenarioCzml: czml, timelineVisible: Boolean(currentScenario) }),
  setScenarioPlaying: scenarioPlaying => set({ scenarioPlaying }),
  requestScenarioEdit: (entityId, tasks, summary) =>
    set({ scenarioEdit: { entityId, tasks, summary, nonce: Date.now() + Math.random() } }),
  clearScenarioEdit: () => set({ scenarioEdit: null }),
  setScenarioSpeed: scenarioSpeed => set({ scenarioSpeed }),
  setTimelineVisible: timelineVisible => set({ timelineVisible }),
  setToast: toast => set({ toast }),
  addMeasurement: entry => set(s => ({ measurements: [entry, ...s.measurements].slice(0, 25) })),
  removeMeasurement: id => set(s => ({ measurements: s.measurements.filter(m => m.id !== id) })),
  clearMeasurements: () => set({ measurements: [] }),
  addRangeBearing: entry => set(s => ({ rangeBearings: [entry, ...s.rangeBearings].slice(0, 50) })),
  updateRangeBearing: (id, patch) => set(s => ({
    rangeBearings: s.rangeBearings.map(line => (line.id === id ? { ...line, ...patch } : line)),
  })),
  removeRangeBearing: id => set(s => ({ rangeBearings: s.rangeBearings.filter(l => l.id !== id) })),
  clearRangeBearings: () => set({ rangeBearings: [] }),
  setGraticule: graticule => set(s => (s.graticule === graticule ? s : { graticule })),
  setSketching: sketching => set({ sketching }),
  // Keyed by the drawing, because that is the identity: naming the same shape twice is a rename.
  addWatchArea: area => set(s => ({
    watchAreas: [...s.watchAreas.filter(a => a.featureId !== area.featureId), area],
  })),
  renameWatchArea: (featureId, name) => set(s => ({
    watchAreas: s.watchAreas.map(a => (a.featureId === featureId ? { ...a, name } : a)),
  })),
  removeWatchArea: featureId => set(s => ({
    watchAreas: s.watchAreas.filter(a => a.featureId !== featureId),
  })),
  setBreadcrumbMinutes: breadcrumbMinutes => set({ breadcrumbMinutes }),
  /**
   * Keeps the most recent place found, newest first and without duplicates.
   *
   * Capped because this is sent to the language model as context. An unbounded list would grow
   * until it crowded out the symbols and models that make a scenario prompt work at all.
   */
  rememberPlace: place => set(s => ({
    recentPlaces: [place, ...s.recentPlaces.filter(p => p.id !== place.id)].slice(0, 30),
  })),
  patchTerrainWorkspace: patch =>
    set(s => ({ terrainWorkspace: { ...s.terrainWorkspace, ...patch } })),
  patchSymbology: patch => set(s => ({ symbology: { ...s.symbology, ...patch } })),
  loadWorkspace: workspace => set({
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    // Saved map sources belong to the installation, not the workspace: opening a workspace used to
    // drop their rows (and clearOperational took them off the globe), so the terrain and imagery
    // vanished until a reload. A workspace saved with them keeps its own copy out of the way.
    layers: [...baseMapRows(get().layers), ...(workspace.layers || []).filter(l => !String(l.id).startsWith('source:'))],
    overlays: withBaseMaps(workspace.overlays?.length ? workspace.overlays : defaultOverlays),
    bookmarks: workspace.bookmarks || [],
    coordinateSystem: workspace.settings?.coordinateSystem || 'WGS84',
    theme: workspace.settings?.theme || get().theme,
    timelineVisible: Boolean(workspace.settings?.timelineVisible),
  }),
  newWorkspace: () => set({
    workspaceId: null, workspaceName: 'Untitled Workspace', layers: baseMapRows(get().layers), overlays: defaultOverlays, bookmarks: [],
    selectedFeatureId: null, selectedLayerId: null, currentScenario: null, scenarioCzml: [], timelineVisible: false,
    toolMode: 'navigate', toolHint: null,
    // Range and bearing lines belong to the picture being worked on, so they go with it. Recently
    // found places deliberately do not: they are what the operator has looked up in this session,
    // and losing them on File → New would mean typing the same name again.
    rangeBearings: [], watchAreas: [],
    terrainWorkspace: {
      centre: null, radiusKm: 6, resolution: 96, observers: [], observerHeight: 2, targetHeight: 2,
    },
    symbology: { sidc: DEFAULT_SIDC, functionPath: [], designation: '', symbolSize: 44 },
  }),
  setWorkspaceIdentity: (workspaceId, workspaceName) => set({ workspaceId, workspaceName }),
}));
