import { useEffect, useState } from 'react';
import { DialogClose, useEscapeToClose } from '@/components/dialogs/Modal';
import {
  Check, Database, Grid3x3, Mountain, Pencil, Plus, RefreshCw, Trash2, TriangleAlert, X,
} from 'lucide-react';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { BASE_OVERLAY, realize, toLayer } from '@/cesium/mapSources';
import { setTileGrid, tileGridScheme, type TileGridScheme } from '@/cesium/tileGrid';
import { HelpTip } from '@/components/layout/HelpTip';
import { useWorkstationStore } from '@/store/workstationStore';
import type { MapSource, MapSourceKind } from '@/types/domain';

/**
 * The installation's map sources: add, edit, delete, save.
 *
 * Separate from **Add Data**, and the difference is the whole point. Add Data puts something on
 * *this* map, now, for this session. This is the list of sources the machine always has, stored on
 * the server and loaded before any workspace is opened — on an air-gapped install it is the only
 * reason there is a map at all.
 *
 * The form changes with the kind because each kind genuinely needs different things, and showing
 * a WMTS matrix-set field to somebody entering an XYZ template is how a form teaches the wrong
 * thing. What each kind needs is declared once, in `FIELDS`, so the form and the server's
 * validation cannot drift apart.
 */

interface FieldSpec {
  key: string;
  label: string;
  placeholder?: string;
  hint?: string;
  required?: boolean;
}

/** What each kind asks for beyond a name and an address. */
const FIELDS: Record<MapSourceKind, { url: FieldSpec; extra: FieldSpec[]; note: string }> = {
  wms: {
    url: { key: 'url', label: 'Service URL', placeholder: 'http://gis.local/geoserver/wms', required: true },
    extra: [
      { key: 'layers', label: 'Layer name(s)', placeholder: 'topo,contours', required: true,
        hint: 'Comma-separated, exactly as GetCapabilities lists them.' },
      { key: 'format', label: 'Image format', placeholder: 'image/png' },
      { key: 'styles', label: 'Style', placeholder: 'default' },
    ],
    note: 'Requests are proxied through the backend, so browser CORS never enters the picture.',
  },
  wmts: {
    url: { key: 'url', label: 'Service URL', placeholder: 'http://gis.local/wmts', required: true },
    extra: [
      { key: 'layers', label: 'Layer identifier', placeholder: 'satellite', required: true },
      { key: 'tileMatrixSetID', label: 'Tile matrix set', placeholder: 'WebMercatorQuad' },
      { key: 'style', label: 'Style', placeholder: 'default' },
      { key: 'format', label: 'Image format', placeholder: 'image/png' },
    ],
    note: 'The matrix set must match what the server advertises, or every tile request misses.',
  },
  xyz: {
    url: { key: 'url', label: 'Tile template', placeholder: 'http://tiles.local/{z}/{x}/{y}.png', required: true },
    extra: [{ key: 'maximumLevel', label: 'Maximum zoom level', placeholder: '18' }],
    note: 'Needs {z}, {x} and {y} placeholders. Without them every tile is the same image.',
  },
  tms: {
    url: { key: 'url', label: 'TMS root URL', placeholder: 'http://tiles.local/tms', required: true },
    extra: [],
    note: 'A directory, not a template — Cesium reads tilemapresource.xml from it.',
  },
  arcgis: {
    url: { key: 'url', label: 'MapServer URL', placeholder: 'http://gis.local/arcgis/rest/services/Base/MapServer', required: true },
    extra: [],
    note: 'The MapServer endpoint itself, not a tile within it.',
  },
  geojson: {
    url: { key: 'url', label: 'GeoJSON URL', placeholder: 'http://data.local/boundaries.geojson', required: true },
    extra: [],
    note: 'Fetched each time the workstation starts, so the served file can change without reconfiguring.',
  },
  terrain: {
    url: { key: 'url', label: 'Terrain tile URL', placeholder: 'http://terrain.local/tiles', required: true },
    extra: [],
    note: 'Cesium terrain (quantized-mesh or heightmap): the folder holding layer.json. Only one terrain source applies at a time — the last enabled one wins.',
  },
  '3dtiles': {
    url: { key: 'url', label: 'tileset.json URL', placeholder: 'http://tiles.local/buildings/tileset.json', required: true },
    extra: [],
    note: 'A 3D Tiles tileset: buildings, a city mesh, a point cloud. Imported building layers are added here automatically.',
  },
};

