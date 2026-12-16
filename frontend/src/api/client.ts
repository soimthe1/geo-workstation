import { runtimeConfig } from '@/config/runtime';
import type {
  GeocodePlace, GeocodeResponse, GeocodeStatus, GeodataImport, LlmStatus, MapSource, ModelAsset,
  ScenarioDiagnostic, ScenarioSchema, WorkspaceDetail,
} from '@/types/domain';

/**
 * What the server returns for a scenario.
 *
 * `diagnostics` carries the task compiler's per-task notes, and any note from looking a place
 * name up before compiling. They travel with a *successful* response on purpose: a plan with one
 * bad task comes back reviewable, with the other five legs compiled, rather than as a rejection
 * that discards the lot.
 */
export interface ScenarioResult {
  scenario: ScenarioSchema;
  czml: any[];
  diagnostics?: ScenarioDiagnostic[];
}

const base = runtimeConfig.apiBaseUrl.replace(/\/$/, '');

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${base}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `${response.status} ${response.statusText}`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

/**
 * A geocoder request that reports failure instead of throwing it.
 *
 * Place search runs on every burst of typing. An exception thrown while someone is mid-word
 * produces a console full of noise and, in a component that does not catch it, an error boundary
 * — for a condition the operator can do nothing about and that will very likely have resolved by
 * the next keystroke. The endpoints themselves already answer 200 with a `detail`; this extends
 * the same courtesy to the case where the *workstation's own backend* is unreachable.
 *
 * A cancelled request is the one thing that is re-thrown. The caller has to be able to tell "this
 * answer is stale, ignore it" apart from "place search is down", or every superseded keystroke
 * would flash an availability warning under the box.
 */
async function geocodeRequest(path: string, init?: RequestInit): Promise<GeocodeResponse> {
  try {
    return await request<GeocodeResponse>(path, init);
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    return {
      results: [],
      query: '',
      configured: true,
      detail: `Place search is unavailable: ${(error as Error)?.message || String(error)}`,
    };
  }
}

/** Settings > Connections (backend app/api/routes/settings.py). The API key is never sent back. */
export interface Connections {
  ai: { provider: 'ollama' | 'openai'; enabled: boolean; base_url: string; model: string; has_api_key: boolean };
  geocoder: { enabled: boolean; url: string };
  saved_in_ui: boolean;
}
export interface ConnectionTest { ok: boolean; detail: string; models?: string[] }

