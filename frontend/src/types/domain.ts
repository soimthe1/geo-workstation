export type ThemeMode = 'dark' | 'light';

/**
 * The exclusive interaction mode of the map canvas.
 *
 * Exactly one mode is active at a time and `ToolController` routes canvas input to it,
 * which is what stops (for example) a drawing click from also changing the selection.
 */
export type ToolMode =
  | 'navigate'
  | 'select'
  | 'identify'
  | 'draw'
  | 'edit'
  | 'measure'
  | 'pickPoint';

export type SceneModeName = '2D' | '3D';
export type LayerType = 'osm' | 'xyz' | 'tms' | 'wms' | 'wmts' | 'wfs' | 'geojson' | 'kml' | 'czml' | '3dtiles' | 'model' | 'heatmap' | 'drawing';

export interface CameraState {
  longitude: number;
  latitude: number;
  altitude: number;
  heading: number;
  pitch: number;
  roll: number;
  scene_mode: SceneModeName;
}

export interface OverlayState {
  id: string;
  name: string;
  visible: boolean;
  sort_order: number;
  metadata?: Record<string, unknown>;
}

export interface LayerState {
  id: string;
  name: string;
  layer_type: LayerType | string;
  overlay_id?: string | null;
  visible: boolean;
  opacity: number;
  sort_order: number;
  config: Record<string, any>;
  metadata?: Record<string, unknown>;
}

export interface BookmarkState extends CameraState {
  id: string;
  name: string;
  active_layers?: string[];
}

export interface ModelAsset {
  id: string;
  name: string;
  category: string;
  description?: string | null;
  file_url: string;
  thumbnail?: string | null;
  default_scale: number;
  bounding_radius?: number | null;
  dimensions: Record<string, number>;
  tags: string[];
  orientation_defaults: Record<string, number>;
  favorite: boolean;
}

export interface Waypoint {
  longitude: number;
  latitude: number;
  altitude: number;
  arrival_time: string;
  departure_time?: string | null;
  speed?: number | null;
  metadata?: Record<string, unknown>;
}

/** Somewhere a task refers to: a coordinate, a place name, or both. */
export interface TaskPoint {
  longitude?: number | null;
  latitude?: number | null;
  altitude?: number;
  place?: string | null;
}

/**
 * One authored intention.
 *
 * Tasks are what a person or a model writes; waypoints are what the globe plays back. The server
 * compiles the first into the second, so nothing here contains a derived coordinate or a computed
 * timestamp — which is precisely why a language model can be trusted to produce it.
 */
export type ScenarioTask =
  | { type: 'start_at'; at: TaskPoint; time?: string | null }
  | { type: 'move_to'; to: TaskPoint; arrive_by?: string | null; speed_kph?: number | null }
  | { type: 'hold'; minutes: number }
  | { type: 'orbit'; centre: TaskPoint; radius_m: number; minutes: number;
      altitude?: number | null; clockwise?: boolean }
  | { type: 'patrol'; between: TaskPoint[]; laps?: number; speed_kph?: number | null;
      minutes?: number | null };

export type ScenarioSide = 'blue' | 'red' | 'green' | 'neutral' | 'unknown';