const KIND_LABEL: Record<MapSourceKind, string> = {
  wms: 'WMS', wmts: 'WMTS', xyz: 'XYZ tiles', tms: 'TMS',
  arcgis: 'ArcGIS REST', geojson: 'GeoJSON', terrain: 'Terrain', '3dtiles': '3D Tiles',
};

type Draft = { id?: string; name: string; kind: MapSourceKind; url: string; config: Record<string, string> };

const BLANK: Draft = { name: '', kind: 'xyz', url: '', config: {} };

export function MapSourcesDialog() {
  const closeDialog = useWorkstationStore(s => s.closeDialog);
  const setToast = useWorkstationStore(s => s.setToast);

  const [sources, setSources] = useState<MapSource[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * Read from the globe rather than kept in the store, because the grid is not application state —
   * it is an instrument that is either on the viewer or not. Holding a second copy of that in
   * Zustand would give it two answers, and they would disagree the first time a workspace loaded.
   */
  const [grid, setGrid] = useState<TileGridScheme | null>(() => tileGridScheme());

  const applyGrid = (next: TileGridScheme | null) => { setTileGrid(next); setGrid(next); };

  const load = async () => {
    try {
      setSources(await api.listMapSources());
      setError(null);
    } catch (problem) {
      setError(`Cannot reach the workstation's own backend: ${String(problem)}`);
    }
  };

  useEffect(() => { void load(); }, []);

  const spec = draft ? FIELDS[draft.kind] : null;

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      // Blank optional fields are dropped rather than saved as empty strings: an empty `format`
      // reaching Cesium is not the same as no format, and produces a request for "image/".
      const config = Object.fromEntries(
        Object.entries(draft.config).filter(([, value]) => String(value).trim()),
      );
      const payload = { name: draft.name.trim(), kind: draft.kind, url: draft.url.trim(), config };

      if (draft.id) await api.updateMapSource(draft.id, payload);
      else await api.createMapSource(payload);

      await load();
      setDraft(null);
      setToast({
        type: 'success',
        message: `${payload.name} saved. It will load every time the workstation starts.`,
      });
    } catch (problem) {
      // The server's message names the missing field, which is more useful than anything this
      // form could invent, so it is shown as-is.
      setError(readableError(problem));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (source: MapSource) => {
    setBusy(true);
    try {
      await api.deleteMapSource(source.id);
      CesiumManager.instance?.layers.remove(`source:${source.id}`);
      useWorkstationStore.getState().removeLayer(`source:${source.id}`);
      await load();
      setToast({ type: 'info', message: `${source.name} removed.` });
    } catch (problem) {
      setError(readableError(problem));
    } finally {
      setBusy(false);
    }
  };

  /** Puts a source on the map now, without waiting for a restart. */
  const applyNow = async (source: MapSource) => {
    const manager = CesiumManager.instance;
    if (!manager) return;
    setBusy(true);
    try {
      const layer = toLayer(source);
      manager.layers.remove(layer.id);
      useWorkstationStore.getState().removeLayer(layer.id);
      useWorkstationStore.getState().addLayer(layer);
      // Deliberately the same call start-up makes, rather than a second copy of the imagery
      // path: applying a GeoJSON source here used to go through `addImagery` and fail, which
      // made a source that works perfectly well at start-up look broken. Terrain goes the same
      // way now, so it also gets a row in Base maps that can be switched off.
      await realize(layer);
      setToast({ type: 'success', message: source.kind === 'terrain'
        ? `Terrain set to ${source.name}.` : `${source.name} added to the map.` });
    } catch (problem) {
      setToast({ type: 'error', message: `${source.name} could not be loaded: ${readableError(problem)}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell onClose={() => closeDialog('mapSources')}>
      <div className="flex items-center gap-2">
        <Database size={15} style={{ color: 'var(--accent)' }}/>
        <b className="text-xs">Saved map sources</b>
        <HelpTip label="What a saved map source is" title="Map sources" align="end">
          <p>
            These are the sources <b>this workstation</b> always has — the tile server on your
            network, the WMS your GIS cell publishes, the terrain the site was flown with. They are
            stored on the server and loaded every time the application starts, before any
            workspace.
          </p>
          <p>
            That is what makes them different from <b>Add Data</b>, which puts something on the map
            for this session only.
          </p>
          <p>
            Once loaded they appear in the <b>Layers</b> panel under "Base maps", where the
            visibility box, the opacity slider and the up/down buttons all write straight back here.
          </p>
          <p>
            Nothing is checked against the network when you save. An integrator configures an
            installation before the network it runs on exists, and a momentary outage should not
            cost you the configuration.
          </p>
        </HelpTip>

        <button className="tool-button ml-auto" title="Reload the list" onClick={() => void load()}>
          <RefreshCw size={13}/>
        </button>
        <button className="tool-button active" onClick={() => { setDraft({ ...BLANK }); setError(null); }}>
          <Plus size={13}/>Add a source
        </button>
        <DialogClose pushEnd={false} onClose={() => closeDialog('mapSources')}/>
      </div>

      {error && (
        <p className="mt-2 flex items-start gap-1.5 text-2xs" style={{ color: 'var(--danger)' }}>
          <TriangleAlert size={12} className="mt-0.5 shrink-0"/><span>{error}</span>
        </p>
      )}

      {/* ------------------------------------------------------- the tile grid diagnostic */}
      <div
        className="card mt-2 flex flex-wrap items-center gap-2 p-2"
        style={{ borderColor: 'var(--border-soft)' }}
      >
        <Grid3x3 size={13} style={{ color: grid ? 'var(--warning)' : 'var(--muted)' }}/>
        <span className="text-2xs" style={{ color: 'var(--muted)' }}>Tile grid</span>

        <button
          className={`tool-button ${grid === 'webmercator' ? 'active' : ''}`}
          aria-pressed={grid === 'webmercator'}
          title="Label every tile with its level, x and y, in Web Mercator — what XYZ and TMS almost always use"
          onClick={() => applyGrid(grid === 'webmercator' ? null : 'webmercator')}
        >
          Web Mercator
        </button>
        <button
          className={`tool-button ${grid === 'geographic' ? 'active' : ''}`}
          aria-pressed={grid === 'geographic'}
          title="The same, in Geographic / EPSG:4326 — what a WMS or an EPSG:4326 TMS usually uses"
          onClick={() => applyGrid(grid === 'geographic' ? null : 'geographic')}
        >
          Geographic
        </button>
        {grid && (
          <button className="tool-button" onClick={() => applyGrid(null)}>
            <X size={12}/>Off
          </button>
        )}

        <HelpTip label="What the tile grid is for" title="Tile grid" align="end">
          <p>
            Not a map grid — this draws the <b>tile pyramid</b>, labelling each tile with the
            level, x and y the viewer is requesting, and subdividing as you zoom in.
          </p>
          <p>
            <b>A source shows nothing?</b> Read the numbers off the tile you are looking at and
            check whether that file exists on the server. <code>/7/83/54.png</code> either is there
            or it is not.
          </p>
          <p>
            <b>A source loads in the wrong place?</b> That is nearly always the tiling scheme.
            Switch between the two here: the one whose boundaries line up with the seams in the
            imagery is the scheme your server actually uses. It also shows up a TMS counting its
            rows from the bottom instead of the top.
          </p>
          <p>
            It is an instrument, not a layer. It is never saved, never exported, and does not
            appear in the Layers panel — switch it off when you are done.
          </p>
        </HelpTip>
      </div>

      {/* ---------------------------------------------------------------- the form */}
      {draft && spec && (
        <div className="card mt-3 p-3">
          <div className="grid grid-cols-2 gap-2">
            <label>
              <span className="label">Name</span>
              <input
                className="input" autoFocus value={draft.name}
                placeholder="Site imagery"
                onChange={event => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <label>
              <span className="label">Type</span>
              <select
                className="input" value={draft.kind}
                // Config is cleared with the kind: a WMTS matrix set left over on an XYZ source
                // would be saved and silently ignored, which is worse than losing a typed value.
                onChange={event => setDraft({
                  ...draft, kind: event.target.value as MapSourceKind, config: {},
                })}
              >
                {(Object.keys(FIELDS) as MapSourceKind[]).map(kind => (
                  <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>
                ))}
              </select>
            </label>
          </div>

          <label className="mt-2 block">
            <span className="label">{spec.url.label}</span>
            <input
              className="input" value={draft.url} placeholder={spec.url.placeholder}
              onChange={event => setDraft({ ...draft, url: event.target.value })}
            />
          </label>

          {spec.extra.map(field => (
            <label key={field.key} className="mt-2 block">
              <span className="label">
                {field.label}{field.required ? '' : ' (optional)'}
              </span>
              <input
                className="input" placeholder={field.placeholder}
                value={draft.config[field.key] ?? ''}
                onChange={event => setDraft({
                  ...draft, config: { ...draft.config, [field.key]: event.target.value },
                })}
              />
              {field.hint && (
                <span className="text-2xs" style={{ color: 'var(--muted)' }}>{field.hint}</span>
              )}
            </label>
          ))}

          <p className="mt-2 text-2xs" style={{ color: 'var(--muted)' }}>{spec.note}</p>

          <div className="mt-3 flex gap-2">
            <button
              className="tool-button active"
              disabled={busy || !draft.name.trim() || !draft.url.trim()}
              onClick={() => void save()}
            >
              <Check size={13}/>{draft.id ? 'Save changes' : 'Save source'}
            </button>
            <button className="tool-button" onClick={() => { setDraft(null); setError(null); }}>
              <X size={13}/>Cancel
            </button>
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------- the list */}
      {sources.length === 0 && !draft && (
        <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
          Nothing saved yet. Until a source is added the globe shows the low-resolution imagery
          bundled with Cesium — recognisable continents, and nothing more.
        </p>
      )}

      <div className="mt-3 space-y-1.5">
        {sources.map(source => (
          <div key={source.id} className="card flex items-center gap-2 p-2">
            {source.kind === 'terrain'
              ? <Mountain size={14} className="shrink-0" style={{ color: 'var(--warning)' }}/>
              : <Database size={14} className="shrink-0" style={{ color: 'var(--accent)' }}/>}

            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs">{source.name}</span>
              <span className="block truncate font-mono text-2xs" style={{ color: 'var(--muted)' }}>
                {source.url}
              </span>
            </span>

            <span className="badge shrink-0">{KIND_LABEL[source.kind]}</span>
            {!source.enabled && <span className="badge shrink-0">off</span>}

            <button
              className="tool-button shrink-0" title="Load this onto the map now"
              disabled={busy} onClick={() => void applyNow(source)}
            >
              Apply
            </button>
            <button
              className="rail-button shrink-0" style={{ height: 24, width: 24 }} title="Edit"
              onClick={() => {
                setError(null);
                setDraft({
                  id: source.id, name: source.name, kind: source.kind, url: source.url,
                  config: Object.fromEntries(
                    Object.entries(source.config ?? {}).map(([k, v]) => [k, String(v)]),
                  ),
                });
              }}
            >
              <Pencil size={13}/>
            </button>
            <button
              className="rail-button shrink-0"
              style={{ height: 24, width: 24, color: 'var(--danger)' }} title="Delete permanently"
              disabled={busy} onClick={() => void remove(source)}
            >
              <Trash2 size={13}/>
            </button>
          </div>
        ))}
      </div>

      <p className="mt-3 border-t pt-2 text-2xs"
        style={{ borderColor: 'var(--border-soft)', color: 'var(--muted)' }}>
        Saved sources appear in the Layers panel under "{BASE_OVERLAY === 'basemaps' ? 'Base maps' : BASE_OVERLAY}".
        Changes to visibility, opacity and order there are written back here automatically.
      </p>
    </Shell>
  );
}

/** Extracts the sentence out of a FastAPI validation error, which arrives as JSON. */
function readableError(problem: unknown): string {
  const text = String((problem as Error)?.message ?? problem);
  try {
    const parsed = JSON.parse(text);
    const detail = parsed?.detail;
    if (Array.isArray(detail)) return detail.map((d: any) => d.msg || d).join('; ');
    if (typeof detail === 'string') return detail;
  } catch {
    // Not JSON — the raw text is the best available answer.
  }
  return text;
}

/** Local modal wrapper, so this file does not depend on the shared one's default width. */
function Shell({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  useEscapeToClose(onClose);
  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 p-6" onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-label="Saved map sources"
        className="panel brand-dialog max-h-full w-[720px] overflow-auto rounded-lg border p-4"
        onClick={event => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
