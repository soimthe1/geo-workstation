import { useState } from 'react';
import * as Cesium from 'cesium';
import { Route, ShieldAlert } from 'lucide-react';
import { Legend, ToolGuide } from '@/components/layout/ToolGuide';
import { formatDistance } from '@/cesium/MeasurementManager';
import type { RouteVisibilityResult } from '@/cesium/TerrainAnalysis';
import {
  selectedPositions, toDegrees,
  type LatLon, type TerrainWorkspace,
} from '@/components/panels/useTerrainWorkspace';
import { useWorkstationStore } from '@/store/workstationStore';
import { AreaOfInterestCard, ObserversCard } from './SharedControls';

interface RouteSummary {
  path: LatLon[];
  length: number;
  maxSlope: number;
  climb: number;
  exposedFraction: number;
  avoidedObservation: boolean;
}

/**
 * Route planning against the ground, and the exposure check that follows it.
 *
 * The two belong together: the router produces a line, and the visibility check grades that line
 * against the same observers used elsewhere in the panel.
 */
export function RouteSection({ ws }: { ws: TerrainWorkspace }) {
  const setToast = useWorkstationStore(s => s.setToast);

  const [start, setStart] = useState<LatLon | null>(null);
  const [end, setEnd] = useState<LatLon | null>(null);
  const [maxSlope, setMaxSlope] = useState(25);
  const [avoidObserved, setAvoidObserved] = useState(false);
  const [stealth, setStealth] = useState(6);
  const [route, setRoute] = useState<RouteSummary | null>(null);
  const [exposure, setExposure] = useState<RouteVisibilityResult | null>(null);

  const pick = (which: 'start' | 'end') => ws.run(`Setting ${which}`, async () => {
    const point = await ws.manager!.pickPoint(
      which === 'start' ? 'Click the START of the route. Esc to cancel.'
                        : 'Click the DESTINATION. Esc to cancel.');
    if (!point) return;
    (which === 'start' ? setStart : setEnd)(toDegrees(point));
  });

  const computeRoute = () => {
    if (!start || !end) {
      setToast({ type: 'info', message: 'Set a start and a destination first.' });
      return;
    }
    ws.run('Route planning', async () => {
      const grid = await ws.sampleArea();
      if (!grid) return;

      // Both ends must lie inside the sampled patch, or the router silently plans between the
      // clamped edge cells instead — which looks like a working route to a wrong place.
      const inside = (p: LatLon) =>
        p.longitude >= grid.bounds.west && p.longitude <= grid.bounds.east
        && p.latitude >= grid.bounds.south && p.latitude <= grid.bounds.north;
      if (!inside(start) || !inside(end)) {
        setToast({ type: 'error',
          message: 'Start or destination lies outside the area of interest. Widen the radius or move the area.' });
        return;
      }

      const observed = avoidObserved && ws.observers.length
        ? grid.coverage(ws.observers, ws.targetHeight)
        : undefined;

      const result = grid.findRoute(start, end, {
        maxSlope,
        exposure: observed,
        exposureWeight: observed ? stealth : 0,
      });

      if (!result) {
        setToast({ type: 'error',
          message: `No route under ${maxSlope}° exists across this area. Raise the slope limit or widen the area.` });
        setRoute(null);
        return;
      }

      let climb = 0;
      for (let i = 1; i < result.path.length; i++) {
        const rise = result.path[i].height - result.path[i - 1].height;
        if (rise > 0) climb += rise;
      }

      ws.manager!.analysis.drawRoute(result.path);
      setRoute({
        path: result.path.map(p => ({ longitude: p.longitude, latitude: p.latitude })),
        length: result.length, maxSlope: result.maxSlope, climb,
        exposedFraction: result.exposedFraction, avoidedObservation: Boolean(observed),
      });
      setExposure(null);
    });
  };

  const routeToCheck = (): LatLon[] | null => {
    if (route) return route.path;
    const selection = selectedPositions();
    if (selection && selection.positions.length >= 2) {
      return selection.positions.map((p: Cesium.Cartesian3) => toDegrees(p));
    }
    return null;
  };

  const checkExposure = () => {
    const path = routeToCheck();
    if (!path) {
      setToast({ type: 'info',
        message: 'Plan a route above, or select a drawn line on the map, then run this again.' });
      return;
    }
    if (!ws.observers.length) {
      setToast({ type: 'info', message: 'Place at least one observer first — Observers → Add observer.' });
      return;
    }
    ws.run('Route visibility', async () => {
      const result = await ws.manager!.analysis.routeVisibility(path, ws.observers, ws.targetHeight);
      ws.manager!.analysis.drawRouteExposure(result);
      setExposure(result);
    });
  };

  return (
    <>
      <AreaOfInterestCard ws={ws}/>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><Route size={14}/><b>Terrain-aware route</b></div>
        <ToolGuide
          answers="What is the best way from here to there on this ground? Finds the cheapest path that never exceeds your slope limit, and can be told to stay out of sight while doing it."
          steps={[
            'Set an area of interest that contains both ends of the journey.',
            'Press "Set start", click the map, then "Set destination" and click again.',
            'Set the slope limit to what your vehicles can actually climb.',
            'To move unseen, place observers, tick "Stay out of sight" and raise the weighting.',
            'Press "Plan route". The blue line is the result; Start and End are marked.',
            'Then run the exposure check below to grade it.',
          ]}
          legend={[{ colour: '#4cb9ff', label: 'Planned route' }]}
          caveats={[
            'The route follows grid cells, so it looks slightly stepped. It is a corridor to reconnoitre, not a set of turn-by-turn directions.',
            'Roads, rivers, minefields and bridges are not modelled — only the shape of the ground.',
            'A high stealth weighting will accept a much longer route. Compare the distance against the exposure saved before accepting it.',
          ]}
        />

        <div className="mt-2 flex gap-1">
          <button className="tool-button flex-1" disabled={!!ws.busy} onClick={() => pick('start')}
            title="Click the starting position on the globe">
            {start ? 'Move start' : 'Set start'}
          </button>
          <button className="tool-button flex-1" disabled={!!ws.busy} onClick={() => pick('end')}
            title="Click the destination on the globe">
            {end ? 'Move destination' : 'Set destination'}
          </button>
        </div>
        <div className="mt-1" style={{ color: 'var(--muted)' }}>
          {start ? <>From <b className="font-mono">{start.latitude.toFixed(4)}, {start.longitude.toFixed(4)}</b></> : 'No start set.'}
          {end ? <> to <b className="font-mono">{end.latitude.toFixed(4)}, {end.longitude.toFixed(4)}</b></> : ' No destination set.'}
        </div>

        <label className="mt-2 block">
          <span className="label">Steepest ground the force can climb ({maxSlope}°)</span>
          <input type="range" min="5" max="45" value={maxSlope} className="w-full"
            onChange={e => setMaxSlope(Number(e.target.value))}/>
          <span style={{ color: 'var(--muted)' }}>
            Wheeled ≈ 15°, tracked ≈ 30°, dismounted ≈ 40°.
          </span>
        </label>

        <label className="mt-2 flex items-center gap-2">
          <input type="checkbox" checked={avoidObserved} onChange={e => setAvoidObserved(e.target.checked)}/>
          <span>Stay out of sight of the observers</span>
        </label>
        {avoidObserved && (
          <label className="mt-1 block">
            <span className="label">How much detour is worth avoiding being seen ({stealth}×)</span>
            <input type="range" min="1" max="20" value={stealth} className="w-full"
              onChange={e => setStealth(Number(e.target.value))}/>
            <span style={{ color: 'var(--muted)' }}>
              1× barely bends the route; 20× will go a very long way round to stay hidden.
            </span>
          </label>
        )}

        <div className="mt-2 flex gap-1">
          <button className="tool-button active flex-1" disabled={!!ws.busy || !start || !end} onClick={computeRoute}
            title="Find the cheapest passable path across the sampled terrain">Plan route</button>
          <button className="tool-button" onClick={() => { ws.manager?.analysis.clearRoute(); setRoute(null); setExposure(null); }}
            title="Remove the planned route from the map">Clear</button>
        </div>

        {route && (
          <div className="mt-2 grid grid-cols-2 gap-1">
            <span>Distance <b>{formatDistance(route.length)}</b></span>
            <span>Total climb <b>{route.climb.toFixed(0)} m</b></span>
            <span>Steepest <b>{route.maxSlope.toFixed(1)}°</b></span>
            <span>Direct line <b>{start && end ? formatDistance(new Cesium.EllipsoidGeodesic(
              Cesium.Cartographic.fromDegrees(start.longitude, start.latitude),
              Cesium.Cartographic.fromDegrees(end.longitude, end.latitude)).surfaceDistance) : '—'}</b></span>
            {route.avoidedObservation && (
              <span className="col-span-2">In view of an observer for <b>{(route.exposedFraction * 100).toFixed(0)}%</b> of its length</span>
            )}
          </div>
        )}
        {route && (
          <p className="mt-1" style={{ color: 'var(--muted)' }}>
            {route.maxSlope >= maxSlope - 0.5
              ? 'The route uses the full slope limit, so it is squeezing through the steepest ground it is allowed. Raising the limit may shorten it.'
              : 'The route stays well inside the slope limit, so the terrain is not the binding constraint here.'}
          </p>
        )}
      </section>

      <ObserversCard ws={ws}/>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><ShieldAlert size={14}/><b>Route visibility</b></div>
        <ToolGuide
          answers="Where along this route will we be seen? Grades every hundred metres of the route against every observer and colours it accordingly."
          steps={[
            'Plan a route above, or draw a line on the map (Draw → Polyline) and select it.',
            'Place the observers that matter — sentries, sensors, or a suspected enemy overwatch.',
            'Press "Check exposure". The route is redrawn in red and green.',
            'Red stretches are seen by at least one observer; green stretches are not.',
            'Read the longest concealed run: that is the biggest bound you can make without being seen.',
            'If the exposure is unacceptable, tick "Stay out of sight" above and re-plan.',
          ]}
          legend={[
            { colour: '#d64541', label: 'Exposed', note: 'at least one observer can see it' },
            { colour: '#42d392', label: 'Concealed', note: 'no observer can see it' },
          ]}
          caveats={[
            'Sampled roughly every 100 m, so a very short exposed gap between two hills can be missed.',
            'Terrain only — vegetation and buildings are not modelled, so real concealment is usually better than this shows.',
            'Checking a long route against many observers takes a while: it is one line-of-sight test per point per observer.',
          ]}
        />
        <div className="mt-2 flex gap-1">
          <button className="tool-button active flex-1" disabled={!!ws.busy} onClick={checkExposure}
            title="Colour the route by whether each part can be seen">Check exposure</button>
          <button className="tool-button" onClick={() => { ws.manager?.analysis.clearRoute(); setExposure(null); }}
            title="Remove the exposure colouring">Clear</button>
        </div>
        <p className="mt-1" style={{ color: 'var(--muted)' }}>
          {route ? 'Will check the planned route above.' : 'No planned route — will check the line selected on the map.'}
        </p>
        {exposure && (
          <>
            <div className="mt-2 grid grid-cols-2 gap-1">
              <span>Route length <b>{formatDistance(exposure.totalDistance)}</b></span>
              <span>Seen for <b>{formatDistance(exposure.exposedDistance)}</b></span>
              <span>Exposed <b>{(exposure.exposedFraction * 100).toFixed(0)}%</b></span>
              <span>Longest concealed run <b>{formatDistance(exposure.longestCoveredRun)}</b></span>
            </div>
            <Legend entries={[
              { colour: '#d64541', label: 'Exposed', fraction: exposure.exposedFraction },
              { colour: '#42d392', label: 'Concealed', fraction: 1 - exposure.exposedFraction },
            ]}/>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              {exposure.exposedFraction > 0.6
                ? 'Most of this route is observed. Either re-plan with "Stay out of sight", or accept it and plan for speed and smoke instead of concealment.'
                : exposure.exposedFraction < 0.15
                  ? 'This route is very largely concealed from the observers placed.'
                  : 'Mixed. The red stretches are the ones worth timing, screening or bounding across.'}
            </p>
          </>
        )}
      </section>
    </>
  );
}
