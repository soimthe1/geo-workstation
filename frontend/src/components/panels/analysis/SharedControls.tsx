import { Crosshair, Trash2, Users } from 'lucide-react';
import { ToolGuide } from '@/components/layout/ToolGuide';
import type { TerrainWorkspace } from '@/components/panels/useTerrainWorkspace';

/**
 * The patch of ground the raster tools work on.
 *
 * Every one of them — slope, dead ground, coverage, routing — reads the same sampled grid, so it
 * is defined once here rather than being re-entered per tool.
 */
export function AreaOfInterestCard({ ws }: { ws: TerrainWorkspace }) {
  const { centre, radiusKm, resolution, cellSize, grid } = ws;

  return (
    <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-center gap-2"><Crosshair size={14}/><b>Area of interest</b></div>
      <ToolGuide
        answers="Which patch of ground the tools below examine. Set it once; every tool reuses it."
        steps={[
          'Press "Set area", then click the middle of the ground you care about.',
          'Choose a radius. The square analysed is twice the radius on each side.',
          'Choose a detail level. Finer detail gives sharper edges but takes longer to sample.',
          'Press "Sample terrain". The elevations are fetched once and shared by every tool.',
          'Change the radius or centre and the grid re-samples automatically on the next run.',
        ]}
        caveats={[
          'A large radius at high detail can take tens of seconds and hammers the terrain server.',
          'Nothing smaller than one cell can be resolved — a 4 m gully will not show in a 125 m cell.',
        ]}
      />

      <div className="mt-2 flex gap-1">
        <button className="tool-button active flex-1" disabled={!!ws.busy} onClick={ws.pickCentre}
          title="Click a point on the globe to centre the analysis area">
          {centre ? 'Move area' : 'Set area'}
        </button>
        <button className="tool-button flex-1" disabled={!!ws.busy || !centre}
          onClick={() => ws.run('Sampling terrain', async () => { await ws.sampleArea(); })}
          title="Fetch elevations for the area now, so the tools below run instantly">
          Sample terrain
        </button>
      </div>

      <label className="mt-2 block">
        <span className="label">Radius ({radiusKm} km — a {(radiusKm * 2).toFixed(0)} km square)</span>
        <input type="range" min="1" max="25" value={radiusKm} className="w-full"
          onChange={e => ws.setRadiusKm(Number(e.target.value))}/>
      </label>

      <label className="mt-1 block">
        <span className="label">Detail ({resolution} × {resolution} cells, {cellSize.toFixed(0)} m each)</span>
        <input type="range" min="48" max="160" step="16" value={resolution} className="w-full"
          onChange={e => ws.setResolution(Number(e.target.value))}/>
      </label>

      <div className="mt-1" style={{ color: 'var(--muted)' }}>
        {!centre && 'No area set yet.'}
        {centre && !grid && <>Centred on <b className="font-mono">{centre.latitude.toFixed(4)}, {centre.longitude.toFixed(4)}</b> — not sampled yet.</>}
        {centre && grid && <>Sampled {grid.cols} × {grid.rows} cells at {grid.cellWidth.toFixed(0)} m.</>}
        {ws.gridStale && <> Settings have changed since — the next tool you run will re-sample.</>}
      </div>
    </section>
  );
}

/**
 * Observation posts. Shared by dead ground, coverage and route exposure.
 */
export function ObserversCard({ ws }: { ws: TerrainWorkspace }) {
  const { observers } = ws;

  return (
    <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-center gap-2"><Users size={14}/><b>Observers ({observers.length})</b></div>
      <ToolGuide
        answers="The eyes doing the looking — sentries, sensors, radars, an enemy overwatch position."
        steps={[
          'Set the height first: how far the eye or sensor sits above the ground at that spot.',
          'Press "Add observer", then click the position on the map. Repeat for each one.',
          'Adjust an observer\'s height afterwards with its own slider; the map marker updates.',
          'Then run dead ground, coverage or route exposure — they all use this list.',
        ]}
        caveats={[
          'Height is above the ground, not above sea level. A 10 m mast on a 300 m hill is 10, not 310.',
          'Every observer added multiplies the work: coverage over ten observers takes ten sweeps.',
        ]}
      />

      <label className="mt-2 block">
        <span className="label">Height for the next observer ({ws.observerHeight} m above ground)</span>
        <input type="range" min="1" max="300" value={ws.observerHeight} className="w-full"
          onChange={e => ws.setObserverHeight(Number(e.target.value))}/>
      </label>

      <div className="mt-1 flex gap-1">
        <button className="tool-button active flex-1" disabled={!!ws.busy} onClick={ws.addObserver}
          title="Click a position on the globe to place an observation post">Add observer</button>
        <button className="tool-button" disabled={!observers.length} onClick={ws.clearObservers}
          title="Remove every observer">Clear all</button>
      </div>

      {observers.length === 0 ? (
        <p className="mt-1" style={{ color: 'var(--muted)' }}>
          None placed. Dead ground and coverage need at least one.
        </p>
      ) : (
        <ul className="mt-2 space-y-1">
          {observers.map(observer => (
            <li key={observer.id} className="rounded border p-1" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center gap-2">
                <b className="shrink-0">{observer.label}</b>
                <span className="min-w-0 flex-1 truncate font-mono" style={{ color: 'var(--muted)' }}>
                  {observer.latitude.toFixed(4)}, {observer.longitude.toFixed(4)}
                </span>
                <button className="shrink-0" title={`Remove ${observer.label}`}
                  onClick={() => ws.removeObserver(observer.id)}>
                  <Trash2 size={12} style={{ color: 'var(--danger)' }}/>
                </button>
              </div>
              <label className="mt-0.5 flex items-center gap-2">
                <span className="shrink-0" style={{ color: 'var(--muted)' }}>+{observer.height} m</span>
                <input type="range" min="1" max="300" value={observer.height} className="min-w-0 flex-1"
                  onChange={e => ws.setObserverHeightAt(observer.id, Number(e.target.value))}/>
              </label>
            </li>
          ))}
        </ul>
      )}

      <label className="mt-2 block">
        <span className="label">What is being looked for ({ws.targetHeight} m tall)</span>
        <input type="range" min="0" max="20" value={ws.targetHeight} className="w-full"
          onChange={e => ws.setTargetHeight(Number(e.target.value))}/>
        <span style={{ color: 'var(--muted)' }}>
          0 m = bare ground, 2 m = a person, 3 m = a vehicle. Taller targets are seen from further.
        </span>
      </label>
    </section>
  );
}
