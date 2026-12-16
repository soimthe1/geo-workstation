import type { ScenarioEntity, ScenarioSchema, ScenarioTask } from '@/types/domain';
import { describeTask } from './tasks';

/**
 * Turning a compiled scenario into timeline tracks.
 *
 * The bars are **derived, never authored**. Each compiled waypoint carries `metadata.task`, the
 * index of the task that produced it, so a task's bar is simply the span between the first and
 * last waypoint bearing its index. Nothing here invents a time, and dragging a bar is not offered:
 * this is a picture of the plan the compiler produced, which is exactly what makes it safe to add
 * without touching the pipeline.
 *
 * A mover with hand-authored waypoints and no tasks still gets a track — one bar covering its
 * whole route — because a planner comparing movers should not have a row silently missing.
 */

export interface GanttBar {
  /** Index of the task this bar came from, or -1 for a hand-authored route. */
  taskIndex: number;
  label: string;
  /** Fraction of the scenario window, 0..1. */
  start: number;
  end: number;
  startTime: Date;
  endTime: Date;
  /** Waypoints inside this bar, for the milestone diamonds. */
  marks: number[];
}

export interface GanttTrack {
  entityId: string;
  name: string;
  side: string;
  assetType: string | null;
  bars: GanttBar[];
}

export interface GanttModel {
  startTime: Date;
  endTime: Date;
  spanMs: number;
  tracks: GanttTrack[];
  /** Evenly spaced tick labels across the window. */
  ticks: Array<{ at: number; label: string }>;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

const hhmm = (date: Date) =>
  `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`;

/**
 * Tick labels across the window.
 *
 * Spacing is chosen from the span so the axis reads in round numbers — a two-hour plan ticks every
 * fifteen minutes, an eight-hour plan every hour. Fixed tick counts produce labels like 07:23,
 * which nobody can line a plan up against.
 */
export function ganttTicks(startTime: Date, endTime: Date): Array<{ at: number; label: string }> {
  const spanMs = endTime.getTime() - startTime.getTime();
  if (!(spanMs > 0)) return [];

  const minute = 60_000;
  const steps = [minute, 2 * minute, 5 * minute, 10 * minute, 15 * minute, 30 * minute,
                 60 * minute, 2 * 60 * minute, 3 * 60 * minute, 6 * 60 * minute,
                 12 * 60 * minute, 24 * 60 * minute];
  // Aim for six to ten labels; take the first step that does not overcrowd.
  const step = steps.find(candidate => spanMs / candidate <= 10) ?? steps[steps.length - 1];

  const ticks: Array<{ at: number; label: string }> = [];
  const first = Math.ceil(startTime.getTime() / step) * step;
  for (let t = first; t <= endTime.getTime(); t += step) {
    ticks.push({ at: clamp01((t - startTime.getTime()) / spanMs), label: hhmm(new Date(t)) });
  }
  return ticks;
}

function barsForEntity(entity: ScenarioEntity, startMs: number, spanMs: number): GanttBar[] {
  const waypoints = entity.waypoints ?? [];
  if (!waypoints.length) return [];

  const at = (iso: string) => clamp01((new Date(iso).getTime() - startMs) / spanMs);
  const latest = (index: number) => {
    const wp = waypoints[index];
    // A hold is a departure time on the waypoint already there, so the bar has to run to the
    // departure or the pause simply vanishes from the timeline.
    return wp.departure_time ? at(wp.departure_time) : at(wp.arrival_time);
  };

  const tasks = entity.tasks ?? [];
  if (!tasks.length) {
    return [{
      taskIndex: -1,
      label: `${entity.name} route`,
      start: at(waypoints[0].arrival_time),
      end: latest(waypoints.length - 1),
      startTime: new Date(waypoints[0].arrival_time),
      endTime: new Date(waypoints[waypoints.length - 1].departure_time
        ?? waypoints[waypoints.length - 1].arrival_time),
      marks: waypoints.map(wp => at(wp.arrival_time)),
    }];
  }

  /** The instant a waypoint is finished with — its departure if it has one, else its arrival. */
  const leaves = (index: number) => new Date(
    waypoints[index].departure_time ?? waypoints[index].arrival_time).getTime();

  const bars: GanttBar[] = [];
  for (let taskIndex = 0; taskIndex < tasks.length; taskIndex++) {
    const owned = waypoints
      .map((wp, index) => ({ wp, index }))
      .filter(({ wp }) => (wp.metadata as any)?.task === taskIndex);
    if (!owned.length) continue;

    const firstIndex = owned[0].index;
    const lastIndex = owned[owned.length - 1].index;

    /*
     * A task's bar begins where the previous one left off.
     *
     * This is not only cosmetic. A `move_to` compiles to exactly *one* waypoint — the place it
     * arrives — so taking the bar's start from its own first waypoint made start and end the same
     * instant and the bar's duration zero. The travelling time is the gap between the previous
     * task finishing and this one arriving, which is precisely what the bar draws, so the times
     * have to be read the same way the fractions are. A zero duration is not a cosmetic slip
     * either: it made every move read "06:30 – 06:30" in the action list, and dragging a move's
     * edge to change its speed divided by it and silently did nothing.
     */
    const arrival = new Date(waypoints[firstIndex].arrival_time).getTime();
    const startMsOfBar = firstIndex > 0 ? Math.min(leaves(firstIndex - 1), arrival) : arrival;

    bars.push({
      taskIndex,
      label: describeTask(tasks[taskIndex]),
      start: clamp01((startMsOfBar - startMs) / spanMs),
      end: latest(lastIndex),
      startTime: new Date(startMsOfBar),
      endTime: new Date(leaves(lastIndex)),
      marks: owned.map(({ wp }) => at(wp.arrival_time)),
    });
  }
  return bars;
}

/** Builds the whole timeline model, or null when there is nothing with a duration to draw. */
export function buildGanttModel(scenario: ScenarioSchema | null | undefined): GanttModel | null {
  if (!scenario) return null;
  const startTime = new Date(scenario.start_time);
  const endTime = new Date(scenario.end_time);
  const spanMs = endTime.getTime() - startTime.getTime();
  if (!(spanMs > 0)) return null;

  const tracks = scenario.entities
    .map(entity => ({
      entityId: entity.id,
      name: entity.name,
      side: entity.side ?? 'blue',
      assetType: entity.asset_type ?? null,
      bars: barsForEntity(entity, startTime.getTime(), spanMs),
    }))
    .filter(track => track.bars.length > 0);

  if (!tracks.length) return null;
  return { startTime, endTime, spanMs, tracks, ticks: ganttTicks(startTime, endTime) };
}

/** Where the playhead sits in the window, as a fraction. Null when outside it. */
export function playheadFraction(model: GanttModel, currentTime: Date): number | null {
  const offset = currentTime.getTime() - model.startTime.getTime();
  if (offset < 0 || offset > model.spanMs) return null;
  return offset / model.spanMs;
}

// ---------------------------------------------------------------------------------------------
// Retiming a plan by dragging its bars.
//
// The rule that makes this safe: **a drag is translated into a change to a task's own parameters,
// never into an edit of a compiled waypoint.** Waypoints are derived, so editing one is undone by
// the next compile — the bar would spring back and the operator would rightly conclude the feature
// was broken. Everything below therefore maps a pixel movement onto a field the compiler already
// reads, which is why drag-to-retime needs no schema change at all.
//
// Two gestures, two meanings:
//
//   move the body   → when the action starts. Between actions that is the *delay* before it, which
//                     the task language already expresses as a `hold`.
//   drag the end    → how long the action takes. For a timed action that is its `minutes`; for a
//                     move it is the speed, because a move's duration is distance ÷ speed and the
//                     distance is not ours to change.
// ---------------------------------------------------------------------------------------------

/** Nothing finer than this is meaningful on a planning timeline, or draggable with a mouse. */
export const SNAP_MINUTES = 1;

/** Shortest action worth drawing. Below this a bar is a line and cannot be grabbed again. */
const MIN_DURATION_MINUTES = 0.5;

const snap = (minutes: number) =>
  Math.round(minutes / SNAP_MINUTES) * SNAP_MINUTES;

export interface RetimeResult {
  tasks: ScenarioTask[];
  /** What changed, in the operator's words. Shown as the drag's confirmation. */
  summary: string;
  /** True when the gesture had no representable effect and nothing was changed. */
  noop?: boolean;
}

/**
 * Moves when an action starts, by `deltaMinutes`.
 *
 * For the first action this shifts the whole plan, by setting the start time it begins at. For any
 * later action the delay is expressed as a hold in front of it: an existing hold is lengthened or
 * shortened, and one is inserted when there is none. Dragging earlier than the previous action can
 * finish is refused rather than silently clamped to zero, because a plan that quietly ignores the
 * gesture is worse than one that says it cannot.
 */
export function shiftTaskStart(
  tasks: ScenarioTask[],
  index: number,
  deltaMinutes: number,
  planStart: Date,
): RetimeResult {
  const delta = snap(deltaMinutes);
  if (!tasks[index] || delta === 0) return { tasks, summary: '', noop: true };

  if (index === 0) {
    const first = tasks[0];
    const from = first.type === 'start_at' && first.time ? new Date(first.time) : planStart;
    const moved = new Date(from.getTime() + delta * 60_000);
    const next = [...tasks];
    next[0] = first.type === 'start_at'
      ? { ...first, time: moved.toISOString() }
      : first;
    if (first.type !== 'start_at') return { tasks, summary: '', noop: true };
    return {
      tasks: next,
      summary: `Plan now starts at ${moved.toISOString().slice(11, 16)}`,
    };
  }

  const previous = tasks[index - 1];
  if (previous.type === 'hold') {
    const minutes = snap(previous.minutes + delta);
    const next = [...tasks];
    if (minutes < MIN_DURATION_MINUTES) {
      // The hold has been dragged away entirely. Removing it is what the operator asked for;
      // leaving a zero-length hold would clutter the list with an action that does nothing.
      next.splice(index - 1, 1);
      return { tasks: next, summary: 'Removed the wait before this action' };
    }
    next[index - 1] = { ...previous, minutes };
    return { tasks: next, summary: `Wait before this action is now ${minutes} min` };
  }

  if (delta < 0) {
    return {
      tasks,
      summary: 'Nothing to shorten — this action already follows the one before it',
      noop: true,
    };
  }

  const next = [...tasks];
  next.splice(index, 0, { type: 'hold', minutes: delta });
  return { tasks: next, summary: `Added a ${delta} min wait before this action` };
}

/**
 * Changes how long an action takes, to `newMinutes`.
 *
 * A timed action carries its duration directly. A move does not: its duration is distance ÷ speed,
 * and dragging the end of a leg cannot move the place it ends. The speed is therefore scaled by the
 * ratio of the two durations, which needs no geodesy and is exact — the distance cancels.
 */
export function resizeTask(
  tasks: ScenarioTask[],
  index: number,
  currentMinutes: number,
  newMinutes: number,
): RetimeResult {
  const task = tasks[index];
  const minutes = Math.max(MIN_DURATION_MINUTES, snap(newMinutes));
  if (!task || !(currentMinutes > 0) || minutes === snap(currentMinutes)) {
    return { tasks, summary: '', noop: true };
  }

  const write = (replacement: ScenarioTask, summary: string): RetimeResult => {
    const next = [...tasks];
    next[index] = replacement;
    return { tasks: next, summary };
  };

  switch (task.type) {
    case 'hold':
      return write({ ...task, minutes }, `Hold is now ${minutes} min`);

    case 'orbit':
      return write({ ...task, minutes }, `Orbit is now ${minutes} min`);

    case 'patrol':
      if (task.minutes != null) return write({ ...task, minutes }, `Patrol now takes ${minutes} min`);
      if (task.speed_kph != null) {
        const speed = Math.max(1, Math.round(task.speed_kph * (currentMinutes / minutes)));
        return write({ ...task, speed_kph: speed }, `Patrol speed is now ${speed} km/h`);
      }
      return { tasks, summary: '', noop: true };

    case 'move_to':
      if (task.speed_kph != null) {
        // distance cancels: new speed = old speed × old duration ÷ new duration.
        const speed = Math.max(1, Math.round(task.speed_kph * (currentMinutes / minutes)));
        return write({ ...task, speed_kph: speed }, `Speed is now ${speed} km/h`);
      }
      if (task.arrive_by) {
        const arrival = new Date(
          new Date(task.arrive_by).getTime() + (minutes - currentMinutes) * 60_000);
        return write({ ...task, arrive_by: arrival.toISOString() },
          `Arrives at ${arrival.toISOString().slice(11, 16)}`);
      }
      return { tasks, summary: '', noop: true };

    default:
      // `start_at` is a position in time, not a span. There is nothing to lengthen.
      return { tasks, summary: 'A start point has no duration to change', noop: true };
  }
}
