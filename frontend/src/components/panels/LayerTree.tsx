import { useEffect, useRef, useState } from 'react';
import {
  ChevronDown, ChevronRight, ChevronUp, Copy, Eye, EyeOff, FolderPlus, Info, Layers as LayersIcon,
  LocateFixed, Lock, MoreVertical, RefreshCw, Search, Trash2,
} from 'lucide-react';
import { BuildingsArt, ImageryArt, TerrainArt, VectorArt } from './layerArt';
import { api } from '@/api/client';
import { BASE_MAP_KEY, CesiumManager } from '@/cesium/CesiumManager';
import { persistSource, setLayerVisible } from '@/cesium/layerActions';
import { BUNDLED_FIX, sourceIdOf } from '@/cesium/mapSources';
import { runtimeConfig } from '@/config/runtime';
import { realizeLayer } from '@/hooks/useWorkspace';
import { useWorkstationStore } from '@/store/workstationStore';
import { newId } from '@/utils/ids';
import type { GeodataImport, LayerState } from '@/types/domain';
import { BrandLoader } from '@/components/layout/BrandMark';

/**
 * The layer panel, and the half of the map-source manager the operator actually lives in.
 *
 * Two kinds of row look identical here and behave differently underneath:
 *
 *   - a **session layer** — imported, drawn, duplicated, loaded with a workspace. It lives in the
 *     store, and is saved (or not) with the workspace.
 *   - a **saved source** — a WMS/TMS/GeoJSON server this installation is configured against. It is
 *     in the database, and it is why there is a map at all on an air-gapped machine.
 *
 * `sourceIdOf` is the only thing that tells them apart, and every write below is guarded by it.
 * The rule is that whatever the operator does to a saved source *sticks*: switching a layer off at
 * the end of the day and finding it on again the next morning is the kind of small betrayal that
 * makes people stop trusting the panel and go back to editing config files.
 *
 * Everything persisted here is fire-and-forget with a visible failure line. A write that fails
 * must not roll the map back — the operator can see the layer they just switched off, and undoing
 * that in front of them because a POST 500'd would be worse than telling them it did not save.
 *
 * Layout follows the supplied dashboard wireframe: groups with counts, one card per layer with a
 * preview, the eye and the opacity always visible, everything else behind the card's menu. The
 * controls that used to sit in a second row (zoom, duplicate, order, delete) took a 360 px panel's
 * worth of attention for things done once a day.
 */
