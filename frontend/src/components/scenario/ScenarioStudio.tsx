import { useEffect, useMemo, useState } from 'react';
import * as Cesium from 'cesium';
import {
  CheckCircle2, Code, Eraser, MapPinPlus, Pause, Play, RotateCcw, Route as Route2, Save,
  ShieldAlert, Sparkles, Trash2, Users,
} from 'lucide-react';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import type {
  ScenarioDiagnostic, ScenarioEntity, ScenarioSchema, ScenarioSide, ScenarioTask, TaskPoint,
} from '@/types/domain';
import { PanelIntro } from '@/components/layout/PanelIntro';
import { HelpTip } from '@/components/layout/HelpTip';
import { SymbolThumb } from '@/milstd/SymbolThumb';
import { AiScenarioPanel } from './AiScenarioPanel';
import { EntityList, SIDE_COLOUR, SIDE_LABEL, SIDE_ORDER } from './EntityList';
import { AssetLibrary } from './AssetLibrary';
import { assetById, assetSidc, type AssetTemplate } from './assetCatalogue';
import { TaskList } from './TaskList';
import { buildScenarioContext } from './scenarioContext';
import { diagnosticsFor, isPlannable } from './tasks';
import { TrailControl } from './TrailControl';
import { WatchAreasSection } from './WatchAreasSection';
import { BrandLoader } from '@/components/layout/BrandMark';

const newEntity = (index: number): ScenarioEntity => ({
  id: `object-${index}-${Math.random().toString(36).slice(2, 8)}`,
  name: `Object ${String.fromCharCode(65 + (index % 26))}`,
  model_id: null, model_url: null, symbol: null,
  side: 'blue', group: null, asset_type: null,
  orientation_mode: 'velocity', path_settings: { show: true, width: 3 },
  tasks: [], waypoints: [],
});

function initialScenario(workspaceId: string | null): ScenarioSchema {
  const start = new Date(Date.now() + 5 * 60_000);
  const end = new Date(start.getTime() + 2 * 60 * 60_000);
  return {
    workspace_id: workspaceId, name: 'New Scenario',
    description: 'Visual scenario authored in the workstation.',
    start_time: start.toISOString(), end_time: end.toISOString(), status: 'draft',
    metadata: { requiresHumanReview: true },
    entities: [{ ...newEntity(0), id: 'object-alpha', name: 'Object Alpha' }],
  };
}