export const api = {
  getConnections: () => request<Connections>('/api/settings/connections'),
  saveConnections: (body: any) => request<Connections>('/api/settings/connections', { method: 'PUT', body: JSON.stringify(body) }),
  resetConnections: () => request<void>('/api/settings/connections', { method: 'DELETE' }),
  testConnection: (body: any) => request<ConnectionTest>('/api/settings/connections/test', { method: 'POST', body: JSON.stringify(body) }),
  health: () => request<any>('/api/health'),
  mapConfig: () => request<any>('/api/config/map'),
  llmStatus: () => request<LlmStatus>('/api/config/llm'),
  listWorkspaces: () => request<Array<Pick<WorkspaceDetail, 'id' | 'name' | 'description' | 'created_at' | 'updated_at'>>>('/api/workspaces'),
  getWorkspace: (id: string) => request<WorkspaceDetail>(`/api/workspaces/${id}`),
  createWorkspace: (payload: any) => request<WorkspaceDetail>('/api/workspaces', { method: 'POST', body: JSON.stringify(payload) }),
  updateWorkspace: (id: string, payload: any) => request<WorkspaceDetail>(`/api/workspaces/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  seedDemo: () => request<{ workspace_id: string }>('/api/demo/seed', { method: 'POST' }),
  listFeatures: (workspaceId: string) => request<any[]>(`/api/features?workspace_id=${encodeURIComponent(workspaceId)}&limit=5000`),
  snapshotFeatures: (workspaceId: string, features: any[]) => request<{ count: number }>(`/api/workspaces/${workspaceId}/features/snapshot`, { method: 'POST', body: JSON.stringify({ features }) }),
  listModels: () => request<ModelAsset[]>('/api/models'),
  uploadModel: async (file: File) => { const form = new FormData(); form.append('file', file); const r = await fetch(`${base}/api/models/upload`, { method: 'POST', body: form }); if (!r.ok) throw new Error(await r.text()); return r.json() as Promise<ModelAsset>; },
  getCapabilities: (url: string, service: 'WMS' | 'WFS' | 'WMTS') => request<any>(`/api/gis/capabilities?url=${encodeURIComponent(url)}&service=${service}`),
  loadWfs: (url: string, typeName: string) => request<any>(`/api/gis/wfs?url=${encodeURIComponent(url)}&type_name=${encodeURIComponent(typeName)}`),

  /** Whether place search works on this installation, and if not, exactly what to change. */
  geocodeStatus: () => request<GeocodeStatus>('/api/geocode/status'),

  /**
   * Places matching a name. Pass `signal` so a superseded keystroke cancels its own request —
   * without it, results arrive out of order and the dropdown flickers between two queries.
   */
  geocodeSearch: (query: string, options: { limit?: number; signal?: AbortSignal } = {}) => {
    const search = new URLSearchParams({ q: query });
    if (options.limit) search.set('limit', String(options.limit));
    return geocodeRequest(`/api/geocode/search?${search}`, { signal: options.signal });
  },

  /** What is at a coordinate. Zero results means nothing is named there, which is not an error. */
  geocodeReverse: (latitude: number, longitude: number,
    options: { zoom?: number; signal?: AbortSignal } = {}) => {
    const search = new URLSearchParams({
      lat: String(latitude), lon: String(longitude), zoom: String(options.zoom ?? 18),
    });
    return geocodeRequest(`/api/geocode/reverse?${search}`, { signal: options.signal });
  },

  /**
   * The installation's map sources. Separate from workspaces on purpose — see `MapSource`.
   */
  listMapSources: () => request<MapSource[]>('/api/map-sources'),
  createMapSource: (payload: Partial<MapSource>) =>
    request<MapSource>('/api/map-sources', { method: 'POST', body: JSON.stringify(payload) }),
  updateMapSource: (id: string, patch: Partial<MapSource>) =>
    request<MapSource>(`/api/map-sources/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
  deleteMapSource: (id: string) =>
    request<void>(`/api/map-sources/${id}`, { method: 'DELETE' }),
  /** Imported transfer bundles and their state (ready, published, rejected, failed). Read-only. */
  listGeodataImports: () => request<GeodataImport[]>('/api/geodata/imports'),
  rescanPacks: () => request<unknown[]>('/api/geodata/packs/rescan', { method: 'POST' }),
  reorderMapSources: (ids: string[]) =>
    request<MapSource[]>('/api/map-sources/reorder', { method: 'POST', body: JSON.stringify({ ids }) }),

  validateScenario: (scenario: ScenarioSchema) => request<ScenarioResult>('/api/scenarios/validate', { method: 'POST', body: JSON.stringify(scenario) }),
  parseScenario: (prompt: string, workspaceId?: string | null, context: Record<string, unknown> = {}) => request<ScenarioResult>('/api/scenarios/parse', { method: 'POST', body: JSON.stringify({ prompt, workspace_id: workspaceId, context }) }),
  listScenarios: (workspaceId?: string | null) => request<any[]>(`/api/scenarios${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ''}`),
  scenarioMetrics: (scenario: ScenarioSchema) => request<any>('/api/scenarios/metrics', { method: 'POST', body: JSON.stringify(scenario) }),
  saveScenario: (scenario: ScenarioSchema) => request<any>('/api/scenarios', { method: 'POST', body: JSON.stringify(scenario) }),
  getScenario: (id: string) => request<{ scenario: ScenarioSchema; czml: any[] }>(`/api/scenarios/${id}`),
};

export type { GeocodePlace, GeocodeResponse, GeocodeStatus, MapSource };