export function LayerTree() {
  const store = useWorkstationStore();

  /** Shown once, at the top, when a write-back fails. Not a toast per slider tick. */
  const [saveError, setSaveError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [menuFor, setMenuFor] = useState<string | null>(null);

  /** Imported transfer bundles. A rejected one has no layer row, so this is the only place it shows. */
  const [imports, setImports] = useState<GeodataImport[]>([]);
  useEffect(() => { api.listGeodataImports().then(setImports).catch(() => setImports([])); }, []);

  /**
   * One timer per source, so dragging the opacity slider writes once when it settles.
   *
   * An `onChange` on a range input fires on every pixel of travel; without this a single drag is
   * forty PUTs, they land out of order, and the stored opacity is whichever one the server
   * happened to finish last rather than where the operator let go.
   */
  const opacityTimers = useRef<Record<string, number>>({});

  const toggle = (id: string, visible: boolean) => setLayerVisible(id, visible, setSaveError);

  const setOpacity = (layer: LayerState, opacity: number) => {
    store.updateLayer(layer.id, { opacity });
    CesiumManager.instance?.layers.setOpacity(layer.id, opacity);
    const sourceId = sourceIdOf(layer);
    if (!sourceId) return;
    window.clearTimeout(opacityTimers.current[sourceId]);
    opacityTimers.current[sourceId] = window.setTimeout(() => persistSource(sourceId, { opacity }, setSaveError), 400);
  };

  const rename = (layer: LayerState) => {
    const name = prompt('Layer name', layer.name);
    if (!name) return;
    store.updateLayer(layer.id, { name });
    const sourceId = sourceIdOf(layer);
    if (sourceId) persistSource(sourceId, { name }, setSaveError);
  };

  const remove = (layer: LayerState) => {
    const sourceId = sourceIdOf(layer);
    // A saved source removed from here would be back at the next start-up, which reads as the
    // delete button being broken. So say what it really does, and let them mean it.
    if (sourceId && !window.confirm(
      `"${layer.name}" is a saved map source for this installation, not just a layer in this `
      + `workspace.\n\nDelete it permanently? Every operator on this machine loses it.`,
    )) return;

    CesiumManager.instance?.layers.remove(layer.id);
    CesiumManager.instance?.heatmap.remove(layer.id);
    store.removeLayer(layer.id);
    if (sourceId) {
      api.deleteMapSource(sourceId)
        .then(() => setSaveError(null))
        .catch(error => setSaveError(`Could not delete the source: ${(error as Error).message}`));
    }
  };

  const duplicate = async (id: string) => {
    const original = store.layers.find(l => l.id === id); if (!original) return;
    const copy: LayerState = {
      ...original,
      id: newId('layer'),
      name: `${original.name} Copy`,
      sort_order: store.layers.length,
      // The copy is deliberately *not* a saved source. Carrying `sourceId` across would give two
      // rows the same backing record, so a slider on one would silently move the other, and
      // deleting either would delete the source out from under the other.
      metadata: { ...(original.metadata ?? {}), sourceId: undefined, saved: undefined },
    };
    store.addLayer(copy); await realizeLayer(copy);
  };

  const move = (id: string, delta: number) => {
    const ordered = [...store.layers].sort((a, b) => a.sort_order - b.sort_order);
    const ids = ordered.map(l => l.id);
    const i = ids.indexOf(id), j = i + delta; if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    store.reorderLayers(ids); CesiumManager.instance?.layers.reorder(ids);

    // The endpoint wants source ids only, in their new relative order. Session layers interleaved
    // among them are simply not mentioned — their position is a workspace concern.
    const byId = new Map(store.layers.map(l => [l.id, l] as const));
    const sourceIds = ids.map(layerId => sourceIdOf(byId.get(layerId) ?? ({} as LayerState)))
      .filter((sourceId): sourceId is string => Boolean(sourceId));
    if (sourceIds.length > 1) {
      api.reorderMapSources(sourceIds)
        .then(() => setSaveError(null))
        .catch(error => setSaveError(`Could not save the layer order: ${(error as Error).message}`));
    }
  };

  const rescan = () => api.rescanPacks()
    // The reload re-runs start-up, which is where every source is realised and where missing packs
    // fall back; doing that half of start-up a second time in place is how layers get doubled.
    .then(() => window.location.reload())
    .catch(error => setSaveError(`Rescan failed: ${(error as Error).message}`));

  const q = query.trim().toLowerCase();
  const matches = (l: LayerState) => !q || l.name.toLowerCase().includes(q) || String(l.layer_type).includes(q);
  const loading = store.loadingLayers.length;

  return <div className="flex flex-col gap-3 p-2 text-xs" onClick={() => setMenuFor(null)}>
    <div className="flex items-center gap-2">
      <label className="relative min-w-0 flex-1">
        <Search size={13} className="pointer-events-none absolute start-2 top-1/2 -translate-y-1/2" style={{color:'var(--muted)'}}/>
        <input className="input" style={{paddingInlineStart: 26}} placeholder="Search layers…" value={query}
          onChange={e => setQuery(e.target.value)} aria-label="Search layers"/>
      </label>
      <button className="icon-button h-[30px] w-[30px]" title="Look for data packs copied into data/bundled since start-up" onClick={rescan}><RefreshCw size={13}/></button>
      <button className="icon-button h-[30px] w-[30px]" title="Add overlay group" onClick={()=>{const name=prompt('Overlay name','New Overlay'); if(name) store.addOverlay(name)}}><FolderPlus size={14}/></button>
    </div>

    <LoadingStatus layers={loading}/>
    {saveError && <p className="rounded border px-2 py-1" style={{borderColor:'var(--danger)',color:'var(--danger)'}}>{saveError}</p>}
    {store.bundledMissing.length > 0 && <div className="rounded border p-2" style={{borderColor:'var(--danger)'}} role="alert">
      <strong style={{color:'var(--danger)'}}>Bundled data missing: {store.bundledMissing.join(', ')}</strong>
      <p className="mt-1" style={{color:'var(--muted)'}}>
        The world terrain / imagery delivered with the installation as the <code>data/bundled</code> folder
        is not there (it is not in git). Their rows below stay switched off until it is. To fix it:
      </p>
      <ol className="mt-1 list-decimal space-y-0.5 pl-4">
        <li>On the build PC (internet): <code>.\scripts\dev.ps1 geodata-setup</code> once, then <code>{BUNDLED_FIX}</code>.
          It downloads the sources pinned by SHA-256 in <code>processor/bundled-sources.lock.json</code> and builds <code>data/bundled</code>.</li>
        <li>Development: reload this page. Production: copy that <code>data/bundled</code> folder into the deployment folder on the server, then reload. No image rebuild.</li>
      </ol>
      <p className="mt-1" style={{color:'var(--muted)'}}>Full description: <code>docs/GEODATA.md</code>.</p>
    </div>}
    {imports.length > 0 && <ImportList imports={imports}/>}

    {store.overlays.map(overlay => {
      const rows = store.layers
        .filter(l => (l.overlay_id || 'operational') === overlay.id || (overlay.id === 'operational' && !l.overlay_id))
        .filter(matches)
        .sort((a, b) => a.sort_order - b.sort_order);
      const isBase = overlay.id === 'basemaps';
      if (!rows.length && !isBase && q) return null;
      const open = !collapsed[overlay.id];
      return <section key={overlay.id}>
        <button className="flex w-full items-center gap-1.5 px-0.5 pb-1.5 text-sm font-semibold"
          onClick={e => { e.stopPropagation(); setCollapsed(c => ({ ...c, [overlay.id]: open })); }} aria-expanded={open}>
          {open ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
          <span className="truncate">{overlay.name}</span>
          <span className="ms-auto text-2xs font-normal" style={{color:'var(--muted)'}}>{rows.length + (isBase ? 1 : 0)}</span>
        </button>
        {open && <div className="flex flex-col gap-1.5">
          {isBase && <BaseMapCard/>}
          {rows.map(layer => <LayerCard key={layer.id} layer={layer}
            selected={store.selectedLayerId === layer.id}
            loading={store.loadingLayers.includes(layer.id)}
            menuOpen={menuFor === layer.id}
            onSelect={() => store.setSelectedLayerId(layer.id)}
            onToggle={() => void toggle(layer.id, !layer.visible)}
            onOpacity={v => setOpacity(layer, v)}
            onMenu={() => setMenuFor(menuFor === layer.id ? null : layer.id)}
            actions={[
              { label: 'Zoom to', icon: <LocateFixed size={13}/>, run: () => void CesiumManager.instance?.layers.zoomTo(layer.id) },
              { label: 'Rename', icon: <Info size={13}/>, run: () => rename(layer) },
              { label: 'Duplicate', icon: <Copy size={13}/>, run: () => void duplicate(layer.id) },
              { label: 'Move up', icon: <ChevronUp size={13}/>, run: () => move(layer.id, -1) },
              { label: 'Move down', icon: <ChevronDown size={13}/>, run: () => move(layer.id, 1) },
              { label: sourceIdOf(layer) ? 'Delete saved source' : 'Delete', icon: <Trash2 size={13}/>, run: () => remove(layer), danger: true },
            ]}
          >
            {layer.metadata?.provenance ? <Provenance layer={layer} imports={imports}/> : null}
          </LayerCard>)}
          {!rows.length && !isBase && <p className="px-1 text-2xs" style={{color:'var(--muted)'}}>Empty</p>}
        </div>}
      </section>;
    })}
    {!store.layers.length && !loading && <p style={{color:'var(--muted)'}}>No operational layers yet. Use Add Data or load the demo workspace.</p>}
  </div>;
}

/** Start-up only: the base maps being connected, then their first tiles arriving. */
function LoadingStatus({ layers }: { layers: number }) {
  const baseMapsLoading = useWorkstationStore(s => s.baseMapsLoading);
  if (!baseMapsLoading) return null;
  return <div role="status" className="rounded-md border px-2 py-1.5" style={{borderColor:'var(--border-soft)', background:'var(--panel2)'}}>
    <div className="flex items-center gap-2"><BrandLoader size={13} label="Loading base maps"/>
      {layers ? `Loading base maps — ${layers} left` : 'Loading base maps…'}</div>
    <div className="loading-bar mt-1.5"/>
  </div>;
}

interface CardAction { label: string; icon: React.ReactNode; run: () => void; danger?: boolean }

const KIND_LABEL: Record<string, string> = {
  terrain: 'Terrain', xyz: 'Imagery', tms: 'Imagery', osm: 'Street map', wms: 'WMS', wmts: 'WMTS', arcgis: 'ArcGIS',
  '3dtiles': '3D buildings', geojson: 'Vector', kml: 'Vector', czml: 'Tracks', wfs: 'Vector', heatmap: 'Heatmap',
  model: '3D model', drawing: 'Drawing',
};

/** "Terrain · NOAA NCEI ETOPO 2022": what it is, then who made it - the two things a row must say. */
function subtitleOf(layer: LayerState): string {
  const prov = (layer.metadata?.provenance ?? {}) as Record<string, any>;
  const origin = prov.attribution ?? prov.source;
  return [KIND_LABEL[String(layer.layer_type)] ?? String(layer.layer_type), origin].filter(Boolean).join(' · ');
}

/**
 * A real tile from the layer, at the camera's position, as its thumbnail - so the operator sees
 * which imagery is which without switching each on. Only for tile templates; anything else (WMS,
 * terrain, 3D) gets an icon, as does a tile that fails to load (outside a regional layer's extent).
 */
function previewUrl(layer: LayerState): string | null {
  let url = String(layer.config.url ?? '');
  if (layer.layer_type === 'osm') url = url.replace(/\/?$/, '/{z}/{x}/{y}.png');
  if (!url.includes('{z}') || !['xyz', 'osm'].includes(String(layer.layer_type))) return null;
  const camera = CesiumManager.instance?.viewer.camera.positionCartographic;
  const lon = camera ? camera.longitude * 180 / Math.PI : 7.4;
  const lat = camera ? Math.max(-80, Math.min(80, camera.latitude * 180 / Math.PI)) : 46.9;
  const geographic = layer.config.tilingScheme === 'geographic';
  const z = Math.max(Number(layer.config.minimumLevel ?? 0), geographic ? 2 : 3);
  const nx = geographic ? 2 ** (z + 1) : 2 ** z;
  const x = Math.min(nx - 1, Math.floor((lon + 180) / 360 * nx));
  const r = lat * Math.PI / 180;
  const y = geographic ? Math.floor((90 - lat) / 180 * 2 ** z)
    : Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z);
  return url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

function KindIcon({ kind }: { kind: string }) {
  if (kind === 'terrain') return <TerrainArt/>;
  if (kind === '3dtiles' || kind === 'model') return <BuildingsArt/>;
  if (['geojson', 'kml', 'wfs', 'czml', 'drawing'].includes(kind)) return <VectorArt/>;
  if (['xyz', 'tms', 'osm', 'wms', 'wmts', 'arcgis'].includes(kind)) return <ImageryArt/>;
  return <LayersIcon size={18}/>;
}

function Thumb({ layer }: { layer: LayerState }) {
  const [failed, setFailed] = useState(false);
  const src = failed ? null : previewUrl(layer);
  return <span className="layer-thumb">
    {src ? <img src={src} alt="" loading="lazy" onError={() => setFailed(true)}/> : <KindIcon kind={String(layer.layer_type)}/>}
  </span>;
}

function LayerCard({ layer, selected, loading, menuOpen, onSelect, onToggle, onOpacity, onMenu, actions, children }: {
  layer: LayerState; selected: boolean; loading: boolean; menuOpen: boolean;
  onSelect: () => void; onToggle: () => void; onOpacity: (v: number) => void; onMenu: () => void;
  actions: CardAction[]; children?: React.ReactNode;
}) {
  const saved = Boolean(sourceIdOf(layer));
  // Opacity means nothing for terrain - Cesium draws terrain or it does not.
  const hasOpacity = layer.layer_type !== 'terrain';
  return <div className={`layer-card ${selected ? 'selected' : ''} ${layer.visible ? '' : 'dimmed'}`}
    onClick={e => { e.stopPropagation(); onSelect(); }}>
    <div className="flex items-start gap-2.5">
      <Thumb layer={layer}/>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1">
          <span className="truncate font-medium" title={layer.name}>{layer.name}</span>
          {loading && <BrandLoader size={12}/>}
          {/* The padlock is the only thing on the row saying "this one outlives the workspace". */}
          {saved && <span title="Saved map source — changes here are kept for every workspace" style={{color:'var(--muted)'}}><Lock size={11}/></span>}
        </div>
        <div className="truncate text-2xs" style={{color:'var(--muted)'}} title={subtitleOf(layer)}>
          {loading ? 'Loading…' : subtitleOf(layer)}
        </div>
        {hasOpacity && <div className="mt-1 flex items-center gap-2">
          <input className="layer-opacity min-w-0 flex-1" type="range" min="0" max="1" step=".05" value={layer.opacity}
            aria-label={`Opacity of ${layer.name}`} onClick={e => e.stopPropagation()} onChange={e => onOpacity(Number(e.target.value))}/>
          <span className="w-8 text-end text-2xs tabular-nums" style={{color:'var(--muted)'}}>{Math.round(layer.opacity * 100)}%</span>
        </div>}
      </div>
      <div className="flex flex-col items-center gap-1">
        <button className="layer-eye" aria-pressed={layer.visible} title={layer.visible ? 'Hide' : 'Show'}
          onClick={e => { e.stopPropagation(); onToggle(); }}>{layer.visible ? <Eye size={15}/> : <EyeOff size={15}/>}</button>
        <span className="relative">
          <button className="layer-eye" title="More actions" aria-haspopup="menu" aria-expanded={menuOpen}
            onClick={e => { e.stopPropagation(); onMenu(); }}><MoreVertical size={15}/></button>
          {menuOpen && <div role="menu" className="layer-menu" onClick={e => e.stopPropagation()}>
            {actions.map(a => <button key={a.label} role="menuitem" style={a.danger ? {color:'var(--danger)'} : undefined}
              onClick={() => { onMenu(); a.run(); }}>{a.icon}{a.label}</button>)}
          </div>}
        </span>
      </div>
    </div>
    {children}
  </div>;
}

/**
 * The configured default imagery (OpenStreetMap, or the internal TMS offline). It is `__base__`, so
 * by the `__` rule it is in no layer list, workspace or undo - which also left no way to switch it
 * off. Nothing else about it is editable here: it is configuration (config.yaml), not a source.
 * Absent when the bundled fallback imagery was used instead, which is not a managed layer.
 */
export function BaseMapCard() {
  const [visible, setVisible] = useState(() => { try { return localStorage.getItem(BASE_MAP_KEY) !== 'off'; } catch { return true; } });
  // The map's Map/Satellite switch flips the same layer; follow it rather than keep a stale copy.
  useEffect(() => {
    const sync = () => { try { setVisible(localStorage.getItem(BASE_MAP_KEY) !== 'off'); } catch { /* storage unavailable */ } };
    window.addEventListener(BASE_MAP_EVENT, sync);
    return () => window.removeEventListener(BASE_MAP_EVENT, sync);
  }, []);
  if (!CesiumManager.instance?.layers.has('__base__')) return null;
  const offline = runtimeConfig.mapMode === 'offline';
  const layer: LayerState = {
    id: '__base__', name: offline ? 'Internal base map' : 'OpenStreetMap', layer_type: offline ? 'xyz' : 'osm',
    visible, opacity: 1, sort_order: -1000, config: { url: offline ? runtimeConfig.localTmsUrl : runtimeConfig.osmUrl },
  };
  return <div className={`layer-card ${visible ? '' : 'dimmed'}`}>
    <div className="flex items-center gap-2.5">
      <Thumb layer={layer}/>
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">{layer.name}</div>
        <div className="truncate text-2xs" style={{color:'var(--muted)'}} title="Default base map from config/config.yaml. Remembered in this browser.">
          Street map · default base map
        </div>
      </div>
      <button className="layer-eye" aria-pressed={visible} title={visible ? 'Hide' : 'Show'} onClick={() => setBaseMapVisible(!visible)}>
        {visible ? <Eye size={15}/> : <EyeOff size={15}/>}
      </button>
    </div>
  </div>;
}

/** Fired whenever the default base map is switched, so every control showing it can follow. */
export const BASE_MAP_EVENT = 'geoworkstation:basemap';

export function setBaseMapVisible(visible: boolean) {
  CesiumManager.instance?.layers.setVisible('__base__', visible);
  try { localStorage.setItem(BASE_MAP_KEY, visible ? 'on' : 'off'); } catch { /* storage unavailable: applies to this session only */ }
  window.dispatchEvent(new Event(BASE_MAP_EVENT));
}

const IMPORT_COLOUR: Record<string, string> = {
  published: 'var(--muted)', ready: 'var(--accent)', nothing_to_publish: 'var(--muted)',
  processing: 'var(--accent)', received: 'var(--muted)', rejected: 'var(--danger)', failed: 'var(--danger)',
};

/**
 * The last few imported bundles. A rejected bundle never becomes a layer, so without this list the
 * only evidence of "the package we carried across was refused" would be a log on the server.
 */
function ImportList({ imports }: { imports: GeodataImport[] }) {
  return <details className="rounded border" style={{borderColor:'var(--border)'}} open={imports.some(i => i.state === 'rejected' || i.state === 'failed')}>
    <summary className="cursor-pointer px-2 py-1.5 font-semibold" style={{background:'var(--panel2)'}}>Data imports</summary>
    <ul className="space-y-1.5 p-2">
      {imports.slice(0, 5).map(i => <li key={i.bundle_file}>
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-2xs" title={i.bundle_file}>{i.bundle_file}</span>
          {/* State is spelled out, never carried by colour alone. */}
          <span className="badge" style={{color: IMPORT_COLOUR[i.state] ?? 'var(--muted)'}}>{i.state.replace(/_/g, ' ')}</span>
        </div>
        {i.error && <p className="mt-0.5" style={{color:'var(--danger)'}}>{i.error.code}: {i.error.message}<br/><span style={{color:'var(--muted)'}}>{i.error.hint}</span></p>}
        {(i.warnings ?? []).map(w => <p key={w} className="mt-0.5 text-2xs" style={{color:'var(--muted)'}}>{w}</p>)}
      </li>)}
    </ul>
  </details>;
}

/** Height-status colours as the building style draws them, for the legend. */
function styleLegend(style: any): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [cond, colour] of style?.color?.conditions ?? []) {
    const status = /'([a-z_]+)'/.exec(cond)?.[1] ?? 'unknown';
    const hex = /color\('([^']+)'/.exec(colour)?.[1];
    if (hex) out.push([status, hex]);
  }
  return out;
}

