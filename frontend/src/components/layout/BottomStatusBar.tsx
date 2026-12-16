import * as Cesium from 'cesium';
import { CesiumManager } from '@/cesium/CesiumManager';
import { BUNDLED_FIX } from '@/cesium/mapSources';
import { runtimeConfig } from '@/config/runtime';
import { useMapReadoutStore } from '@/store/mapReadoutStore';
import { useWorkstationStore } from '@/store/workstationStore';
import { formatCoordinate } from '@/utils/coordinates';
import { BrandLoader } from '@/components/layout/BrandMark';

/*
 * The cursor readout used to carry its own copy of the format switch. It now calls the shared
 * formatter, which is what lets MGRS and GARS appear here, in the coordinate tools and in the
 * search box at the same time — and stops the three of them disagreeing the next time one of them
 * gets a rounding fix.
 */

/**
 * A short description of whatever is selected, for the status bar.
 *
 * Selection used to be invisible until the Properties tab was opened. The globe now draws a ring
 * around the selected feature, and this says what it is in words as well.
 */
function describeSelection(id: string) {
  const entity = CesiumManager.instance?.viewer.entities.getById(id);
  if (!entity) return id;
  const now = Cesium.JulianDate.now();
  const kind = entity.properties?.kind?.getValue(now);
  const sidc = entity.properties?.sidc?.getValue(now);
  if (kind === 'symbol' && typeof sidc === 'string') return `symbol ${sidc}`;
  if (entity.name) return entity.name;
  const drawMode = entity.properties?.drawMode?.getValue(now);
  return String(drawMode ?? kind ?? id);
}

const Stat = ({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) => (
  <span className="stat">
    <span className="stat-key">{label}</span>
    <span className={`stat-value ${mono ? 'font-mono' : ''}`}>{value}</span>
  </span>
);

/**
 * The status strip: where the pointer is, what the camera is doing, and whether we are connected.
 *
 * The only component subscribed to per-frame map readouts. Every value here comes from
 * `mapReadoutStore` rather than the main workstation store, which is what keeps a pointer move
 * from re-rendering the toolbars and panels.
 *
 * The classification marking is configuration, never a default. An operations display that says
 * SECRET when nobody set it is worse than one that says nothing, so it appears only when
 * ui.classification in config/config.yaml is set to something.
 */
export function BottomStatusBar() {
  const mouse = useMapReadoutStore(s => s.mouse);
  const cameraAltitude = useMapReadoutStore(s => s.cameraAltitude);
  const mapScale = useMapReadoutStore(s => s.mapScale);
  const fps = useMapReadoutStore(s => s.fps);
  const baseMapsLoading = useWorkstationStore(s => s.baseMapsLoading);

  const coordinateSystem = useWorkstationStore(s => s.coordinateSystem);
  const connectionStatus = useWorkstationStore(s => s.connectionStatus);
  const toolMode = useWorkstationStore(s => s.toolMode);
  const toolHint = useWorkstationStore(s => s.toolHint);
  const selectedFeatureId = useWorkstationStore(s => s.selectedFeatureId);
  const bundledMissing = useWorkstationStore(s => s.bundledMissing);

  const statusColor = connectionStatus === 'connected' ? 'var(--success)'
    : connectionStatus === 'connecting' ? 'var(--warning)'
    : 'var(--danger)';

  return (
    <footer
      className="surface col-span-full flex items-center gap-4 border-t px-3"
      style={{ height: 'var(--h-status)', borderColor: 'var(--border)' }}
    >
      <span className="min-w-[280px] font-mono text-xs" title="Cursor position in the selected format — change it in Settings">
        {formatCoordinate(mouse.longitude, mouse.latitude, coordinateSystem)}
      </span>
      <Stat label="Alt" value={mouse.altitude == null ? '—' : `${mouse.altitude.toFixed(1)} m`}/>
      <Stat label="Datum" value={coordinateSystem}/>
      <Stat label="Camera" value={`${(cameraAltitude / 1000).toFixed(1)} km`}/>
      <Stat label="Scale" value={`1:${Math.max(1, Math.round(mapScale)).toLocaleString()}`}/>

      {selectedFeatureId && (
        <button
          className="badge max-w-[240px] truncate"
          style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}
          title="Open the Properties tab for the selected feature"
          onClick={() => useWorkstationStore.getState().setActivePanel('properties')}
        >
          Selected: {describeSelection(selectedFeatureId)}
        </button>
      )}
      {toolMode !== 'navigate' && (
        <span className="badge max-w-[320px] truncate" title={toolHint ?? undefined}>
          {toolHint ?? `${toolMode} mode`} · Esc to cancel
        </span>
      )}

      <span className="ml-auto flex items-center gap-4">
        {runtimeConfig.classification && (
          <span
            className="rounded px-2 py-0.5 text-2xs font-bold uppercase tracking-wider"
            title="Handling marking for this installation, set by ui.classification in config/config.yaml"
            style={{ background: 'var(--warning)', color: '#1a1207' }}
          >
            {runtimeConfig.classification}
          </span>
        )}
        {bundledMissing.length > 0 && (
          // Always on screen, because the symptom otherwise is a plausible-looking globe with no
          // terrain and the fallback imagery - which reads as "low detail", not as "broken build".
          <button
            className="badge"
            style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}
            title={`Missing from this installation: ${bundledMissing.join(', ')}.\n`
              + `On the build PC run ${BUNDLED_FIX}, then copy data/bundled to the server. Details in Layers.`}
            onClick={() => useWorkstationStore.getState().setActivePanel('layers')}
          >
            Bundled data missing ({bundledMissing.length})
          </button>
        )}
        {baseMapsLoading && (
          <span className="flex items-center gap-1.5 text-xs" role="status" title="Connecting the base maps and loading their first tiles">
            <BrandLoader size={13} label="Loading base maps"/>Loading base maps
          </span>
        )}
        {fps ? <Stat label="" value={`${fps} FPS`}/> : null}
        <span className="flex items-center gap-1.5 text-xs">
          <i className="h-2 w-2 rounded-full" style={{ background: statusColor }}/>{connectionStatus}
        </span>
      </span>
    </footer>
  );
}
