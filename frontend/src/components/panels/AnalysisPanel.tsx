import { useState } from 'react';
import * as Cesium from 'cesium';
import { Eye, EyeOff, GitCompare, Mountain, Radar, Ruler, Target, TriangleAlert } from 'lucide-react';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { geographicCentroid } from '@/cesium/markers';
import { importFile } from '@/cesium/importers/Importers';
import type { ElevationProfile, LineOfSightResult, ViewshedResult } from '@/cesium/TerrainAnalysis';
import { MeasurementManager, formatArea, formatBearing, formatDistance } from '@/cesium/MeasurementManager';
import { useWorkstationStore } from '@/store/workstationStore';
import { PanelIntro } from '@/components/layout/PanelIntro';
import { ToolGuide } from '@/components/layout/ToolGuide';
import { GroundSection } from '@/components/panels/analysis/GroundSection';
import { RouteSection } from '@/components/panels/analysis/RouteSection';
import { selectedPositions, useTerrainWorkspace } from '@/components/panels/useTerrainWorkspace';

type Section = 'terrain' | 'ground' | 'routes' | 'geometry' | 'scenario';

/** Terrain cross-section, optionally with the sight line drawn over it. */
function ProfileChart({ profile, sightLine }: { profile: ElevationProfile; sightLine?: number[] }) {
  const width = 320, height = 110;
  const { samples, totalDistance } = profile;
  if (samples.length < 2) return null;

  const heights = sightLine ? [...samples.map(s => s.height), ...sightLine] : samples.map(s => s.height);
  const low = Math.min(...heights), high = Math.max(...heights);
  const span = Math.max(high - low, 1);
  const x = (d: number) => (d / (totalDistance || 1)) * width;
  const y = (h: number) => height - ((h - low) / span) * (height - 10) - 5;

  const ground = samples.map(s => `${x(s.distance).toFixed(1)},${y(s.height).toFixed(1)}`).join(' ');
  const sight = sightLine
    ? samples.map((s, i) => `${x(s.distance).toFixed(1)},${y(sightLine[i]).toFixed(1)}`).join(' ') : null;

  return (
    <div className="mt-2">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" style={{ height: 120 }} preserveAspectRatio="none">
        <polygon points={`0,${height} ${ground} ${width},${height}`} fill="var(--accent)" opacity="0.25"/>
        <polyline points={ground} fill="none" stroke="var(--accent)" strokeWidth="1.5"/>
        {sight && <polyline points={sight} fill="none" stroke="#ffd54a" strokeWidth="1.5" strokeDasharray="4 3"/>}
      </svg>
      <div className="flex justify-between text-2xs" style={{ color: 'var(--muted)' }}>
        <span>0</span>
        <span>{profile.minHeight.toFixed(0)}–{profile.maxHeight.toFixed(0)} m</span>
        <span>{formatDistance(totalDistance)}</span>
      </div>
    </div>
  );
}

