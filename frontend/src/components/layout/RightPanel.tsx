import { PanelRightClose } from 'lucide-react';
import { useWorkstationStore } from '@/store/workstationStore';
import { LayerTree } from '@/components/panels/LayerTree';
import { ModelCatalog } from '@/components/panels/ModelCatalog';
import { PropertiesPanel } from '@/components/panels/PropertiesPanel';
import { ScenarioStudio } from '@/components/scenario/ScenarioStudio';
import { HistoryPanel } from '@/components/panels/HistoryPanel';
import { AnalysisPanel } from '@/components/panels/AnalysisPanel';
import { SymbologyPanel } from '@/components/panels/SymbologyPanel';
import { PanelIntro } from '@/components/layout/PanelIntro';

/**
 * The inspector: one task panel at a time, docked on the trailing edge.
 *
 * Its tab labels are deliberately the panel ids in lower case, capitalised by CSS rather than in
 * the markup. The accessible name is therefore the id, which is what the browser test suites
 * address panels by — retyping the text here silently breaks five of them, and a passing suite is
 * worth more than title case in the DOM.
 */

/** What each tab is for, shown on hover. */
const TABS: Array<{ id: typeof tabOrder[number]; tip: string }> = [
  { id: 'layers', tip: 'Turn layers on and off, reorder them, change opacity, zoom to them' },
  { id: 'properties', tip: 'Inspect, rename, reshape, move or delete the selected feature' },
  { id: 'models', tip: 'Browse 3D models and place them on the globe' },
  { id: 'scenario', tip: 'Build a time-animated movement scenario and play it back' },
  { id: 'symbology', tip: 'Build any MIL-STD-2525C tactical symbol with cascading dropdowns, and place it on the map' },
  { id: 'analysis', tip: 'Terrain profile, line of sight, viewshed, slope and trafficability, dead ground, observer coverage, terrain-aware routing' },
  { id: 'history', tip: 'Everything you have drawn, moved, reshaped or deleted — with undo' },
  { id: 'features', tip: 'How feature selection and the spatial feature API work' },
  { id: 'data', tip: 'How data sources are represented in this workspace' },
];
const tabOrder = ['layers', 'properties', 'models', 'scenario', 'symbology', 'analysis', 'history', 'features', 'data'] as const;

export function RightPanel() {
  const rightPanelOpen = useWorkstationStore(s => s.rightPanelOpen);
  const activePanel = useWorkstationStore(s => s.activePanel);
  const setActivePanel = useWorkstationStore(s => s.setActivePanel);
  const setRightPanelOpen = useWorkstationStore(s => s.setRightPanelOpen);
  const layers = useWorkstationStore(s => s.layers);

  if (!rightPanelOpen) return null;

  return (
    <aside
      aria-label="Inspector"
      className="panel row-start-2 flex min-h-0 flex-col border-s"
      style={{ width: 'var(--w-inspector)', borderColor: 'var(--border)' }}
    >
      <div
        className="flex shrink-0 items-center gap-2 border-b px-3"
        style={{ height: 38, borderColor: 'var(--border)', background: 'var(--shell)' }}
      >
        <span className="text-2xs font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>
          Inspector
        </span>
        <button className="rail-button ml-auto" style={{ height: 26, width: 26 }}
          title="Close the inspector" onClick={() => setRightPanelOpen(false)}>
          <PanelRightClose size={15}/>
        </button>
      </div>

      {/*
        Wrapped rather than scrolled sideways. Nine tabs do not fit across 360px, and a horizontal
        scroller hides the last three behind a gesture nobody discovers — the panel looked as
        though it had six tabs.
      */}
      <div
        className="flex shrink-0 flex-wrap items-end gap-0.5 border-b px-2 pt-1"
        style={{ borderColor: 'var(--border)', background: 'var(--shell)' }}
      >
        {TABS.map(tab => (
          <button
            key={tab.id}
            title={tab.tip}
            className={`tab ${activePanel === tab.id ? 'active' : ''}`}
            onClick={() => setActivePanel(tab.id)}
          >
            {tab.id}
          </button>
        ))}
      </div>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-auto">
        {activePanel === 'symbology' && <SymbologyPanel/>}
        {activePanel === 'layers' && <LayerTree/>}
        {activePanel === 'models' && <ModelCatalog/>}
        {activePanel === 'scenario' && <ScenarioStudio/>}
        {activePanel === 'properties' && <PropertiesPanel/>}
        {activePanel === 'features' && (
          <div className="p-3 text-xs">
            <PanelIntro
              title="Features"
              summary="Features are the individual shapes and models in this workspace."
              steps={[
                'Click anything on the globe to select it; the Properties tab then shows its details.',
                'Drawings and placed models are saved to PostGIS when you save the workspace.',
                'Saved features can also be queried directly by bounding box from the API.',
              ]}
            />
            <p className="mt-3" style={{ color: 'var(--muted)' }}>
              Programmatic access: <code>GET /api/features?workspace_id=…&amp;bbox=minLon,minLat,maxLon,maxLat</code>
            </p>
          </div>
        )}
        {activePanel === 'data' && (
          <div className="p-3 text-xs">
            <PanelIntro
              title="Data sources"
              summary="Every layer in this workspace, and where its data comes from."
              steps={[
                'Use Add Data in the top toolbar to connect a service or import a file.',
                'Supported: WMS, WMTS, WFS, XYZ/TMS, ArcGIS REST, 3D Tiles, GeoJSON, KML/KMZ, CZML, GPX, CSV.',
                'WMS/WFS/WMTS requests are proxied through the backend, which avoids browser CORS errors.',
              ]}
            />
            <div className="mt-3 space-y-1">
              {layers.length === 0 && <p style={{ color: 'var(--muted)' }}>No layers yet.</p>}
              {layers.map(layer => (
                <div key={layer.id} className="card flex items-center gap-2 p-2">
                  <span className="badge">{layer.layer_type}</span>
                  <span className="min-w-0 flex-1 truncate">{layer.name}</span>
                  <span className="truncate text-2xs" style={{ color: 'var(--muted)', maxWidth: 140 }}>
                    {String(layer.config?.url ?? (layer.config?.data ? 'imported file' : ''))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
        {activePanel === 'analysis' && <AnalysisPanel/>}
        {activePanel === 'history' && <HistoryPanel/>}
      </div>
    </aside>
  );
}
