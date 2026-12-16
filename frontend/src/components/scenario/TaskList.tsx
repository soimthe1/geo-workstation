import { useState } from 'react';
import {
  AlertTriangle, Check, ChevronDown, Clock, Info, ListOrdered, MapPin, RotateCw,
  SlidersHorizontal, Trash2,
} from 'lucide-react';
import type { ScenarioDiagnostic, ScenarioEntity, ScenarioTask, TaskPoint } from '@/types/domain';
import { appendTask, describeTask } from './tasks';
import { HelpTip } from '@/components/layout/HelpTip';
import { buildGanttModel } from './ganttModel';

/**
 * The selected mover's actions: what it is meant to do, in order.
 *
 * A task is an intention with parameters — go there, wait, circle this — and the server derives
 * every coordinate and timestamp from it. That is why this list is short enough to check by eye
 * while the waypoint table it compiles into may run to thirty rows.
 *
 * Each row shows three things: the intention as a sentence, the time window the compiler worked
 * out for it, and the compiler's verdict on it. A failure therefore has a *location* — "task 3:
 * arriving by 07:30 is not possible, the entity is not free until 08:10" rather than "LLM output
 * could not be validated".
 *
 * Selecting a row opens its parameters for editing. Previously a task could only be deleted and
 * re-added to change a number, which is why a wrong speed meant re-picking the point on the map.
 */

interface Props {
  /** The whole mover, so a row can show the time window compiled for its task. */
  entity: ScenarioEntity;
  diagnostics: ScenarioDiagnostic[];
  /** Asks the operator for a point on the globe. Resolves null if they cancel. */
  pickPoint: (hint: string) => Promise<TaskPoint | null>;
  onChange: (tasks: ScenarioTask[]) => void;
}

/*
 * `.input` sets width:100% for the three dozen full-width fields that want it, and a Tailwind
 * `w-14` cannot beat it — both rules have one class of specificity and the component class is
 * declared later. An inline width is the honest way to say "this one is narrow"; the alternative
 * is an `!important` modifier on every small field.
 */
const NARROW = { width: 58 } as const;

const SEVERITY_COLOUR = {
  error: 'var(--danger)',
  warning: 'var(--warning)',
  info: 'var(--muted)',
} as const;

const TASK_ICON = {
  start_at: MapPin,
  move_to: MapPin,
  hold: Clock,
  orbit: RotateCw,
  patrol: RotateCw,
} as const;

const hhmm = (date: Date) => date.toISOString().slice(11, 16);

/** Editable numeric parameters for one task, mirroring what the compiler reads. */
function TaskParameters({ task, onPatch }: {
  task: ScenarioTask;
  onPatch: (patch: Partial<ScenarioTask>) => void;
}) {
  const field = (label: string, value: number, unit: string, onSet: (n: number) => void,
                 step = 1, min = 0.1) => (
    <label className="flex items-center gap-1 text-2xs" style={{ color: 'var(--muted)' }}>
      {label}
      <input
        className="input text-center" style={NARROW} type="number" min={min} step={step}
        value={value}
        title={`${label} (${unit})`}
        onChange={event => {
          const next = Number(event.target.value);
          if (Number.isFinite(next) && next > 0) onSet(next);
        }}
      />
      {unit}
    </label>
  );

  if (task.type === 'move_to' && task.speed_kph != null) {
    return field('at', task.speed_kph, 'km/h', value => onPatch({ speed_kph: value } as any));
  }
  if (task.type === 'hold') {
    return field('for', task.minutes, 'min', value => onPatch({ minutes: value } as any));
  }
  if (task.type === 'orbit') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {field('radius', task.radius_m / 1000, 'km',
          value => onPatch({ radius_m: value * 1000 } as any), 0.1)}
        {field('for', task.minutes, 'min', value => onPatch({ minutes: value } as any))}
      </div>
    );
  }
  if (task.type === 'patrol') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        {field('laps', task.laps ?? 1, '', value => onPatch({ laps: Math.round(value) } as any), 1, 1)}
        {task.minutes != null
          ? field('over', task.minutes, 'min', value => onPatch({ minutes: value } as any))
          : field('at', task.speed_kph ?? 0, 'km/h', value => onPatch({ speed_kph: value } as any))}
      </div>
    );
  }
  return (
    <p className="text-2xs" style={{ color: 'var(--muted)' }}>
      {task.type === 'start_at'
        ? 'Where this mover begins. Change it by removing the action and picking a new point.'
        : 'This action has no editable parameters — its arrival time was given rather than derived.'}
    </p>
  );
}