/** What the compiler had to say about one task. */
export interface ScenarioDiagnostic {
  entity: string;
  task_index: number;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

export interface ScenarioEntity {
  id: string;
  name: string;
  model_id?: string | null;
  model_url?: string | null;
  symbol?: string | null;
  start_time?: string | null;
  side?: ScenarioSide;
  group?: string | null;
  asset_type?: string | null;
  tasks?: ScenarioTask[];
  waypoints: Waypoint[];
  orientation_mode: 'velocity' | 'fixed' | 'none';
  path_settings: Record<string, any>;
}

export interface ScenarioSchema {
  id?: string | null;
  workspace_id?: string | null;
  name: string;
  description?: string | null;
  start_time: string;
  end_time: string;
  entities: ScenarioEntity[];
  metadata: Record<string, any>;
  status: 'draft' | 'review' | 'approved';
}

export interface WorkspaceDetail {
  id: string;
  name: string;
  description?: string | null;
  camera: CameraState;
  settings: Record<string, any>;
  overlays: OverlayState[];
  layers: LayerState[];
  bookmarks: BookmarkState[];
  scenarios: Array<{ id: string; name: string; start_time: string; end_time: string; status: string }>;
  created_at: string;
  updated_at: string;
}

export interface MapCommand {
  action: string;
  payload: Record<string, any>;
}

/** Reported by GET /api/config/llm so the UI can explain why AI authoring is or is not available. */
export interface LlmStatus {
  enabled: boolean;
  reachable: boolean;
  provider: string;
  model: string | null;
  base_url?: string;
  available_models?: string[];
  model_present?: boolean;
  detail: string | null;
}

/**
 * One place from the installation's geocoder, already narrowed by the backend.
 *
 * The raw index record has twenty-odd fields and two parallel address trees; `/api/geocode`
 * reduces it to this once, on the server, so no component has to pick through OpenStreetMap
 * conventions. See `app/schemas/geocode.py` for what each field means and which two conversions
 * have a plausible wrong answer.
 */
export interface GeocodePlace {
  /** "node/4508121789". Stable across index rebuilds, unlike the numeric place_id. */
  id: string;
  place_id?: number | null;
  name: string;
  name_ar?: string | null;
  display_name: string;
  display_name_ar?: string | null;
  /** The trail after the name — what tells two identically-named results apart. */
  context: string;
  latitude: number;
  longitude: number;
  category?: string | null;
  kind?: string | null;
  /** The index's own type tag, made readable: "Alpine hut". */
  label: string;
  country_code?: string | null;
  /** [west, south, east, north] — Cesium's order. Null when the record is a single point. */
  bbox?: number[] | null;
  rank?: number | null;
  importance: number;
  score?: number | null;
  /** Matched across scripts, which is usually a weaker match than its score suggests. */
  cross_script: boolean;
  /** Metres from the queried coordinate. Reverse lookups only. */
  distance_m?: number | null;
  licence?: string | null;
}

/**
 * A result set, or an explanation of why there isn't one.
 *
 * `detail` carries the failure rather than an HTTP error, because this is called on every burst
 * of typing and a control that throws mid-word is worse than one that says "index unreachable"
 * quietly underneath itself. `configured: false` is not a failure at all — it means the
 * installation has no geocoder, and the place section should hide rather than complain.
 */
export interface GeocodeResponse {
  results: GeocodePlace[];
  query: string;
  detail: string | null;
  configured: boolean;
}

/** Reported by GET /api/geocode/status so the UI can explain why place search is unavailable. */
export interface GeocodeStatus {
  configured: boolean;
  enabled: boolean;
  reachable: boolean;
  url?: string | null;
  country_codes: string[];
  limit: number;
  /** Which configuration files were read, so "I set it and nothing happened" has an answer. */
  config_files: string[];
  detail: string | null;
  sample?: Record<string, unknown> | null;
}


/**
 * A map source the installation always has.
 *
 * Distinct from a `LayerState`, which belongs to one workspace and is saved when somebody presses
 * Save. A map source is a property of the *machine*: the tile server on this network, the WMS the
 * GIS cell publishes, the terrain the site was flown with. It is loaded at startup, before any
 * workspace, and in an air-gapped install it is the only reason there is a map at all.
 */
/** One imported transfer bundle (data/geodata/imports/<bundle>/status.json, via /api/geodata/imports). */
export interface GeodataImport {
  bundle_file: string;
  state: 'received' | 'processing' | 'ready' | 'published' | 'nothing_to_publish' | 'rejected' | 'failed';
  bundle_id?: string;
  sequence?: number;
  bundle_type?: string;
  providers?: Record<string, string>;
  warnings?: string[];
  error?: { code: string; message: string; hint: string } | null;
  updated_at?: string;
  published_at?: string;
}

export type MapSourceKind ='wms' | 'wmts' | 'xyz' | 'tms' | 'arcgis' | 'geojson' | 'terrain' | '3dtiles';

export interface MapSource {
  id: string;
  name: string;
  kind: MapSourceKind;
  url: string;
  /** Whatever that kind needs: WMS layer names, a WMTS matrix set, and so on. */
  config: Record<string, any>;
  opacity: number;
  visible: boolean;
  /** Off without being deleted — for a server that is down, or a source kept for later. */
  enabled: boolean;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}
