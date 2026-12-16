import { useEffect, useMemo, useState } from 'react';
import * as Cesium from 'cesium';
import { Crosshair, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { detectAll, formatDwell, type Ring, type Visit } from '@/cesium/geofence';
import { HelpTip } from '@/components/layout/HelpTip';
import { useWorkstationStore } from '@/store/workstationStore';
import { newId } from '@/utils/ids';

/**
 * Areas of interest, and what the plan does to them.
 *
 * This is the part of a live tracking system that works with no live tracking. A compiled plan
 * already says where every entity is at every second, so "BRAVO enters NAI-3 at 06:47 and is
 * inside for twenty-five minutes" is arithmetic, not telemetry — and it is the same sentence an
 * operator would otherwise wait for a radio call to hear.
 *
 * Clicking an event moves the clock to it. That is the whole point of computing it in the browser
 * rather than reporting it as a list: the answer to "what happens at 06:47" is the map at 06:47.
 */

/** What a clock scrub is worth, in minutes before the event, so you see it coming. */
const LEAD_IN_MINUTES = 1;

export function WatchAreasSection() {
  const watchAreas = useWorkstationStore(s => s.watchAreas);
  const addWatchArea = useWorkstationStore(s => s.addWatchArea);
  const renameWatchArea = useWorkstationStore(s => s.renameWatchArea);
  const removeWatchArea = useWorkstationStore(s => s.removeWatchArea);
  const currentScenario = useWorkstationStore(s => s.currentScenario);
  const setToast = useWorkstationStore(s => s.setToast);

  /** Bumped whenever the geometry may have moved, to recompute without polling. */
  const [revision, setRevision] = useState(0);
  const [candidateId, setCandidateId] = useState('');

  const manager = CesiumManager.instance;
  const candidates = useMemo(
    () => manager?.watchAreas.candidates() ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [manager, revision, watchAreas.length],
  );

  // The name drawn on the map has to follow renames and removals.
  useEffect(() => {
    manager?.watchAreas.syncLabels(watchAreas);
  }, [manager, watchAreas, revision]);

  /**
   * Every visit in the current plan.
   *
   * Recomputed rather than cached against the scenario, because the *areas* can move too — the
   * ring is read back off the drawn shape each time, so dragging a corner changes the answer. At
   * plan scale this is a few thousand point-in-polygon tests and costs nothing.
   */
  const visits: Visit[] = useMemo(() => {
    if (!manager || !currentScenario) return [];

    const areas = watchAreas
      .map(area => ({
        id: area.featureId,
        name: area.name,
        ring: manager.watchAreas.ringFor(area.featureId) as Ring | null,
      }))
      .filter((area): area is { id: string; name: string; ring: Ring } => area.ring !== null);

    if (!areas.length) return [];

    return detectAll(
      currentScenario.entities.map(entity => ({
        id: entity.id,
        name: entity.name,
        waypoints: (entity.waypoints ?? []) as any,
      })),
      areas,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manager, currentScenario, watchAreas, revision]);

  /** Areas whose shape has been deleted out from under them. */
  const orphaned = watchAreas.filter(area => !manager?.watchAreas.ringFor(area.featureId));

  const watchDrawn = (featureId: string) => {
    if (!featureId) return;
    const existing = candidates.find(candidate => candidate.id === featureId);
    addWatchArea({ featureId, name: existing?.name || `NAI ${watchAreas.length + 1}` });
    setCandidateId('');
    setRevision(r => r + 1);
  };

  /** Draws a new polygon and names it in one gesture. */
  const drawArea = () => {
    const instance = CesiumManager.instance;
    if (!instance) return;
    instance.drawings.start('polygon', result => {
      result.entity.name = `NAI ${useWorkstationStore.getState().watchAreas.length + 1}`;
      useWorkstationStore.getState().addWatchArea({
        featureId: String(result.id),
        name: result.entity.name,
      });
      setRevision(r => r + 1);
      setToast({
        type: 'success',
        message: `${result.entity.name} is now watched. Drag its corners to adjust it.`,
      });
    });
  };

  /** Moves the clock to just before an event and flies to where it happens. */
  const goTo = (visit: Visit) => {
    const instance = CesiumManager.instance;
    if (!instance) return;

    const when = new Date(visit.enteredAt - LEAD_IN_MINUTES * 60_000);
    instance.viewer.clock.currentTime = Cesium.JulianDate.fromDate(when);
    instance.viewer.clock.shouldAnimate = false;
    useWorkstationStore.getState().setScenarioPlaying(false);
    instance.camera.flyTo(visit.entryPosition[0], visit.entryPosition[1], 15_000);
  };

  return (
    <section className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
      <header className="flex items-center gap-2 border-b px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
        <ShieldAlert size={14} style={{ color: 'var(--warning)' }}/>
        <b className="text-xs">Watch areas</b>
        <HelpTip label="What a watch area does" title="Watch areas" align="end">
          <p>
            Name a shape you have drawn, and this reports every time the plan enters or leaves it,
            and how long it stays. No live feed is involved — a compiled plan already says where
            everything is at every second, so this is arithmetic over the plan you can see.
          </p>
          <p>
            Click an event and the clock moves to a minute before it and the camera flies to where
            it happens. That is usually faster than reading the number.
          </p>
          <p>
            The area <b>is</b> the drawing. Reshape the polygon and the events recompute; delete
            it and the area goes with it; save the workspace and it is saved.
          </p>
          <p>
            An entity already inside when the plan starts is counted from the start, and one still
            inside when the plan ends is reported with no exit rather than an invented one.
          </p>
        </HelpTip>
      </header>

      <div className="space-y-2 p-2">
        <div className="flex flex-wrap items-end gap-2">
          <button className="tool-button active" onClick={drawArea}>
            <Plus size={13}/>Draw an area
          </button>
          {candidates.length > 0 && (
            <label className="min-w-0 flex-1">
              <span className="label">Or watch a shape you already drew</span>
              <select
                className="input"
                value={candidateId}
                onChange={event => { setCandidateId(event.target.value); watchDrawn(event.target.value); }}
              >
                <option value="">Choose a shape…</option>
                {candidates
                  .filter(candidate => !watchAreas.some(area => area.featureId === candidate.id))
                  .map(candidate => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.name} ({candidate.kind})
                    </option>
                  ))}
              </select>
            </label>
          )}
        </div>

        {watchAreas.length === 0 && (
          <p className="text-2xs" style={{ color: 'var(--muted)' }}>
            None yet. Draw a polygon, rectangle or circle and name it, and every crossing in the
            plan below will be listed with its time.
          </p>
        )}

        {watchAreas.map(area => (
          <div key={area.featureId} className="card flex items-center gap-2 p-1.5">
            <input
              className="input"
              style={{ minHeight: 24, background: 'transparent', border: 'none' }}
              value={area.name}
              aria-label={`Name of ${area.name}`}
              onChange={event => renameWatchArea(area.featureId, event.target.value)}
            />
            <button
              className="rail-button shrink-0" style={{ height: 24, width: 24 }}
              title="Zoom to this area"
              onClick={() => {
                const entity = manager?.viewer.entities.getById(area.featureId);
                if (entity) void manager?.viewer.zoomTo(entity).catch(() => undefined);
              }}
            >
              <Crosshair size={13}/>
            </button>
            <button
              className="rail-button shrink-0"
              style={{ height: 24, width: 24, color: 'var(--danger)' }}
              title="Stop watching this shape (the shape itself stays)"
              onClick={() => { removeWatchArea(area.featureId); setRevision(r => r + 1); }}
            >
              <Trash2 size={13}/>
            </button>
          </div>
        ))}

        {/* An area whose shape was deleted still has a name and no ground. Saying so beats
            silently reporting no events, which reads as the plan never going near it. */}
        {orphaned.map(area => (
          <p key={area.featureId} className="text-2xs" style={{ color: 'var(--warning)' }}>
            "{area.name}" has no shape any more — it was deleted. Remove it, or draw a new area.
          </p>
        ))}

        {watchAreas.length > 0 && (
          <div className="mt-2">
            <div className="label mb-1">
              Activity {visits.length > 0 && <span style={{ color: 'var(--text)' }}>· {visits.length}</span>}
            </div>

            {!currentScenario && (
              <p className="text-2xs" style={{ color: 'var(--muted)' }}>
                Load or build a scenario and its crossings will appear here.
              </p>
            )}

            {currentScenario && visits.length === 0 && (
              <p className="text-2xs" style={{ color: 'var(--muted)' }}>
                This plan never enters any watched area.
              </p>
            )}

            <div className="scrollbar-thin max-h-56 space-y-1 overflow-y-auto">
              {visits.map((visit, index) => (
                <button
                  key={`${visit.entityId}:${visit.areaId}:${index}`}
                  className="card flex w-full items-center gap-2 p-1.5 text-left"
                  title="Move the clock to this event and fly to it"
                  onClick={() => goTo(visit)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs">
                      <b>{visit.entityName}</b> enters {visit.areaName}
                    </span>
                    <span className="block truncate text-2xs" style={{ color: 'var(--muted)' }}>
                      {clock(visit.enteredAt)}
                      {visit.leftAt === null
                        ? ' · still inside when the plan ends'
                        : ` – ${clock(visit.leftAt)} · ${formatDwell(visit.dwellSeconds)} inside`}
                    </span>
                  </span>
                  {visit.leftAt === null && <span className="badge shrink-0">no exit</span>}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

/** HH:MM in UTC, which is what every time in a scenario is. */
function clock(milliseconds: number): string {
  return new Date(milliseconds).toISOString().slice(11, 16);
}