export function TaskList({ entity, diagnostics, pickPoint, onChange }: Props) {
  const tasks = entity.tasks ?? [];
  const [selected, setSelected] = useState<number | null>(null);
  const [speed, setSpeed] = useState(40);
  const [holdMinutes, setHoldMinutes] = useState(15);
  const [orbitRadius, setOrbitRadius] = useState(3);
  const [orbitMinutes, setOrbitMinutes] = useState(20);

  /*
   * Time windows come from the same derivation the mission timeline uses, so a row and its bar can
   * never disagree. Computing them here from waypoint metadata would be a second implementation of
   * the same arithmetic, and the two would drift.
   */
  const bars = buildGanttModel({
    name: entity.name, status: 'draft', metadata: {},
    start_time: entity.waypoints[0]?.arrival_time ?? new Date().toISOString(),
    end_time: entity.waypoints[entity.waypoints.length - 1]?.departure_time
      ?? entity.waypoints[entity.waypoints.length - 1]?.arrival_time
      ?? new Date(Date.now() + 60_000).toISOString(),
    entities: [entity],
  })?.tracks[0]?.bars ?? [];
  const windowFor = (index: number) => bars.find(bar => bar.taskIndex === index);

  const patchTask = (index: number, patch: Partial<ScenarioTask>) => onChange(
    tasks.map((task, i) => (i === index ? ({ ...task, ...patch } as ScenarioTask) : task)),
  );

  const addMove = async () => {
    const point = await pickPoint('Click where this mover should go. Esc to cancel.');
    if (!point) return;
    // If this is the first task the picked point is the start, not a destination — a list that
    // begins with a move has nothing to move from, and asking the operator to say so twice is the
    // kind of friction that makes a tool feel bureaucratic.
    onChange(tasks.length === 0
      ? [{ type: 'start_at', at: point }]
      : appendTask(tasks, { type: 'move_to', to: point, speed_kph: speed }));
  };

  const addOrbit = async () => {
    const point = await pickPoint('Click the centre of the orbit. Esc to cancel.');
    if (!point) return;
    onChange(appendTask(
      tasks,
      { type: 'orbit', centre: point, radius_m: orbitRadius * 1000, minutes: orbitMinutes },
      point,
    ));
  };

  const addHold = () => {
    if (!tasks.length) return;
    onChange([...tasks, { type: 'hold', minutes: holdMinutes }]);
  };

  return (
    <section className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
      <header className="flex items-center gap-2 border-b px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
        <ListOrdered size={14} style={{ color: 'var(--accent)' }}/>
        <strong>Tasks</strong>
        <span className="badge">{tasks.length}</span>
        <HelpTip label="What tasks are" title="Tasks" align="end">
          <p>
            What this mover is meant to do, in order. Positions and times are worked out from
            these — you give the intention, the application does the arithmetic and tells you what
            it came to.
          </p>
          <p>
            Each row shows the time window the compiler worked out, and a tick once it compiled.
            The sliders icon opens that action's parameters.
          </p>
          <p>You can also drag its bar on the mission timeline under the map.</p>
        </HelpTip>
      </header>

      <div className="p-2">
        {tasks.length === 0 && (
          <p className="card p-3 text-center" style={{ color: 'var(--muted)' }}>
            No tasks yet. Press "Move to" and click the map — the first click is where it starts.
          </p>
        )}

        <ol className="space-y-1">
          {tasks.map((task, index) => {
            const notes = diagnostics.filter(d => d.task_index === index);
            const worst = notes.find(n => n.severity === 'error')
              ?? notes.find(n => n.severity === 'warning');
            const span = windowFor(index);
            const isOpen = selected === index;
            const Icon = TASK_ICON[task.type] ?? MapPin;

            return (
              <li
                key={index}
                className="rounded-md border"
                style={{
                  borderColor: worst?.severity === 'error' ? 'var(--danger)'
                    : isOpen ? 'var(--accent)' : 'var(--border-soft)',
                  background: isOpen ? 'color-mix(in srgb, var(--accent) 10%, transparent)' : 'var(--panel2)',
                }}
              >
                {/*
                  The row itself is not a button.

                  Its text is the task description, so a button wrapping it would take that text as
                  its accessible name — and "Move to Lausanne at 40 km/h" contains "Move to", which is
                  the name of the control that *adds* one. Two elements answering to the same name
                  is ambiguous for a screen reader and for a test, so the disclosure lives in its
                  own chevron with a name of its own.
                */}
                <div className="flex items-start gap-1.5 p-1.5">
                  <span
                    className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-2xs font-bold"
                    style={{ background: 'var(--accent)', color: '#08131d' }}
                  >
                    {index + 1}
                  </span>
                  <Icon size={13} className="mt-0.5 shrink-0" style={{ color: 'var(--muted)' }}/>
                  <span className="min-w-0 flex-1">
                    <span className="block leading-tight">{describeTask(task)}</span>
                    {span && (
                      <span className="block font-mono text-2xs leading-tight"
                        style={{ color: 'var(--muted)' }}>
                        {hhmm(span.startTime)} – {hhmm(span.endTime)}
                      </span>
                    )}
                  </span>
                  {!worst && span && (
                    <span className="mt-0.5 shrink-0" title="Compiled">
                      <Check size={13} style={{ color: 'var(--success)' }}/>
                    </span>
                  )}
                  <button
                    className="rail-button" style={{ height: 22, width: 22 }}
                    title={`${isOpen ? 'Hide' : 'Edit'} parameters for action ${index + 1}`}
                    aria-expanded={isOpen}
                    onClick={() => setSelected(isOpen ? null : index)}
                  >
                    {isOpen ? <ChevronDown size={12}/> : <SlidersHorizontal size={12}/>}
                  </button>
                  <button className="rail-button" style={{ height: 22, width: 22 }}
                    title={`Remove task ${index + 1}`}
                    onClick={() => {
                      setSelected(null);
                      onChange(tasks.filter((_, i) => i !== index));
                    }}>
                    <Trash2 size={12}/>
                  </button>
                </div>

                {isOpen && (
                  <div className="border-t px-2 py-1.5" style={{ borderColor: 'var(--border-soft)' }}>
                    <div className="label">Action parameters</div>
                    <TaskParameters task={task} onPatch={patch => patchTask(index, patch)}/>
                    <p className="mt-1 text-2xs" style={{ color: 'var(--muted)' }}>
                      Press "Validate &amp; Preview" to recompile.
                    </p>
                  </div>
                )}

                {notes.map((note, noteIndex) => (
                  <div key={noteIndex}
                    className="flex items-start gap-1 border-t px-2 py-1 text-2xs"
                    style={{ color: SEVERITY_COLOUR[note.severity], borderColor: 'var(--border-soft)' }}>
                    {note.severity === 'info'
                      ? <Info size={11} className="mt-0.5 shrink-0"/>
                      : <AlertTriangle size={11} className="mt-0.5 shrink-0"/>}
                    <span>{note.message}</span>
                  </div>
                ))}
              </li>
            );
          })}
        </ol>

        {/*
          One row per task type: the verb on the left, its parameters on the right. The units are
          secondary text so the numbers themselves stay the thing the eye lands on, and the row
          never wraps — a "Start at" that breaks across two lines reads as two controls.
        */}
        <div className="card mt-2 space-y-1.5 p-2">
          <div className="label">Add action</div>
          <div className="flex items-center gap-1.5">
            <button className="tool-button w-[92px] shrink-0 justify-start whitespace-nowrap"
              onClick={() => void addMove()}>
              <MapPin size={13}/>{tasks.length ? 'Move to' : 'Start at'}
            </button>
            <label className="ml-auto flex items-center gap-1 text-2xs" style={{ color: 'var(--muted)' }}>
              at
              <input className="input shrink-0 text-center" style={NARROW} type="number" min={1} value={speed}
                title="Speed for a new move, in km/h"
                onChange={event => setSpeed(Number(event.target.value))}/>
              km/h
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            <button className="tool-button w-[92px] shrink-0 justify-start whitespace-nowrap"
              onClick={addHold} disabled={!tasks.length}>
              <Clock size={13}/>Hold
            </button>
            <label className="ml-auto flex items-center gap-1 text-2xs" style={{ color: 'var(--muted)' }}>
              for
              <input className="input shrink-0 text-center" style={NARROW} type="number" min={1} value={holdMinutes}
                title="Length of a new hold, in minutes"
                onChange={event => setHoldMinutes(Number(event.target.value))}/>
              min
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            <button className="tool-button w-[92px] shrink-0 justify-start whitespace-nowrap"
              onClick={() => void addOrbit()}>
              <RotateCw size={13}/>Orbit
            </button>
            <label className="ml-auto flex items-center gap-1 text-2xs" style={{ color: 'var(--muted)' }}>
              <input className="input shrink-0 text-center" style={NARROW} type="number" min={0.1} step={0.1}
                value={orbitRadius} title="Orbit radius, in kilometres"
                onChange={event => setOrbitRadius(Number(event.target.value))}/>
              km for
              <input className="input shrink-0 text-center" style={NARROW} type="number" min={1} value={orbitMinutes}
                title="Orbit duration, in minutes"
                onChange={event => setOrbitMinutes(Number(event.target.value))}/>
              min
            </label>
          </div>
        </div>
      </div>
    </section>
  );
}
