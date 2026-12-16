import { describe, expect, it } from 'vitest';
import {
  appendTask, describePoint, describeTask, diagnosticsFor, isPlannable, isResolved,
  pointsOf, unresolvedPlaces, worstSeverity,
} from '@/components/scenario/tasks';
import type { ScenarioDiagnostic, ScenarioEntity, ScenarioTask } from '@/types/domain';

const entity = (over: Partial<ScenarioEntity> = {}): ScenarioEntity => ({
  id: 'e', name: 'BRAVO', orientation_mode: 'velocity', path_settings: {},
  tasks: [], waypoints: [], ...over,
});

describe('describing a point', () => {
  it('prefers the name a person used', () => {
    expect(describePoint({ place: 'Port of Basel', longitude: 7.5926, latitude: 47.5873 }))
      .toBe('Port of Basel');
  });

  it('falls back to coordinates', () => {
    expect(describePoint({ longitude: 8.5417, latitude: 47.3769 })).toBe('47.3769, 8.5417');
  });

  it('says so plainly when there is nothing to show', () => {
    expect(describePoint({ place: null })).toBe('unspecified');
    expect(describePoint(undefined)).toBe('nowhere');
  });
});

describe('a task reads back as the plan', () => {
  // The whole justification for the task layer: a row you can check by eye. If these sentences do
  // not read as the intention that was authored, the abstraction is not earning its keep.
  const cases: Array<[ScenarioTask, string]> = [
    [{ type: 'start_at', at: { place: 'Bern' } }, 'Start at Bern'],
    [{ type: 'move_to', to: { place: 'Lausanne' }, speed_kph: 40 }, 'Move to Lausanne at 40 km/h'],
    [{ type: 'hold', minutes: 30 }, 'Hold 30 min'],
    [{ type: 'orbit', centre: { place: 'Target Alpha' }, radius_m: 3000, minutes: 20 },
      'Orbit Target Alpha at 3.0 km for 20 min'],
    [{ type: 'patrol', between: [{ place: 'A' }, { place: 'B' }], laps: 3, speed_kph: 12 },
      'Patrol A ↔ B × 3 laps at 12 km/h'],
  ];

  for (const [task, expected] of cases) {
    it(`describes ${task.type}`, () => expect(describeTask(task)).toBe(expected));
  }

  it('shows an arrival time in preference to a speed, because that is what was asked for', () => {
    expect(describeTask({ type: 'move_to', to: { place: 'Lausanne' },
                          arrive_by: '2026-08-20T08:30:00Z', speed_kph: 40 }))
      .toBe('Move to Lausanne, arriving 08:30');
  });

  it('mentions an anticlockwise orbit, since the default is not', () => {
    expect(describeTask({ type: 'orbit', centre: { place: 'X' }, radius_m: 1000,
                          minutes: 5, clockwise: false })).toContain('anticlockwise');
  });
});

describe('what a task refers to', () => {
  it('finds the points of every task type', () => {
    expect(pointsOf({ type: 'start_at', at: { place: 'A' } })).toHaveLength(1);
    expect(pointsOf({ type: 'move_to', to: { place: 'A' }, speed_kph: 1 })).toHaveLength(1);
    expect(pointsOf({ type: 'orbit', centre: { place: 'A' }, radius_m: 1, minutes: 1 })).toHaveLength(1);
    expect(pointsOf({ type: 'patrol', between: [{ place: 'A' }, { place: 'B' }], speed_kph: 1 }))
      .toHaveLength(2);
    expect(pointsOf({ type: 'hold', minutes: 1 })).toHaveLength(0);
  });

  it('knows a name without coordinates cannot be drawn', () => {
    expect(isResolved({ place: 'Port of Basel' })).toBe(false);
    expect(isResolved({ longitude: 55, latitude: 25 })).toBe(true);
  });

  it('lists unresolved names once each, so the operator is asked once', () => {
    expect(unresolvedPlaces(entity({ tasks: [
      { type: 'start_at', at: { place: 'Port of Basel' } },
      { type: 'move_to', to: { place: 'Port of Basel' }, speed_kph: 10 },
      { type: 'move_to', to: { longitude: 55, latitude: 25 }, speed_kph: 10 },
    ] }))).toEqual(['Port of Basel']);
  });
});

describe('adding a task', () => {
  it('inserts a start when the list begins with a move, because a move needs somewhere to leave', () => {
    const result = appendTask([], { type: 'move_to', to: { place: 'B' }, speed_kph: 10 },
                              { place: 'A' });
    expect(result.map(t => t.type)).toEqual(['start_at', 'move_to']);
  });

  it('does not insert a second start', () => {
    const existing: ScenarioTask[] = [{ type: 'start_at', at: { place: 'A' } }];
    const result = appendTask(existing, { type: 'move_to', to: { place: 'B' }, speed_kph: 10 },
                              { place: 'A' });
    expect(result.filter(t => t.type === 'start_at')).toHaveLength(1);
  });

  it('leaves the list alone when there is no start to infer', () => {
    const result = appendTask([], { type: 'hold', minutes: 5 });
    expect(result).toEqual([{ type: 'hold', minutes: 5 }]);
  });
});

describe('diagnostics', () => {
  const notes: ScenarioDiagnostic[] = [
    { entity: 'BRAVO', task_index: 2, severity: 'info', code: 'leg_speed', message: 'a' },
    { entity: 'ALPHA', task_index: 0, severity: 'error', code: 'no_start', message: 'b' },
    { entity: 'BRAVO', task_index: 1, severity: 'error', code: 'unresolved_place', message: 'c' },
    { entity: 'BRAVO', task_index: 0, severity: 'warning', code: 'orbit_entry_jump', message: 'd' },
  ];

  it('shows only this mover, worst first — a row should surface its problem, not its trivia', () => {
    expect(diagnosticsFor(notes, entity()).map(n => n.code))
      .toEqual(['unresolved_place', 'orbit_entry_jump', 'leg_speed']);
  });

  it('collapses to the single worst severity for a badge', () => {
    expect(worstSeverity(notes)).toBe('error');
    expect(worstSeverity(notes.filter(n => n.severity !== 'error'))).toBe('warning');
    expect(worstSeverity([])).toBe(null);
  });
});

describe('whether a mover is ready to compile', () => {
  // A freshly added mover is legitimately empty. It must be excluded from the payload rather than
  // rejected, or adding a mover would break a validate of the ones already finished.
  it('needs tasks or waypoints', () => {
    expect(isPlannable(entity())).toBe(false);
    expect(isPlannable(entity({ tasks: [{ type: 'hold', minutes: 1 }] }))).toBe(true);
    expect(isPlannable(entity({ waypoints: [
      { longitude: 55, latitude: 25, altitude: 0, arrival_time: '2026-08-20T06:00:00Z' },
    ] }))).toBe(true);
  });
});
