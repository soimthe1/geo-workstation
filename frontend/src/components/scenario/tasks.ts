import type { ScenarioDiagnostic, ScenarioEntity, ScenarioTask, TaskPoint } from '@/types/domain';

/**
 * Reading and writing the task layer in the panel.
 *
 * The server compiles tasks into waypoints; this module is only concerned with showing a task as a
 * sentence and building a new one. Nothing here derives a coordinate or a timestamp — that is the
 * compiler's job, and duplicating it in the browser would give two answers to the same question.
 */

const TIME = (iso: string | null | undefined) =>
  iso ? new Date(iso).toISOString().slice(11, 16) : '';

/** A point as a person would say it: a name if it has one, otherwise coordinates. */
export function describePoint(point: TaskPoint | undefined): string {
  if (!point) return 'nowhere';
  if (point.place) return point.place;
  if (typeof point.latitude === 'number' && typeof point.longitude === 'number') {
    return `${point.latitude.toFixed(4)}, ${point.longitude.toFixed(4)}`;
  }
  return 'unspecified';
}

/** Whether a point can be turned into a position without guessing. */
export const isResolved = (point: TaskPoint | undefined) =>
  typeof point?.latitude === 'number' && typeof point?.longitude === 'number';

/**
 * One task as a sentence.
 *
 * Deliberately the same vocabulary the operator used when authoring it, so a task list reads back
 * as the plan rather than as a data structure. A row that says "Orbit Target Alpha at 3.0 km for
 * 20 min" is checkable at a glance; `{"type":"orbit","radius_m":3000}` is not.
 */
export function describeTask(task: ScenarioTask): string {
  switch (task.type) {
    case 'start_at':
      return `Start at ${describePoint(task.at)}${task.time ? ` at ${TIME(task.time)}` : ''}`;
    case 'move_to':
      return `Move to ${describePoint(task.to)}${
        task.arrive_by ? `, arriving ${TIME(task.arrive_by)}`
        : task.speed_kph ? ` at ${task.speed_kph} km/h` : ''}`;
    case 'hold':
      return `Hold ${task.minutes} min`;
    case 'orbit':
      return `Orbit ${describePoint(task.centre)} at ${(task.radius_m / 1000).toFixed(1)} km for ${
        task.minutes} min${task.altitude ? `, ${task.altitude} m` : ''}${
        task.clockwise === false ? ', anticlockwise' : ''}`;
    case 'patrol':
      return `Patrol ${task.between.map(describePoint).join(' ↔ ')}${
        (task.laps ?? 1) > 1 ? ` × ${task.laps} laps` : ''}${
        task.minutes ? ` over ${task.minutes} min`
        : task.speed_kph ? ` at ${task.speed_kph} km/h` : ''}`;
    default:
      return 'Unknown task';
  }
}

/** Everything a task refers to, for checking whether it can be compiled yet. */
export function pointsOf(task: ScenarioTask): TaskPoint[] {
  switch (task.type) {
    case 'start_at': return [task.at];
    case 'move_to': return [task.to];
    case 'orbit': return [task.centre];
    case 'patrol': return task.between;
    default: return [];
  }
}

/** Place names in this entity's tasks that have no coordinates, so nothing can be drawn for them. */
export function unresolvedPlaces(entity: ScenarioEntity): string[] {
  const names = (entity.tasks ?? [])
    .flatMap(pointsOf)
    .filter(point => !isResolved(point))
    .map(point => point.place ?? 'unnamed');
  return [...new Set(names)];
}

/**
 * A task appended to an entity, with a start inserted if this is the first thing it does.
 *
 * A move with nothing to move from is the compiler's most common complaint and its most avoidable
 * one: if the operator picks two points, the first is obviously the start. Doing it here rather
 * than in the compiler keeps the compiler honest — it still refuses a list that begins with a
 * move — while making the interface behave the way a person expects.
 */
export function appendTask(tasks: ScenarioTask[], task: ScenarioTask,
                           startFrom?: TaskPoint): ScenarioTask[] {
  const needsStart = tasks.length === 0 && task.type !== 'start_at';
  if (needsStart && startFrom) return [{ type: 'start_at', at: startFrom }, task];
  return [...tasks, task];
}

/** The diagnostics belonging to one entity, worst first, so a row shows its problem not its trivia. */
const RANK = { error: 0, warning: 1, info: 2 } as const;

export function diagnosticsFor(diagnostics: ScenarioDiagnostic[], entity: ScenarioEntity) {
  return diagnostics
    .filter(diagnostic => diagnostic.entity === entity.name)
    .sort((a, b) => RANK[a.severity] - RANK[b.severity]);
}

/** The single worst severity across a set, for a badge on a collapsed row. */
export function worstSeverity(diagnostics: ScenarioDiagnostic[]) {
  if (diagnostics.some(d => d.severity === 'error')) return 'error' as const;
  if (diagnostics.some(d => d.severity === 'warning')) return 'warning' as const;
  return diagnostics.length ? ('info' as const) : null;
}

/** Whether this entity has anything for the server to compile or render. */
export const isPlannable = (entity: ScenarioEntity) =>
  Boolean(entity.waypoints.length || entity.tasks?.length);