export function ScenarioStudio() {
  const store = useWorkstationStore();
  const [scenario, setScenario] = useState<ScenarioSchema>(
    () => store.currentScenario || initialScenario(store.workspaceId));
  const [selectedId, setSelectedId] = useState(() => scenario.entities[0]?.id ?? '');
  const [diagnostics, setDiagnostics] = useState<ScenarioDiagnostic[]>([]);
  const [prompt, setPrompt] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCzml, setShowCzml] = useState(false);
  /** Bumped when an outside edit needs the plan compiled again. */
  const [recompile, setRecompile] = useState(0);
  const [czmlText, setCzmlText] = useState('');

  // The selected mover, falling back to the first so the panel is never editing nothing — an id
  // can go stale when the AI replaces the whole plan.
  const entity = scenario.entities.find(e => e.id === selectedId) ?? scenario.entities[0];
  const duration = useMemo(
    () => Math.max(0, (new Date(scenario.end_time).getTime()
      - new Date(scenario.start_time).getTime()) / 60000),
    [scenario.start_time, scenario.end_time]);

  /** Patches the *selected* mover. Every control below acts through this. */
  const patchEntity = (patch: Partial<ScenarioEntity>) => setScenario(current => ({
    ...current,
    entities: current.entities.map(e => (e.id === entity?.id ? { ...e, ...patch } : e)),
  }));

  const addEntity = () => {
    const created = newEntity(scenario.entities.length);
    setScenario(current => ({ ...current, entities: [...current.entities, created] }));
    setSelectedId(created.id);
  };

  const duplicateEntity = (id: string) => {
    const source = scenario.entities.find(e => e.id === id);
    if (!source) return;
    // A copy keeps the tasks, which is the point: "another one of these, ten minutes later" is a
    // duplicate and one edit, not a re-author.
    const copy: ScenarioEntity = {
      ...source,
      id: `${source.id}-copy-${Math.random().toString(36).slice(2, 6)}`,
      name: `${source.name} (copy)`,
      tasks: source.tasks?.map(task => ({ ...task })) ?? [],
      waypoints: source.waypoints.map(waypoint => ({ ...waypoint })),
    };
    setScenario(current => ({ ...current, entities: [...current.entities, copy] }));
    setSelectedId(copy.id);
  };

  const removeEntity = (id: string) => {
    if (scenario.entities.length < 2) return;
    setScenario(current => ({ ...current, entities: current.entities.filter(e => e.id !== id) }));
    if (id === selectedId) {
      setSelectedId(scenario.entities.find(e => e.id !== id)?.id ?? '');
    }
  };

  /** Asks for one point on the globe, in the shape a task wants. */
  const pickTaskPoint = async (hint: string): Promise<TaskPoint | null> => {
    const position = await CesiumManager.instance?.pickPoint(hint);
    if (!position) return null;
    const carto = Cesium.Cartographic.fromCartesian(position);
    return {
      longitude: Cesium.Math.toDegrees(carto.longitude),
      latitude: Cesium.Math.toDegrees(carto.latitude),
      altitude: 0,
    };
  };

  const addWaypointOnMap = async () => {
    if (!entity) return;
    const point = await pickTaskPoint('Click the map to add a scenario waypoint. Esc to cancel.');
    if (!point) return;
    const count = entity.waypoints.length;
    const arrival = new Date(
      new Date(scenario.start_time).getTime() + Math.min(duration, count * 30) * 60000,
    ).toISOString();
    patchEntity({
      waypoints: [...entity.waypoints, {
        longitude: point.longitude as number,
        latitude: point.latitude as number,
        altitude: 0,
        arrival_time: arrival,
        departure_time: arrival,
        metadata: {},
      }],
    });
  };

  /**
   * The plan as the server should see it.
   *
   * Movers with neither tasks nor waypoints are dropped rather than sent: a freshly added mover is
   * legitimately empty while it is being filled in, and the schema rightly refuses something that
   * never moves. Dropping it here means adding a mover cannot break a validate of the others.
   */
  const plannable = (): ScenarioSchema | null => {
    const entities = scenario.entities.filter(isPlannable);
    if (!entities.length) return null;
    return { ...scenario, entities };
  };

  const preview = async () => {
    const payload = plannable();
    if (!payload) {
      store.setToast({ type: 'info', message: 'Nothing to preview yet — give a mover some tasks.' });
      return;
    }
    setBusy(true);
    try {
      const result = await api.validateScenario(payload);
      // The compiled scenario comes back with its waypoints derived and its window widened, so it
      // replaces what is being edited — otherwise the table would show the tasks' input while the
      // globe showed their output.
      setScenario(current => ({ ...result.scenario, entities: mergeEmpties(current, result.scenario) }));
      setDiagnostics(result.diagnostics ?? []);
      store.setScenario(result.scenario, result.czml);
      setCzmlText(JSON.stringify(result.czml, null, 2));
      store.setTimelineVisible(true);
      await CesiumManager.instance?.scenario.load(result.czml);
      // Numbered waypoint markers, drawn from the compiled plan rather than the CZML: the CZML has
      // no notion of which action produced which point, and the label needs exactly that.
      CesiumManager.instance?.scenario.markWaypoints(result.scenario);
      const errors = (result.diagnostics ?? []).filter(d => d.severity === 'error');
      store.setToast(errors.length
        ? { type: 'error', message: `${errors[0].entity}, task ${errors[0].task_index + 1}: ${errors[0].message}` }
        : { type: 'success', message: 'Scenario compiled and loaded into Cesium.' });
    } catch (error) {
      store.setToast({ type: 'error', message: `Scenario validation failed: ${String(error)}` });
    } finally { setBusy(false); }
  };

  const save = async () => {
    const payload = plannable();
    if (!payload) return;
    setBusy(true);
    try {
      const result = await api.saveScenario(payload);
      const next = { ...scenario, id: result.id };
      setScenario(next);
      store.setScenario(next, result.czml);
      store.setToast({ type: 'success', message: 'Scenario saved with version history.' });
    } catch (error) {
      store.setToast({ type: 'error', message: `Scenario save failed: ${String(error)}` });
    } finally { setBusy(false); }
  };

  const parseAi = async () => {
    if (!prompt.trim()) return;
    setBusy(true);
    try {
      const context = await buildScenarioContext();
      const result = await api.parseScenario(prompt, store.workspaceId, context as any);
      setScenario(result.scenario);
      setSelectedId(result.scenario.entities[0]?.id ?? '');
      setDiagnostics(result.diagnostics ?? []);
      store.setScenario(result.scenario, result.czml);
      setCzmlText(JSON.stringify(result.czml, null, 2));
      store.setTimelineVisible(true);
      await CesiumManager.instance?.scenario.load(result.czml);
      CesiumManager.instance?.scenario.markWaypoints(result.scenario);
      const guessed = (result.scenario as any)?.metadata?.assumedPlaces as string[] | undefined;
      store.setToast(guessed?.length
        ? { type: 'error', message: `Positions for ${guessed.join(', ')} were GUESSED by the model — there is no geocoder. Check every waypoint before using this.` }
        : { type: 'success', message: 'Description converted to a validated structured scenario. Review before approval.' });
    } catch (error) {
      store.setToast({ type: 'error', message: `AI scenario parsing failed: ${String(error)}` });
    } finally { setBusy(false); }
  };

  const updateWaypoint = (i: number, key: string, value: any) => patchEntity({
    waypoints: entity!.waypoints.map((wp, index) => (index === i ? { ...wp, [key]: value } : wp)),
  });

  const clearAll = () => {
    CesiumManager.instance?.scenario.clear();
    store.setScenario(null, []);
    store.setScenarioPlaying(false);
    store.setTimelineVisible(false);
    const fresh = initialScenario(store.workspaceId);
    setScenario(fresh);
    setSelectedId(fresh.entities[0].id);
    setDiagnostics([]);
    setCzmlText('');
    store.setToast({ type: 'info', message: 'Scenario cleared.' });
  };

  /**
   * Turns the polyline currently selected on the map into this mover's route.
   *
   * Clicking waypoints one at a time is fine for three points and miserable for thirty, and the
   * drawing tools already do the hard part — snapping, undo, reshaping a line after the fact.
   */
  const routeFromSelection = () => {
    const manager = CesiumManager.instance;
    const id = store.selectedFeatureId;
    const drawn = id ? manager?.viewer.entities.getById(id) : undefined;
    const positions = drawn?.polyline?.positions?.getValue(Cesium.JulianDate.now()) as Cesium.Cartesian3[] | undefined;
    if (!positions || positions.length < 2) {
      store.setToast({ type: 'info', message: 'Draw a line (Draw → Polyline) and select it first.' });
      return;
    }

    const points = positions.map(position => {
      const carto = Cesium.Cartographic.fromCartesian(position);
      return {
        longitude: Cesium.Math.toDegrees(carto.longitude),
        latitude: Cesium.Math.toDegrees(carto.latitude),
      };
    });

    const legs: number[] = [0];
    for (let i = 1; i < positions.length; i++) {
      legs.push(legs[i - 1] + Cesium.Cartesian3.distance(positions[i - 1], positions[i]));
    }
    const total = legs[legs.length - 1] || 1;
    const start = new Date(scenario.start_time).getTime();
    const span = new Date(scenario.end_time).getTime() - start;

    // A drawn route replaces tasks: the two describe the same thing, and leaving both would make
    // the compiler overwrite the line the operator just drew.
    patchEntity({
      tasks: [],
      waypoints: points.map((point, i) => ({
        ...point,
        altitude: 0,
        arrival_time: new Date(start + span * (legs[i] / total)).toISOString(),
        departure_time: null,
        speed: null,
        metadata: { fromDrawing: String(id) },
      })),
    });
    store.setToast({
      type: 'success',
      message: `Route taken from the drawn line: ${points.length} waypoints over ${(total / 1000).toFixed(1)} km.`,
    });
  };

  const applyCzml = async () => {
    try {
      const parsed = JSON.parse(czmlText);
      if (!Array.isArray(parsed)) throw new Error('CZML is a JSON array of packets');
      await CesiumManager.instance?.scenario.load(parsed);
      store.setScenario(store.currentScenario, parsed);
      store.setTimelineVisible(true);
      store.setToast({ type: 'success', message: 'Edited CZML loaded onto the globe.' });
    } catch (error) {
      store.setToast({ type: 'error', message: `CZML could not be loaded: ${String(error)}` });
    }
  };

  /**
   * Applies an asset template to the selected mover.
   *
   * Writes only fields that already exist: the composed symbol code, the glTF model, the asset id
   * and — when the mover has never been renamed — a readable name. Nothing else about the plan is
   * touched, which is what keeps this a faster way to fill in a form rather than a new feature.
   */
  const applyAsset = (template: AssetTemplate) => {
    if (!entity) return;
    const side = (entity.side ?? 'blue');
    const untouched = /^Object [A-Z]$/.test(entity.name);
    patchEntity({
      asset_type: template.id,
      symbol: assetSidc(template, side),
      model_url: template.model,
      name: untouched ? template.name : entity.name,
    });
    store.setToast({
      type: 'success',
      message: `${entity.name} is now a ${template.name}${template.model ? '' : ' (no 3D model ships for this one)'}.`,
    });
  };

  /**
   * Re-composes the symbol when the side changes, so a mover moved to the red force turns red.
   *
   * Only when the code came from a template — a hand-typed code is the operator's and is left
   * exactly as typed.
   */
  const changeSide = (side: ScenarioSide) => {
    const template = assetById(entity?.asset_type);
    patchEntity(template
      ? { side, symbol: assetSidc(template, side) }
      : { side });
  };

  const errors = diagnostics.filter(d => d.severity === 'error');
  const warnings = diagnostics.filter(d => d.severity === 'warning');
  const compiledWaypoints = scenario.entities.reduce((sum, e) => sum + e.waypoints.length, 0);

  /*
   * A drag on the mission timeline lands here.
   *
   * The timeline is part of the shell, not this panel, and the scenario being edited lives in this
   * component's state — so a drag posts its result to the store and this effect applies it. The
   * plan is then recompiled immediately, because the whole point of dragging a bar is to see where
   * the plan lands; leaving the operator to press Validate afterwards would make the gesture feel
   * like it had not worked.
   */
  const scenarioEdit = store.scenarioEdit;

  /*
   * Step one: fold the edit into the scenario being edited.
   *
   * Deliberately does **not** recompile here. `preview` closes over `scenario`, so calling it in
   * this effect would compile the plan as it was *before* the edit — the drag would appear to do
   * nothing, then take effect one gesture late. It also must not return a cleanup: clearing the
   * request re-renders immediately, and a cleanup would cancel the very work it just scheduled.
   */
  useEffect(() => {
    if (!scenarioEdit) return;
    store.clearScenarioEdit();

    setScenario(current => ({
      ...current,
      entities: current.entities.map(e =>
        (e.id === scenarioEdit.entityId ? { ...e, tasks: scenarioEdit.tasks } : e)),
    }));
    setSelectedId(scenarioEdit.entityId);
    if (scenarioEdit.summary) store.setToast({ type: 'info', message: scenarioEdit.summary });
    setRecompile(count => count + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenarioEdit?.nonce]);

  /*
   * Step two: recompile. This runs on the render *after* the edit was applied, so `preview` here
   * closes over the new task list. Splitting the two is what makes a dragged bar land where the
   * compiler actually puts it rather than where the pointer was released.
   */
  useEffect(() => {
    if (!recompile) return;
    void preview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recompile]);

  const entityNotes = entity ? diagnosticsFor(diagnostics, entity) : [];

  return <div className="space-y-2.5 p-2 text-xs">
    <PanelIntro
      title="Scenario Studio"
      summary="Make things move on the map over time, then play it back."
      steps={[
        'Set a start and end time for the scenario.',
        'Add a mover — or several. Everything below edits the one selected in the list.',
        'Pick what it is from the asset library: that sets its tactical symbol and 3D model.',
        'Give it tasks: "Start at", "Move to", "Hold", "Orbit". Positions and times are worked out for you.',
        'Press "Validate & Preview" to compile the tasks and load the animation onto the globe.',
        'Use the timeline under the map to play, pause and scrub through it.',
        'Or describe the whole mission in words at the bottom of this panel and let the model draft it.',
      ]}
    />

    {/*
      The mission header. A plan has an identity — a name, a window, a size — and putting those
      three together at the top means an operator can tell at a glance which plan they are editing
      and how big it is, instead of inferring it from three separate fields.
    */}
    <section
      className="rounded-md border p-2"
      style={{
        borderColor: 'var(--border)',
        background: 'linear-gradient(135deg, color-mix(in srgb, var(--accent) 12%, var(--panel2)) 0%, var(--panel2) 60%)',
      }}
    >
      <label>
        <span className="label">Mission</span>
        <input className="input font-semibold" value={scenario.name}
          onChange={e => setScenario({ ...scenario, name: e.target.value })}/>
      </label>
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label><span className="label">Start</span>
          <input className="input" type="datetime-local" value={scenario.start_time.slice(0, 16)}
            onChange={e => setScenario({ ...scenario, start_time: new Date(e.target.value).toISOString() })}/></label>
        <label><span className="label">End</span>
          <input className="input" type="datetime-local" value={scenario.end_time.slice(0, 16)}
            onChange={e => setScenario({ ...scenario, end_time: new Date(e.target.value).toISOString() })}/></label>
      </div>
      {/*
        Separators are drawn as borders rather than interpunct characters. A wrapped row of
        "a · b · c" leaves a dangling middot at the end of the line, which reads as a missing value.
      */}
      <div className="mt-2 flex items-center gap-2 text-2xs" style={{ color: 'var(--muted)' }}>
        <span className="flex items-center gap-1 whitespace-nowrap"><Users size={12}/>
          {scenario.entities.length} {scenario.entities.length === 1 ? 'mover' : 'movers'}</span>
        <span className="whitespace-nowrap border-s ps-2" style={{ borderColor: 'var(--border)' }}>
          {Math.round(duration)} min
        </span>
        {compiledWaypoints > 0 && (
          <span className="whitespace-nowrap border-s ps-2" style={{ borderColor: 'var(--border)' }}>
            {compiledWaypoints} waypoints
          </span>
        )}
        <span className="badge ms-auto shrink-0" style={{ textTransform: 'capitalize' }}>{scenario.status}</span>
      </div>
    </section>

    <EntityList
      entities={scenario.entities}
      selectedId={entity?.id ?? ''}
      diagnostics={diagnostics}
      onSelect={setSelectedId}
      onAdd={addEntity}
      onDuplicate={duplicateEntity}
      onRemove={removeEntity}
    />

    {entity && <>
      {/* The selected mover, headed by what it is and whose side it is on. */}
      <section className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
        <header
          className="flex items-center gap-2 border-b px-2 py-1.5"
          style={{
            borderColor: 'var(--border)',
            background: `linear-gradient(90deg, color-mix(in srgb, ${SIDE_COLOUR[entity.side ?? 'blue']} 22%, transparent) 0%, transparent 70%)`,
          }}
        >
          {entity.symbol
            ? <SymbolThumb code={entity.symbol} size={26} title={entity.symbol}/>
            : <span className="h-3 w-3 rounded-full"
                style={{ background: SIDE_COLOUR[entity.side ?? 'blue'] }}/>}
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold leading-tight">{entity.name}</div>
            <div className="truncate text-2xs leading-tight" style={{ color: 'var(--muted)' }}>
              {assetById(entity.asset_type)?.role ?? 'No asset type chosen'}
            </div>
          </div>
          <span className="badge shrink-0" style={{ color: SIDE_COLOUR[entity.side ?? 'blue'] }}>
            {SIDE_LABEL[entity.side ?? 'blue']}
          </span>
        </header>

        <div className="grid grid-cols-2 gap-2 p-2">
          <label><span className="label">Mover name</span>
            <input className="input" value={entity.name}
              onChange={e => patchEntity({ name: e.target.value })}/></label>
          <label><span className="label">Side</span>
            <select className="input" value={entity.side ?? 'blue'}
              onChange={e => changeSide(e.target.value as ScenarioSide)}>
              {SIDE_ORDER.map(side => <option key={side} value={side}>{SIDE_LABEL[side]}</option>)}
            </select></label>
          <label><span className="label">Group</span>
            <input className="input" value={entity.group ?? ''} placeholder="UAV Group"
              title="Free text. Movers sharing a group are listed together."
              onChange={e => patchEntity({ group: e.target.value || null })}/></label>
          <label><span className="label">Symbol code</span>
            <input className="input font-mono" value={entity.symbol ?? ''} placeholder="SFGPUCI---AF---"
              title="A 15-character MIL-STD-2525C code. Drawn on the globe as this mover's picture."
              onChange={e => patchEntity({ symbol: e.target.value.toUpperCase() || null })}/></label>
        </div>
      </section>

      <AssetLibrary
        side={entity.side ?? 'blue'}
        selectedId={entity.asset_type ?? null}
        onPick={applyAsset}
      />

      <TaskList
        entity={entity}
        diagnostics={entityNotes}
        pickPoint={pickTaskPoint}
        onChange={tasks => patchEntity({ tasks })}
      />

      <section className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
        <header className="flex items-center gap-2 border-b px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
          <MapPinPlus size={14} style={{ color: 'var(--accent)' }}/>
          <strong>Waypoints</strong>
          <span className="badge">{entity.waypoints.length} waypoints</span>
          <HelpTip label="What the waypoint table shows" title="Waypoints">
            <p>
              {entity.tasks?.length
                ? 'Compiled from the actions above. Editing a row here is overwritten the next time the actions are compiled.'
                : 'Positions and times, edited directly. This is the older way to author a route and it still works.'}
            </p>
            <p>"Add on map" appends one by clicking the globe.</p>
          </HelpTip>
          <button className="tool-button ml-auto" onClick={() => void addWaypointOnMap()}>
            <MapPinPlus size={13}/>Add on map
          </button>
        </header>
        <div className="p-2">
        <div className="max-h-56 overflow-auto">
          <table className="w-full text-2xs">
            <thead><tr style={{ color: 'var(--muted)' }}>
              <th>#</th><th>Lat</th><th>Lon</th><th>Alt</th><th>Arrival</th><th></th>
            </tr></thead>
            <tbody>{entity.waypoints.map((wp, i) => (
              <tr key={i} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td>{i + 1}</td>
                <td><input className="w-16 bg-transparent" type="number" value={wp.latitude}
                  onChange={e => updateWaypoint(i, 'latitude', Number(e.target.value))}/></td>
                <td><input className="w-16 bg-transparent" type="number" value={wp.longitude}
                  onChange={e => updateWaypoint(i, 'longitude', Number(e.target.value))}/></td>
                <td><input className="w-12 bg-transparent" type="number" value={wp.altitude}
                  onChange={e => updateWaypoint(i, 'altitude', Number(e.target.value))}/></td>
                <td><input className="w-28 bg-transparent" type="datetime-local"
                  value={wp.arrival_time.slice(0, 16)}
                  onChange={e => updateWaypoint(i, 'arrival_time', new Date(e.target.value).toISOString())}/></td>
                <td><button title={`Remove waypoint ${i + 1}`}
                  onClick={() => patchEntity({ waypoints: entity.waypoints.filter((_, j) => j !== i) })}>
                  <Trash2 size={12}/></button></td>
              </tr>
            ))}</tbody>
          </table>
          {!entity.waypoints.length && (
            <p className="p-2 text-center" style={{ color: 'var(--muted)' }}>
              No waypoints yet. Give this mover tasks above, or click "Add on map".
            </p>
          )}
        </div>
        </div>
      </section>
    </>}

    {/*
      Validation, stated plainly.

      The compiler already returns a note per task; this is the same information rolled up so the
      operator knows whether the plan is ready before scrolling through every mover. Counts only —
      nothing here judges the plan, because nothing in this build is entitled to.
    */}
    {/*
      What the plan does to ground somebody cares about, and how much of its own history it draws.

      Both belong to the plan rather than to one mover, so they sit at this level rather than in
      the entity list — and both answer questions about a plan you can already see, with no live
      data involved at all.
    */}
    <WatchAreasSection/>

    <section className="rounded-md border p-2" style={{ borderColor: 'var(--border)' }}>
      <TrailControl/>
    </section>

    {(diagnostics.length > 0 || compiledWaypoints > 0) && (
      <section className="rounded-md border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="mb-1.5 flex items-center gap-2">
          {errors.length
            ? <ShieldAlert size={14} style={{ color: 'var(--danger)' }}/>
            : <CheckCircle2 size={14} style={{ color: 'var(--success)' }}/>}
          <strong>{errors.length ? 'Not ready to preview' : 'Plan compiles'}</strong>
          <span className="badge ml-auto">{compiledWaypoints} waypoints</span>
        </div>
        <ul className="space-y-1">
          <li className="flex items-center gap-1.5" style={{ color: errors.length ? 'var(--danger)' : 'var(--success)' }}>
            {errors.length ? <ShieldAlert size={12}/> : <CheckCircle2 size={12}/>}
            {errors.length
              ? `${errors.length} action${errors.length === 1 ? '' : 's'} could not be compiled`
              : 'Every action compiled'}
          </li>
          {warnings.length > 0 && (
            <li className="flex items-center gap-1.5" style={{ color: 'var(--warning)' }}>
              <ShieldAlert size={12}/>{warnings.length} warning{warnings.length === 1 ? '' : 's'} to review
            </li>
          )}
          {errors.slice(0, 3).map((note, index) => (
            <li key={index} className="ps-4 text-2xs" style={{ color: 'var(--muted)' }}>
              {note.entity}, action {note.task_index + 1}: {note.message}
            </li>
          ))}
        </ul>
      </section>
    )}

    {/* Primary actions get weight; transport and destructive actions do not. */}
    <div className="space-y-1.5">
      <button
        className="tool-button w-full justify-center font-semibold"
        style={{ minHeight: 36, background: 'var(--accent)', color: '#08131d', borderColor: 'var(--accent)' }}
        disabled={busy}
        onClick={() => void preview()}
      >
        {busy ? <><BrandLoader size={14} onAccent/>Working…</> : <><Sparkles size={14}/>Validate & Preview</>}
      </button>
      <button
        className="tool-button w-full justify-center"
        style={{ minHeight: 32, borderColor: 'var(--border)' }}
        disabled={busy}
        onClick={() => void save()}
      >
        <Save size={14}/>Save Mission
      </button>

      <div className="flex flex-wrap gap-1 pt-1">
        <button className="tool-button" onClick={() => { CesiumManager.instance?.scenario.play(); store.setScenarioPlaying(true); }}>
          <Play size={13}/>Play</button>
        <button className="tool-button" onClick={() => { CesiumManager.instance?.scenario.pause(); store.setScenarioPlaying(false); }}>
          <Pause size={13}/>Pause</button>
        <button className="tool-button" onClick={() => CesiumManager.instance?.scenario.restart()}>
          <RotateCcw size={13}/>Restart</button>
        <button className="tool-button ms-auto" onClick={clearAll}
          style={{ color: 'var(--danger)' }}
          title="Remove the animation from the globe, reset the clock and start a new plan">
          <Eraser size={13}/>Clear all</button>
      </div>
    </div>

    <div className="rounded-md border p-2" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-center gap-2">
        <Route2 size={14} style={{ color: 'var(--accent)' }}/><strong>Route from a drawn line</strong>
        <HelpTip label="How to turn a drawn line into a route" title="Route from a drawn line">
          <p>
            Draw a line with Draw → Polyline, or plan one in Analysis → Routes so it follows the
            ground. Leave it selected, then press the button.
          </p>
          <p>
            Arrival times are spread along the line by distance, so the selected mover travels at a
            constant speed between the scenario's start and end.
          </p>
        </HelpTip>
      </div>
      <button className="tool-button mt-2" onClick={routeFromSelection}>Use selected line as route</button>
    </div>

    <div className="rounded-md border p-2" style={{ borderColor: 'var(--border)' }}>
      <button className="flex w-full items-center gap-2" onClick={() => setShowCzml(v => !v)}>
        <Code size={14} style={{ color: 'var(--accent)' }}/><strong>CZML</strong>
        <span className="ml-auto" style={{ color: 'var(--muted)' }}>{showCzml ? 'Hide' : 'Show'}</span>
      </button>
      {showCzml && <>
        <p className="mt-1 text-2xs" style={{ color: 'var(--muted)' }}>
          The animation the globe actually plays. Editable — but applying it bypasses the scenario
          schema, so it is not validated.
        </p>
        <textarea className="input mt-2 h-48 w-full font-mono text-2xs" spellCheck={false}
          value={czmlText} onChange={e => setCzmlText(e.target.value)}
          placeholder="Press Validate & Preview to generate CZML, or paste your own here."/>
        <div className="mt-1 flex gap-1">
          <button className="tool-button" disabled={!czmlText.trim()} onClick={() => void applyCzml()}>Apply to globe</button>
          <button className="tool-button" disabled={!czmlText.trim()}
            onClick={() => { const blob = new Blob([czmlText], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${scenario.name.replace(/\s+/g, '-').toLowerCase()}.czml`; a.click(); URL.revokeObjectURL(url); }}>Download .czml</button>
          <button className="tool-button" onClick={() => setCzmlText(JSON.stringify(store.scenarioCzml, null, 2))}
            title="Discard edits and show the CZML generated from the plan above">Reset</button>
        </div>
      </>}
    </div>

    <AiScenarioPanel prompt={prompt} onPromptChange={setPrompt} onParse={() => void parseAi()} busy={busy}/>
  </div>;
}

/**
 * Keeps movers the server never saw.
 *
 * A mover with no tasks and no waypoints is not sent for compilation, so it is absent from the
 * response. Taking the response's entity list verbatim would therefore delete a mover the operator
 * had just added and was in the middle of filling in.
 */
function mergeEmpties(before: ScenarioSchema, after: ScenarioSchema): ScenarioEntity[] {
  const returned = new Set(after.entities.map(e => e.id));
  const kept = before.entities.filter(e => !returned.has(e.id) && !isPlannable(e));
  return [...after.entities, ...kept];
}

export type { ScenarioTask };
