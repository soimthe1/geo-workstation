/**
 * Runtime configuration, resolved so the app works from any host.
 *
 * The API and WebSocket bases used to default to `http://localhost:8000`. That is only correct
 * when the browser is on the same machine as the backend. Opening the app from another machine —
 * `http://192.0.2.10:5173` — made the browser resolve `localhost` to *itself*, so every request went
 * to the wrong computer, and any that did arrive were rejected as a cross-origin request.
 *
 * The default is now the page's own origin. Vite proxies `/api`, `/ws` and `/assets` to the
 * backend in development, and nginx does the same in production, so requests are same-origin and
 * CORS never enters the picture.
 */

/**
 * Ignores a configured base that the browser would treat as a different site.
 *
 * A build configured for single-machine use contains `http://localhost:8000`. That is only
 * usable when the page's own host string is *exactly* `localhost` — the same-origin rule compares
 * hostnames literally, and does not know that `localhost` and `127.0.0.1` are the same computer.
 * Serving the page from `http://127.0.0.1:5173` with an API base of `http://localhost:8000` is
 * therefore cross-origin, and every request is blocked by CORS.
 *
 * That is not a hypothetical. It is why the AI scenario panel reported "0 models": the model
 * catalogue was unreachable, so nothing could tell the model that "a helicopter" corresponds to a
 * real asset — and the only outward sign was a count of zero.
 *
 * The rule is therefore host equality rather than a list of names that look local. Anything else
 * falls back to the page's own origin, which the Vite dev proxy and nginx both forward to the
 * backend, so requests are same-origin and CORS never enters the picture.
 */
function resolveBase(configured: string | undefined, fallback: string): string {
  const value = (configured || '').trim();
  if (!value) return fallback;

  let host: string;
  try {
    host = new URL(value).host;
  } catch {
    // A relative base such as "/" is same-origin by definition and needs no checking.
    return value;
  }
  if (host === location.host) return value;

  console.warn(
    `[config] Ignoring "${value}": this page is served from ${location.host}, so the browser ` +
    'treats that as another site and blocks the request. Using the page origin instead — clear ' +
    'the VITE_API_BASE_URL / VITE_WS_BASE_URL build arguments to silence this.',
  );
  return fallback;
}

/**
 * A link to a separate application, or empty if it is not configured.
 *
 * Companion applications live in their own containers at addresses that differ per installation,
 * so their URLs are configuration rather than code. An unset or malformed value must produce *no
 * link at all* — a toolbar button that opens `about:blank` because someone typed the host without
 * a scheme is worse than a button that is not there, because it looks like the feature is broken
 * rather than unconfigured.
 */
export function resolveExternalUrl(configured: string | undefined): string {
  const value = (configured || '').trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    // Only http(s). A `javascript:` or `data:` URL reaching window.open would be a script
    // injection through a config file.
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : '';
  } catch {
    console.warn(`[config] Ignoring companion app url "${value}": not a valid absolute http(s) URL.`);
    return '';
  }
}

/**
 * A companion application in the header's Apps menu (`ui.apps` in config.yaml). `icon` is an image
 * served by THIS application (e.g. /brand/apps/sandtable.png) so the menu draws nothing from another server.
 */
export interface CompanionApp { name: string; url: string; title: string; icon?: string }

/** Where the operator is looking, for filling a launch link. The extent is what is on screen. */
export interface LinkView {
  lat: number; lon: number; height: number; heading: number;
  west?: number; south?: number; east?: number; north?: number; sizeKm?: number;
}

/**
 * Keeps the well-formed `ui.apps` entries.
 *
 * The url is checked with its {placeholders} filled by dummy numbers, because `{lat}` inside a
 * host or port would not parse, and a link that only breaks at click time looks like a bug in the
 * other application.
 */
export function resolveApps(apps: unknown): CompanionApp[] {
  const out: CompanionApp[] = [];
  for (const a of Array.isArray(apps) ? apps : []) {
    const name = String(a?.name ?? '').trim().slice(0, 24);
    const url = String(a?.url ?? '').trim();
    if (!name || !resolveExternalUrl(url.replace(/\{\w+\}/g, '0'))) continue;
    const icon = String(a?.icon ?? '').trim();
    out.push({ name, url, title: String(a?.title ?? '').trim() || `Open ${name} in a new tab. It is a separate application.`,
      ...(icon.startsWith('/') && !icon.startsWith('//') ? { icon } : {}) });
  }
  return out;
}