const HEIGHT_LABEL: Record<string, string> = {
  reported: 'height reported by the mapping source',
  modelled: 'height from a machine-learning dataset',
  estimated_from_floors: 'estimated: floors × 3 m',
  unknown: 'no height data: nominal block',
};

/**
 * Where an imported layer came from, in words an operator can check: what the data is, which
 * release, where it covers, who must be credited, under which licence, and which bundle it arrived
 * in. Collapsed by default so a long layer list stays scannable.
 */
function Provenance({ layer, imports }: { layer: LayerState; imports: GeodataImport[] }) {
  const p = layer.metadata?.provenance as Record<string, any>;
  const inputs = Object.entries((p.inputs ?? {}) as Record<string, any>);
  const imp = imports.find(i => i.bundle_id === p.bundle_id);
  const bbox = (p.coverage_bbox ?? []) as number[];
  const legend = layer.layer_type === '3dtiles' ? styleLegend(layer.config.style) : [];
  const counts = (p.result ?? {}) as Record<string, number>;
  return <details className="mt-1.5" onClick={e => e.stopPropagation()}>
    <summary className="cursor-pointer text-2xs" style={{color:'var(--muted)'}}>Source &amp; licence</summary>
    <dl className="mt-1 grid gap-x-2 gap-y-0.5 text-2xs" style={{gridTemplateColumns:'auto 1fr'}}>
      <dt style={{color:'var(--muted)'}}>Source</dt>
      <dd>{p.source ?? inputs.map(([name, i]) => `${i.product ?? name} (${i.dataset_version})`).join('; ')}</dd>
      <dt style={{color:'var(--muted)'}}>Release</dt>
      <dd>{String(p.release_date ?? '-')}{layer.config.geodata?.release ? ` · build ${layer.config.geodata.release}` : ''}</dd>
      <dt style={{color:'var(--muted)'}}>Coverage</dt>
      <dd>{bbox.length === 4 ? `lat ${bbox[1]}…${bbox[3]}, lon ${bbox[0]}…${bbox[2]}` : '-'}</dd>
      <dt style={{color:'var(--muted)'}}>Attribution</dt>
      <dd>{String(p.attribution ?? '-')}</dd>
      <dt style={{color:'var(--muted)'}}>Licence</dt>
      <dd>{p.license?.name} ({p.license?.id})
        {p.feature_licenses && <> · per feature: {Object.entries(p.feature_licenses).map(([k, v]) => `${k} ${v}`).join(', ')}</>}</dd>
      {p.surface_model && <><dt style={{color:'var(--muted)'}}>Heights</dt>
        <dd><strong>{p.surface_model}</strong>{p.surface_model === 'DSM' ? ' — includes buildings and trees, not bare earth' : ''}; {String(p.vertical_datum_output ?? '')}</dd></>}
      {!p.surface_model && p.vertical_datum_output && <><dt style={{color:'var(--muted)'}}>Heights</dt><dd>{String(p.vertical_datum_output)}</dd></>}
      {p.analysis_note && <><dt style={{color:'var(--muted)'}}>Note</dt><dd>{String(p.analysis_note)}</dd></>}
      <dt style={{color:'var(--muted)'}}>Import</dt>
      <dd>{p.bundled ? 'delivered with the installation, data/bundled (no import)'
        : `${p.bundle_file} (#${p.bundle_sequence}, signed by ${p.signed_by}) · ${imp ? imp.state.replace(/_/g, ' ') : 'status unavailable'}`}</dd>
    </dl>
    {legend.length > 0 && <ul className="mt-1 space-y-0.5 text-2xs">
      {legend.map(([status, hex]) => <li key={status} className="flex items-center gap-1.5">
        <span className="inline-block h-2.5 w-2.5 rounded-sm border" style={{background: hex, borderColor:'var(--border)'}}/>
        <span>{HEIGHT_LABEL[status] ?? status}{counts[status] !== undefined ? ` — ${counts[status]}` : ''}</span>
      </li>)}
    </ul>}
  </details>;
}