export function AnalysisPanel() {
  const setToast = useWorkstationStore(s => s.setToast);
  const currentScenario = useWorkstationStore(s => s.currentScenario);
  const workspaceId = useWorkstationStore(s => s.workspaceId);
  const selectedFeatureId = useWorkstationStore(s => s.selectedFeatureId);

  const [section, setSection] = useState<Section>('terrain');
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState<ElevationProfile | null>(null);
  const [los, setLos] = useState<LineOfSightResult | null>(null);
  const [viewshed, setViewshed] = useState<ViewshedResult | null>(null);
  const [viewshedRadius, setViewshedRadius] = useState(10);
  const [observerHeight, setObserverHeight] = useState(2);
  const [ringSpec, setRingSpec] = useState('1,2,5,10');
  const [comparison, setComparison] = useState<any[]>([]);
  const [actual, setActual] = useState<any>(null);

  const manager = CesiumManager.instance;
  const terrainIsFlat = !manager?.analysis.hasRealTerrain;
  const workspace = useTerrainWorkspace(manager);

  const toDegrees = (p: Cesium.Cartesian3) => {
    const c = Cesium.Cartographic.fromCartesian(p);
    return { longitude: Cesium.Math.toDegrees(c.longitude), latitude: Cesium.Math.toDegrees(c.latitude) };
  };

  // ------------------------------------------------------------------ terrain

  const runProfile = async (source: 'selection' | 'scenario') => {
    const points = source === 'selection'
      ? selectedPositions()?.positions.map(toDegrees) ?? null
      : currentScenario?.entities[0]?.waypoints.map(w => ({ longitude: w.longitude, latitude: w.latitude })) ?? null;
    if (!points || points.length < 2) {
      setToast({ type: 'info', message: source === 'selection'
        ? 'Select a line or polygon on the map first (Draw → Polyline).'
        : 'Load or build a scenario with at least two waypoints first.' });
      return;
    }
    setBusy(true); setLos(null);
    try { setProfile(await manager!.analysis.profile(points)); }
    catch (e) { setToast({ type: 'error', message: `Terrain sampling failed: ${String(e)}` }); }
    finally { setBusy(false); }
  };

  const runLineOfSight = async () => {
    if (!manager) return;
    setBusy(true);
    try {
      const a = await manager.pickPoint('Click the OBSERVER position. Esc to cancel.');
      if (!a) return;
      const b = await manager.pickPoint('Now click the TARGET position. Esc to cancel.');
      if (!b) return;
      const from = toDegrees(a), to = toDegrees(b);
      const result = await manager.analysis.lineOfSight(from, to, observerHeight, 2);
      setLos(result);
      setViewshed(null);
      setProfile({
        samples: result.samples, totalDistance: result.distance,
        minHeight: Math.min(...result.samples.map(s => s.height)),
        maxHeight: Math.max(...result.samples.map(s => s.height)),
        ascent: 0, descent: 0, maxGrade: 0,
      });
      manager.analysis.drawSightLine(from, to, result);
    } catch (e) { setToast({ type: 'error', message: `Line of sight failed: ${String(e)}` }); }
    finally { setBusy(false); }
  };

  const runViewshed = async () => {
    if (!manager) return;
    setBusy(true);
    try {
      const point = await manager.pickPoint('Click the OBSERVER position. Esc to cancel.');
      if (!point) return;
      const result = await manager.analysis.viewshed(toDegrees(point), viewshedRadius * 1000, {
        observerHeight, rays: 72, steps: 40,
      });
      setViewshed(result);
      setLos(null);
      manager.analysis.clearSightLine();
      manager.analysis.drawViewshed(result);
    } catch (e) { setToast({ type: 'error', message: `Viewshed failed: ${String(e)}` }); }
    finally { setBusy(false); }
  };

  // ------------------------------------------------------------------ geometry

  const selection = selectedPositions();
  const stats = selection && selection.positions.length >= 2 ? (() => {
    const positions = selection.positions;
    const length = MeasurementManager.geodesicDistance(positions);
    const bounds = Cesium.Rectangle.fromCartesianArray(positions);
    // Geographic mean rather than a bounding-sphere centre, which for a large shape sits inside
    // the Earth and biases the reported position.
    const c = Cesium.Cartographic.fromCartesian(geographicCentroid(positions));
    return {
      vertices: positions.length,
      length,
      area: selection.closed ? MeasurementManager.polygonArea(positions) : null,
      perimeter: selection.closed
        ? MeasurementManager.geodesicDistance([...positions, positions[0]]) : null,
      bearing: MeasurementManager.bearing(positions[0], positions.at(-1)!),
      centroid: { longitude: Cesium.Math.toDegrees(c.longitude), latitude: Cesium.Math.toDegrees(c.latitude) },
      width: Cesium.Math.toDegrees(bounds.east - bounds.west),
      heightSpan: Cesium.Math.toDegrees(bounds.north - bounds.south),
    };
  })() : null;

  const drawRings = async () => {
    if (!manager) return;
    const radii = ringSpec.split(',').map(v => Number(v.trim()) * 1000).filter(v => v > 0);
    if (!radii.length) { setToast({ type: 'error', message: 'Enter ring distances in km, e.g. 1,2,5,10' }); return; }
    const point = await manager.pickPoint('Click the centre for the range rings. Esc to cancel.');
    if (!point) return;
    manager.analysis.drawRangeRings(toDegrees(point), radii);
    setToast({ type: 'success', message: `${radii.length} range rings drawn.` });
  };

  // ------------------------------------------------------------------ scenario

  const compareScenarios = async () => {
    if (!workspaceId) { setToast({ type: 'info', message: 'Save or open a workspace first.' }); return; }
    setBusy(true);
    try {
      const list = await api.listScenarios(workspaceId);
      const rows = [];
      for (const item of list.slice(0, 10)) {
        const full = await api.getScenario(item.id);
        rows.push({ id: item.id, name: item.name, ...(await api.scenarioMetrics(full.scenario)) });
      }
      setComparison(rows);
      if (!rows.length) setToast({ type: 'info', message: 'No saved scenarios in this workspace yet.' });
    } catch (e) { setToast({ type: 'error', message: String(e) }); }
    finally { setBusy(false); }
  };

  const compareActual = async (file: File) => {
    const planned = currentScenario?.entities[0]?.waypoints.map(w => [w.longitude, w.latitude]) ?? [];
    if (planned.length < 2) { setToast({ type: 'info', message: 'Load a scenario with a route first.' }); return; }
    setBusy(true);
    try {
      const imported = await importFile(file);
      if (imported.kind !== 'geojson') throw new Error('Track must resolve to GeoJSON (GPX, GeoJSON or CSV)');
      const features = imported.data.features || [imported.data];
      let coords: number[][] = [];
      for (const f of features) {
        if (f.geometry?.type === 'LineString') { coords = f.geometry.coordinates; break; }
        if (f.geometry?.type === 'Point') coords.push(f.geometry.coordinates);
      }
      if (coords.length < 2) throw new Error('No usable track found in that file');

      await manager?.layers.addGeoJSON('__actual-track__', {
        type: 'FeatureCollection',
        features: [{ type: 'Feature', properties: { name: 'Actual track' },
                     geometry: { type: 'LineString', coordinates: coords } }],
      }, { clampToGround: true });

      const toCartesian = (p: number[]) => Cesium.Cartesian3.fromDegrees(p[0], p[1]);
      const plannedLength = MeasurementManager.geodesicDistance(planned.map(toCartesian));
      const actualLength = MeasurementManager.geodesicDistance(coords.map(toCartesian));
      let worst = 0, total = 0;
      for (const p of planned) {
        const nearest = Math.min(...coords.map(a =>
          MeasurementManager.geodesicDistance([toCartesian(p), toCartesian(a)])));
        worst = Math.max(worst, nearest);
        total += nearest;
      }
      setActual({
        planned: plannedLength, actual: actualLength, difference: actualLength - plannedLength,
        mean: total / planned.length, worst, points: coords.length,
      });
    } catch (e) { setToast({ type: 'error', message: String(e) }); }
    finally { setBusy(false); }
  };

  // ------------------------------------------------------------------ render

  const tabs: Array<{ id: Section; label: string; tip: string }> = [
    { id: 'terrain', label: 'Terrain', tip: 'Elevation profile, line of sight and viewshed — questions about one line or one point' },
    { id: 'ground', label: 'Ground', tip: 'Slope and trafficability, dead ground, multi-observer coverage — questions about an area' },
    { id: 'routes', label: 'Routes', tip: 'Terrain-aware route planning and route exposure' },
    { id: 'geometry', label: 'Geometry', tip: 'Measurements of the selected feature, and range rings' },
    { id: 'scenario', label: 'Scenario', tip: 'Compare saved scenarios and planned versus actual tracks' },
  ];

  const needsElevation = section === 'terrain' || section === 'ground' || section === 'routes';

  return (
    <div className="space-y-3 p-3 text-xs">
      <PanelIntro
        title="Analysis"
        summary="Answers questions about the ground, your shapes, and your plans."
        steps={[
          'Terrain — one line or one point: how steep is this route, can A see B, what can be seen from here.',
          'Ground — a whole area: where can vehicles go, where can something hide, how well is it watched.',
          'Routes — the best way across the ground, and where that way is exposed.',
          'Geometry — length, area, perimeter, centroid of whatever you have selected, plus range rings.',
          'Scenario — compare saved plans against each other, or a plan against a recorded track.',
          'Every tool carries its own "How to use this" with steps and a colour key. Terrain, Ground and Routes need real elevation data; the rest work without it.',
        ]}
      />

      <div className="grid grid-cols-3 gap-1">
        {tabs.map(tab => (
          <button key={tab.id} title={tab.tip}
            className={`tool-button ${section === tab.id ? 'active' : ''}`}
            onClick={() => setSection(tab.id)}>{tab.label}</button>
        ))}
      </div>

      {needsElevation && terrainIsFlat && (
        <div className="flex gap-2 rounded border p-2" style={{ borderColor: 'var(--danger)' }}>
          <TriangleAlert size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--danger)' }}/>
          <div>
            <strong>No elevation data loaded</strong>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              The globe is using a smooth ellipsoid, so every height reads 0 m and nothing can
              block a view. Set <code>CESIUM_ION_TOKEN</code> in <code>.env</code> and
              <code> default_terrain_provider: cesium</code> in <code>config/config.yaml</code>,
              then restart the backend and reload.
            </p>
          </div>
        </div>
      )}

      {needsElevation && !terrainIsFlat && manager?.terrain.surfaceModel === 'DSM' && (
        <div className="flex gap-2 rounded border p-2" style={{ borderColor: 'var(--border)' }}>
          <TriangleAlert size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--muted)' }}/>
          <div>
            <strong>Terrain is a surface model (DSM)</strong>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              The active terrain includes buildings and trees. Line of sight and dead ground are
              computed over that surface, not bare earth: over built-up or wooded ground they show
              what the surface hides, which is not the same as what the ground hides.
            </p>
          </div>
        </div>
      )}

      {workspace.busy && (
        <div className="rounded border p-2" style={{ borderColor: 'var(--accent)', color: 'var(--accent)' }}>
          {workspace.busy}… this can take a moment on a large or detailed area.
        </div>
      )}

      {section === 'ground' && <GroundSection ws={workspace}/>}
      {section === 'routes' && <RouteSection ws={workspace}/>}

      {section === 'terrain' && (
        <>
          <label className="block">
            <span className="label">Observer height above ground ({observerHeight} m)</span>
            <input type="range" min="2" max="500" step="2" value={observerHeight}
              onChange={e => setObserverHeight(Number(e.target.value))} className="w-full"/>
          </label>

          <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2"><Mountain size={14}/><b>Elevation profile</b></div>
            <ToolGuide
              answers="How hard is this route to walk or drive? Draws the ground height along a line, sampled about every 50 m rather than only at your clicked points."
              steps={[
                'Draw a line on the map (Draw → Polyline) and leave it selected.',
                'Press "Profile selected line". The chart below is the side view of the ground.',
                'Read the climb and descent figures — those, not the distance, decide how tiring the move is.',
                'The steepest figure is a percentage grade: 10% is a noticeable hill, 30% is severe.',
              ]}
              caveats={['Sampled every 50 m, so a narrow ditch or embankment between samples will not appear.']}
            />
            <div className="mt-2 flex flex-wrap gap-1">
              <button className="tool-button active" disabled={busy} onClick={() => void runProfile('selection')}
                title="Sample along the line or polygon selected on the map">Profile selected line</button>
              <button className="tool-button" disabled={busy || !currentScenario} onClick={() => void runProfile('scenario')}
                title="Sample along the current scenario route">Profile scenario route</button>
            </div>
            {profile && (
              <>
                <ProfileChart profile={profile} sightLine={los?.sightLine}/>
                <div className="mt-2 grid grid-cols-2 gap-1">
                  <span>Length <b>{formatDistance(profile.totalDistance)}</b></span>
                  <span>Samples <b>{profile.samples.length}</b></span>
                  <span>Lowest <b>{profile.minHeight.toFixed(0)} m</b></span>
                  <span>Highest <b>{profile.maxHeight.toFixed(0)} m</b></span>
                  {!los && <>
                    <span>Climb <b>{profile.ascent.toFixed(0)} m</b></span>
                    <span>Descent <b>{profile.descent.toFixed(0)} m</b></span>
                    <span>Steepest <b>{profile.maxGrade.toFixed(1)}%</b></span>
                  </>}
                </div>
              </>
            )}
          </section>

          <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2">
              {los?.visible === false ? <EyeOff size={14}/> : <Eye size={14}/>}<b>Line of sight</b>
            </div>
            <ToolGuide
              answers="Can this position see that one? Tests a single sight line across the terrain, allowing for the curve of the Earth and atmospheric refraction."
              steps={[
                'Set the observer height above — the eye or antenna height, not the hill height.',
                'Press "Pick observer and target", click where you are, then click what you want to see.',
                'The result says clear or blocked, and where the ground first gets in the way.',
                'If it is blocked, the panel says how much higher the observer must be to clear it — that is your mast or vantage-point requirement.',
                'The chart above shows the ground in solid colour and the sight line as a yellow dashed line.',
              ]}
              legend={[
                { colour: '#42d392', label: 'Green line on the map', note: 'the view is clear' },
                { colour: '#d64541', label: 'Red line on the map', note: 'blocked; the marker is the first obstruction' },
              ]}
              caveats={[
                'Terrain only. Buildings, masts and trees are not modelled, so a "clear" result can still be blocked in reality.',
                'For radio rather than eyesight you also need Fresnel clearance, which is more than a bare line of sight.',
              ]}
            />
            <button className="tool-button active mt-2" disabled={busy} onClick={() => void runLineOfSight()}
              title="Click an observer position, then a target position">Pick observer and target</button>
            {los && (
              <div className="mt-2 rounded p-2" style={{
                background: los.visible ? 'color-mix(in srgb, #42d392 15%, transparent)'
                                        : 'color-mix(in srgb, var(--danger) 15%, transparent)' }}>
                <div className="font-semibold">{los.visible ? 'Clear line of sight' : 'Blocked by terrain'}</div>
                <div className="mt-1" style={{ color: 'var(--muted)' }}>
                  Separation {formatDistance(los.distance)}
                  {!los.visible && los.obstruction &&
                    <> · first blocked {formatDistance(los.obstruction.distance)} along</>}
                </div>
                {!los.visible && <div className="mt-1">Raise the observer about <b>{Math.ceil(los.clearanceDeficit)} m</b> to clear it.</div>}
              </div>
            )}
          </section>

          <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2"><Radar size={14}/><b>Viewshed</b></div>
            <ToolGuide
              answers="What can be seen from this one spot? Sweeps the full 360° and shades everything in view out to the range you set."
              steps={[
                'Set the observer height above.',
                'Set the range — how far out you care about.',
                'Press "Pick observer" and click the position on the map.',
                'Green is in view. The white circle is the range you asked for, so any gap inside it is ground this position cannot see.',
                'To check a whole network of positions rather than one, use Ground → Multi-observer coverage.',
              ]}
              legend={[
                { colour: '#42d392', label: 'Shaded green', note: 'visible from the observer' },
                { colour: '#ffffff', label: 'White circle', note: 'the range you requested' },
              ]}
              caveats={[
                'On flat ground from 2 m of eye height the view genuinely stops at about 5.8 km — that is the horizon, not a fault.',
                'A wide range with a fine sweep is slow. Start at 5–10 km.',
              ]}
            />
            <label className="mt-2 block">
              <span className="label">Range ({viewshedRadius} km)</span>
              <input type="range" min="1" max="50" value={viewshedRadius}
                onChange={e => setViewshedRadius(Number(e.target.value))} className="w-full"/>
            </label>
            <div className="flex gap-1">
              <button className="tool-button active" disabled={busy} onClick={() => void runViewshed()}
                title="Click a position on the globe to sweep from">Pick observer</button>
              <button className="tool-button" onClick={() => { manager?.analysis.clearViewshed(); setViewshed(null); }}
                title="Remove the viewshed overlay">Clear</button>
            </div>
            {viewshed && (
              <div className="mt-2 grid grid-cols-2 gap-1">
                <span>Visible <b>{(viewshed.visibleFraction * 100).toFixed(0)}%</b></span>
                <span>Observer ground <b>{viewshed.observer.groundHeight.toFixed(0)} m</b></span>
                <span>Furthest <b>{formatDistance(Math.max(...viewshed.rays.map(r => r.visibleDistance)))}</b></span>
                <span>Nearest cut-off <b>{formatDistance(Math.min(...viewshed.rays.map(r => r.visibleDistance)))}</b></span>
              </div>
            )}
          </section>
        </>
      )}

      {section === 'geometry' && (
        <>
          <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2"><Ruler size={14}/><b>Selected feature</b></div>
            {!selectedFeatureId && <p className="mt-1" style={{ color: 'var(--muted)' }}>Nothing selected. Click a shape on the map.</p>}
            {selectedFeatureId && !stats && <p className="mt-1" style={{ color: 'var(--muted)' }}>The selected feature has no measurable outline.</p>}
            {stats && (
              <div className="mt-2 grid grid-cols-2 gap-1">
                <span>Vertices <b>{stats.vertices}</b></span>
                <span>{stats.area ? 'Perimeter' : 'Length'} <b>{formatDistance(stats.perimeter ?? stats.length)}</b></span>
                {stats.area !== null && <span className="col-span-2">Area <b>{formatArea(stats.area)}</b></span>}
                <span>End-to-end bearing <b>{formatBearing(stats.bearing)}</b></span>
                <span>Extent <b>{stats.width.toFixed(3)}° × {stats.heightSpan.toFixed(3)}°</b></span>
                <span className="col-span-2">Centroid <b className="font-mono">
                  {stats.centroid.longitude.toFixed(5)}, {stats.centroid.latitude.toFixed(5)}</b></span>
              </div>
            )}
          </section>

          <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2"><Target size={14}/><b>Range rings</b></div>
            <ToolGuide
              answers="How far is that? Draws labelled distance circles around a point — sensor range, weapon reach, standoff, or a fuel radius."
              steps={[
                'Type the distances you want in kilometres, separated by commas.',
                'Press "Place rings", then click the centre point on the map.',
                'Each ring is labelled with its distance.',
              ]}
              caveats={['Rings are flat distance. They say nothing about whether the terrain lets you see or reach that far — use Viewshed or Routes for that.']}
            />
            <label className="mt-2 block">
              <span className="label">Distances in km, comma separated</span>
              <input className="input" value={ringSpec} onChange={e => setRingSpec(e.target.value)}/>
            </label>
            <div className="mt-2 flex gap-1">
              <button className="tool-button active" onClick={() => void drawRings()}
                title="Click a centre point on the globe">Place rings</button>
              <button className="tool-button" onClick={() => manager?.analysis.clearRangeRings()}
                title="Remove all range rings">Clear</button>
            </div>
          </section>
        </>
      )}

      {section === 'scenario' && (
        <>
          <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-2"><GitCompare size={14}/><b>Compare saved scenarios</b></div>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              Distance, duration and waypoint count for every scenario saved in this workspace,
              so alternatives can be judged side by side.
            </p>
            <button className="tool-button active mt-2" disabled={busy || !workspaceId} onClick={() => void compareScenarios()}
              title="Fetch and compare all saved scenarios">Compare</button>
            {comparison.length > 0 && (
              <table className="mt-2 w-full">
                <thead><tr style={{ color: 'var(--muted)' }}>
                  <th className="text-left">Scenario</th><th>Distance</th><th>Duration</th><th>WP</th>
                </tr></thead>
                <tbody>{comparison.map(r => (
                  <tr key={r.id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="truncate">{r.name}</td>
                    <td className="text-right">{(r.distance_m / 1000).toFixed(1)} km</td>
                    <td className="text-right">{(r.duration_seconds / 60).toFixed(0)} min</td>
                    <td className="text-right">{r.waypoints}</td>
                  </tr>))}
                </tbody>
              </table>
            )}
          </section>

          <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
            <b>Planned versus actual</b>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              Load a recorded track (GPX, GeoJSON or CSV) and compare it against the current
              scenario route. The track is drawn on the map for visual comparison.
            </p>
            <input className="input mt-2" type="file" accept=".gpx,.geojson,.json,.csv"
              onChange={e => e.target.files?.[0] && void compareActual(e.target.files[0])}/>
            {actual && (
              <div className="mt-2 grid grid-cols-2 gap-1">
                <span>Planned <b>{formatDistance(actual.planned)}</b></span>
                <span>Actual <b>{formatDistance(actual.actual)}</b></span>
                <span>Difference <b>{actual.difference >= 0 ? '+' : ''}{formatDistance(Math.abs(actual.difference))}</b></span>
                <span>Track points <b>{actual.points}</b></span>
                <span>Mean deviation <b>{actual.mean.toFixed(0)} m</b></span>
                <span>Worst deviation <b>{actual.worst.toFixed(0)} m</b></span>
              </div>
            )}
          </section>
        </>
      )}

      <button className="tool-button w-full"
        title="Remove every overlay, route, sight line, ring and observer this panel has drawn"
        onClick={() => {
          manager?.analysis.clearAll();
          workspace.clearObservers();
          setProfile(null); setLos(null); setViewshed(null);
        }}>
        Clear everything this panel drew
      </button>
    </div>
  );
}