/**
 * Fills {lat} {lon} {height} {heading} and the on-screen region {west} {south} {east} {north}
 * {size_km} from the view; any other {name} is left as written. A value the view cannot give (globe
 * not ready, sky in the corners) becomes empty, which a receiving app must read as "not given".
 */
export function fillAppUrl(url: string, view: LinkView | null): string {
  const fixed = (v: number | undefined, digits: number) => (v === undefined || !Number.isFinite(v) ? '' : v.toFixed(digits));
  const values: Record<string, string> = {
    lat: fixed(view?.lat, 6), lon: fixed(view?.lon, 6),
    height: view ? Math.round(view.height).toString() : '', heading: fixed(view?.heading, 1),
    west: fixed(view?.west, 6), south: fixed(view?.south, 6), east: fixed(view?.east, 6), north: fixed(view?.north, 6),
    size_km: fixed(view?.sizeKm, 1),
  };
  return url.replace(/\{(lat|lon|height|heading|west|south|east|north|size_km)\}/g, (_, k: string) => encodeURIComponent(values[k]));
}

const wsFallback = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

/**
 * Everything except the two bases comes from the backend (`GET /api/config/map`), which reads
 * config/config.yaml and the secrets in .env. Changing a map setting is then a config edit and a
 * backend restart, never a frontend rebuild. The values below are only the fallbacks used when
 * the backend cannot be reached at start-up.
 */
export const runtimeConfig = {
  /** Empty string means "same origin as the page". Build-time (Docker build argument). */
  apiBaseUrl: resolveBase(import.meta.env.VITE_API_BASE_URL, ''),
  wsBaseUrl: resolveBase(import.meta.env.VITE_WS_BASE_URL, wsFallback),
  mapMode: 'internet',
  cesiumIonToken: '',
  defaultImageryProvider: 'osm',
  defaultTerrainProvider: 'ellipsoid',
  osmUrl: 'https://tile.openstreetmap.org/',
  localWmsUrl: '',
  localWmtsUrl: '',
  localTmsUrl: '',
  localTerrainUrl: '',
  local3dTilesUrl: '',
  modelBaseUrl: '/models',
  /** Companion application links (`ui.apps`): outbound links only, nothing is shared. */
  apps: [] as CompanionApp[],
  /**
   * Handling marking shown in the status strip, e.g. a handling caveat.
   *
   * Empty means no marking is displayed. There is deliberately no default: a display that asserts
   * a classification nobody configured is worse than one that asserts nothing, because an operator
   * has no way to tell a real marking from a placeholder.
   */
  classification: '',
};

/** Fills `runtimeConfig` from the backend. Never throws: an unreachable backend keeps the fallbacks. */
export async function loadRuntimeConfig(): Promise<void> {
  try {
    const response = await fetch(`${runtimeConfig.apiBaseUrl.replace(/\/$/, '')}/api/config/map`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const cfg = await response.json();
    const local = cfg.local ?? {};
    Object.assign(runtimeConfig, {
      mapMode: cfg.mapMode || runtimeConfig.mapMode,
      cesiumIonToken: cfg.cesiumIonToken || '',
      defaultImageryProvider: cfg.defaultImageryProvider || runtimeConfig.defaultImageryProvider,
      defaultTerrainProvider: cfg.defaultTerrainProvider || runtimeConfig.defaultTerrainProvider,
      osmUrl: cfg.osmUrl || runtimeConfig.osmUrl,
      localWmsUrl: local.wms || '',
      localWmtsUrl: local.wmts || '',
      localTmsUrl: local.tms || '',
      localTerrainUrl: local.terrain || '',
      local3dTilesUrl: local.tiles3d || '',
      modelBaseUrl: cfg.modelBaseUrl || runtimeConfig.modelBaseUrl,
      apps: resolveApps(cfg.apps),
      classification: String(cfg.classification || '').trim().slice(0, 32),
    });
  } catch (error) {
    console.warn('[config] Could not load /api/config/map; using built-in map defaults.', error);
  }
}
