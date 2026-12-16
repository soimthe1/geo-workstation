import { describe, expect, it } from 'vitest';
import { buildGanttModel, ganttTicks, playheadFraction } from '@/components/scenario/ganttModel';
import { assetSidc, assetById, assetsInDomain, ASSET_TEMPLATES } from '@/components/scenario/assetCatalogue';
import { validateSidc } from '@/milstd/sidc';
import type { ScenarioSchema } from '@/types/domain';

const START = '2026-08-20T06:00:00Z';
const at = (minutes: number) =>
  new Date(Date.parse(START) + minutes * 60_000).toISOString();

/** A compiled scenario shaped the way the task compiler returns one. */
const scenario = (over: Partial<ScenarioSchema> = {}): ScenarioSchema => ({
  name: 'T', status: 'draft', metadata: {},
  start_time: START, end_time: at(120),
  entities: [{
    id: 'e1', name: 'BRAVO', side: 'blue', group: null, asset_type: 'tank',
    orientation_mode: 'velocity', path_settings: {},
    tasks: [
      { type: 'start_at', at: { longitude: 8, latitude: 47 } },
      { type: 'move_to', to: { longitude: 8.2, latitude: 47 }, speed_kph: 40 },
      { type: 'hold', minutes: 15 },
    ],
    waypoints: [
      { longitude: 8, latitude: 47, altitude: 0, arrival_time: START, metadata: { task: 0, source: 'start_at' } },
      { longitude: 8.2, latitude: 47, altitude: 0, arrival_time: at(30), departure_time: at(45),
        metadata: { task: 1, source: 'move_to' } },
    ],
  }],
  ...over,
});

describe('the timeline is derived, never authored', () => {
  it('gives each task its own bar, positioned by the waypoints it produced', () => {
    const model = buildGanttModel(scenario())!;
    const bars = model.tracks[0].bars;
    expect(bars.map(b => b.taskIndex)).toEqual([0, 1]);
    // Task 1 ran 06:00 → 06:30 in a two-hour window: a quarter of the way across.
    const move = bars.find(b => b.taskIndex === 1)!;
    expect(move.end).toBeCloseTo(45 / 120, 5);
  });

  it('runs a bar to the departure time, so a hold does not vanish', () => {
    // A hold is stored as a departure on the waypoint already there. Reading only arrival times
    // would draw the plan as if the pause never happened.
    const move = buildGanttModel(scenario())!.tracks[0].bars.find(b => b.taskIndex === 1)!;
    expect(move.end).toBeGreaterThan(30 / 120);
    expect(move.endTime.toISOString()).toBe(at(45));
  });

  it('gives a move a real duration, even though it compiles to one waypoint', () => {
    // A `move_to` produces exactly one waypoint — where it arrives. Reading the bar's start from
    // that same waypoint made start and end the same instant, so every move read "06:30 – 06:30"
    // in the action list and dragging its edge to change speed divided by a zero duration and
    // silently did nothing. The travel time is the gap since the previous action finished.
    const move = buildGanttModel(scenario())!.tracks[0].bars.find(b => b.taskIndex === 1)!;
    const minutes = (move.endTime.getTime() - move.startTime.getTime()) / 60_000;
    expect(minutes).toBe(45);
    expect(move.startTime.getTime()).toBe(Date.parse(START));
  });

  it('keeps the drawn span and the stated times telling the same story', () => {
    // The fractions position the bar; the times are what the row and the drag arithmetic read.
    // If they disagree, a bar can look an hour long while claiming to take no time at all.
    const model = buildGanttModel(scenario())!;
    for (const bar of model.tracks[0].bars) {
      const fromFractions = (bar.end - bar.start) * model.spanMs;
      const fromTimes = bar.endTime.getTime() - bar.startTime.getTime();
      expect(Math.abs(fromFractions - fromTimes)).toBeLessThan(1000);
    }
  });

  it('abuts consecutive legs instead of leaving a gap the width of the leg', () => {
    const bars = buildGanttModel(scenario())!.tracks[0].bars;
    expect(bars[1].start).toBeCloseTo(bars[0].end, 5);
  });

  it('labels a bar with the same sentence the task list shows', () => {
    const bars = buildGanttModel(scenario())!.tracks[0].bars;
    expect(bars[1].label).toBe('Move to 47.0000, 8.2000 at 40 km/h');
  });

  it('carries a mark per waypoint, for the milestone diamonds', () => {
    const bars = buildGanttModel(scenario())!.tracks[0].bars;
    expect(bars[0].marks).toHaveLength(1);
    expect(bars[0].marks[0]).toBeCloseTo(0, 5);
  });

  it('still draws a track for a hand-authored route with no tasks', () => {
    // Routes taken from a drawn line have waypoints and no tasks. A silently missing row would
    // make a planner think the mover was not in the plan.
    const manual = scenario();
    manual.entities[0].tasks = [];
    manual.entities[0].waypoints = [
      { longitude: 8, latitude: 47, altitude: 0, arrival_time: START, metadata: {} },
      { longitude: 9, latitude: 48, altitude: 0, arrival_time: at(60), metadata: {} },
    ];
    const bars = buildGanttModel(manual)!.tracks[0].bars;
    expect(bars).toHaveLength(1);
    expect(bars[0].taskIndex).toBe(-1);
    expect(bars[0].end).toBeCloseTo(0.5, 5);
  });

  it('drops movers with nothing to draw rather than showing an empty row', () => {
    const empty = scenario();
    empty.entities = [...empty.entities, {
      id: 'e2', name: 'EMPTY', orientation_mode: 'velocity', path_settings: {},
      tasks: [], waypoints: [],
    }];
    expect(buildGanttModel(empty)!.tracks.map(t => t.entityId)).toEqual(['e1']);
  });

  it('returns nothing rather than dividing by zero on a zero-length window', () => {
    expect(buildGanttModel(scenario({ end_time: START }))).toBe(null);
    expect(buildGanttModel(null)).toBe(null);
  });

  it('keeps every bar inside the window even if a waypoint sits outside it', () => {
    const overrun = scenario({ end_time: at(20) });
    for (const bar of buildGanttModel(overrun)!.tracks[0].bars) {
      expect(bar.start).toBeGreaterThanOrEqual(0);
      expect(bar.end).toBeLessThanOrEqual(1);
    }
  });
});

describe('the time axis', () => {
  it('ticks in round numbers rather than a fixed count', () => {
    // A fixed number of ticks across an arbitrary span produces labels like 07:23, which nobody
    // can line a plan up against.
    const ticks = ganttTicks(new Date(START), new Date(at(120)));
    expect(ticks.every(t => /:(00|15|30|45)$/.test(t.label))).toBe(true);
  });

  it('does not overcrowd a long plan', () => {
    const ticks = ganttTicks(new Date(START), new Date(at(12 * 60)));
    expect(ticks.length).toBeLessThanOrEqual(11);
    expect(ticks.length).toBeGreaterThan(3);
  });

  it('copes with a very short plan', () => {
    expect(ganttTicks(new Date(START), new Date(at(3))).length).toBeGreaterThan(0);
  });
});

describe('the playhead', () => {
  const model = buildGanttModel(scenario())!;

  it('sits proportionally inside the window', () => {
    expect(playheadFraction(model, new Date(at(60)))).toBeCloseTo(0.5, 5);
  });

  it('is absent outside the window rather than clamped to an edge', () => {
    // Clamping would park the playhead on 0 or 1 and imply the scenario is at its start or end.
    expect(playheadFraction(model, new Date(at(-5)))).toBe(null);
    expect(playheadFraction(model, new Date(at(200)))).toBe(null);
  });
});

describe('the asset catalogue', () => {
  it('composes a valid 2525 code for every template on every side', () => {
    for (const template of ASSET_TEMPLATES) {
      for (const side of ['blue', 'red', 'green', 'neutral', 'unknown'] as const) {
        const code = assetSidc(template, side);
        expect(code, `${template.id}/${side}`).toHaveLength(15);
        expect(validateSidc(code), `${template.id}/${side}`).toEqual([]);
      }
    }
  });

  it('gives a friendly asset a friend frame and a hostile one a hostile frame', () => {
    const tank = assetById('tank')!;
    expect(assetSidc(tank, 'blue')[1]).toBe('F');
    expect(assetSidc(tank, 'red')[1]).toBe('H');
    expect(assetSidc(tank, 'unknown')[1]).toBe('U');
  });

  it('only ever points at a model that ships with the application', async () => {
    // A catalogue entry naming a file that is not in public/models fails silently at placement
    // time — the mover simply has no model and nothing says why.
    const shipped = new Set([
      'Box.glb', 'CesiumAir.glb', 'building.glb', 'fixed-wing.glb', 'helicopter.glb',
      'patrol-ship.glb', 'radar.glb', 'tank.glb', 'truck.glb',
    ]);
    for (const template of ASSET_TEMPLATES) {
      if (!template.model) continue;
      expect(shipped.has(template.model.split('/').pop()!), template.model).toBe(true);
    }
  });

  it('has unique ids, so a mover records unambiguously what it is', () => {
    const ids = ASSET_TEMPLATES.map(t => t.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('filters by domain and by free text', () => {
    expect(assetsInDomain('air').every(t => t.domain === 'air')).toBe(true);
    expect(assetsInDomain('all', 'tank').map(t => t.id)).toEqual(['tank']);
    expect(assetsInDomain('sea', 'tank')).toEqual([]);
    expect(assetsInDomain('all').length).toBe(ASSET_TEMPLATES.length);
  });
});

// ---------------------------------------------------------------------------------------------

import { resizeTask, shiftTaskStart, SNAP_MINUTES } from '@/components/scenario/ganttModel';
import type { ScenarioTask } from '@/types/domain';

/**
 * Dragging a bar.
 *
 * The rule every test here defends: **a drag becomes a change to a task's own parameters, never an
 * edit of a compiled waypoint.** Waypoints are derived, so a waypoint edit is undone by the next
 * compile — the bar would spring back and the feature would look broken. That is why none of these
 * functions touch a coordinate or a timestamp the compiler owns.
 */
const PLAN_START = new Date('2026-08-20T06:00:00Z');

const plan = (): ScenarioTask[] => ([
  { type: 'start_at', at: { longitude: 8, latitude: 47 }, time: '2026-08-20T06:00:00Z' },
  { type: 'move_to', to: { longitude: 8.2, latitude: 47 }, speed_kph: 40 },
  { type: 'orbit', centre: { longitude: 8.2, latitude: 47 }, radius_m: 3000, minutes: 20 },
]);

describe('moving when an action starts', () => {
  it('expresses a delay as a hold, which is a word the task language already has', () => {
    // The alternative — a new "delay" field — would be a schema change for something the plan can
    // already say.
    const result = shiftTaskStart(plan(), 1, 10, PLAN_START);
    expect(result.tasks.map(t => t.type)).toEqual(['start_at', 'hold', 'move_to', 'orbit']);
    expect((result.tasks[1] as any).minutes).toBe(10);
  });

  it('lengthens an existing hold rather than stacking a second one', () => {
    const withHold: ScenarioTask[] = [
      { type: 'start_at', at: { longitude: 8, latitude: 47 } },
      { type: 'hold', minutes: 10 },
      { type: 'move_to', to: { longitude: 8.2, latitude: 47 }, speed_kph: 40 },
    ];
    const result = shiftTaskStart(withHold, 2, 5, PLAN_START);
    expect(result.tasks.filter(t => t.type === 'hold')).toHaveLength(1);
    expect((result.tasks[1] as any).minutes).toBe(15);
  });

  it('removes a hold dragged away entirely, rather than leaving one of zero length', () => {
    const withHold: ScenarioTask[] = [
      { type: 'start_at', at: { longitude: 8, latitude: 47 } },
      { type: 'hold', minutes: 10 },
      { type: 'move_to', to: { longitude: 8.2, latitude: 47 }, speed_kph: 40 },
    ];
    const result = shiftTaskStart(withHold, 2, -10, PLAN_START);
    expect(result.tasks.map(t => t.type)).toEqual(['start_at', 'move_to']);
    expect(result.summary).toMatch(/Removed/);
  });

  it('refuses to drag an action earlier than the one before it, and says so', () => {
    // Silently clamping to zero would leave the bar somewhere the operator did not put it, with no
    // explanation — which reads as the drag being broken.
    const result = shiftTaskStart(plan(), 1, -30, PLAN_START);
    expect(result.noop).toBe(true);
    expect(result.tasks).toEqual(plan());
    expect(result.summary).toMatch(/Nothing to shorten/);
  });

  it('shifts the whole plan when the first action is dragged', () => {
    // Compared as an instant, not as a string: the exact ISO spelling (milliseconds or not) is
    // not part of the contract, and asserting it would break on a formatting change that means
    // nothing.
    const result = shiftTaskStart(plan(), 0, 30, PLAN_START);
    expect(Date.parse((result.tasks[0] as any).time)).toBe(Date.parse('2026-08-20T06:30:00Z'));
    expect(result.summary).toContain('06:30');
  });

  it('snaps to the grid, so a pixel of jitter cannot produce 9.4 minutes', () => {
    const result = shiftTaskStart(plan(), 1, 10.4, PLAN_START);
    expect((result.tasks[1] as any).minutes % SNAP_MINUTES).toBe(0);
  });

  it('does nothing at all for a zero-length drag', () => {
    expect(shiftTaskStart(plan(), 1, 0, PLAN_START).noop).toBe(true);
  });
});

describe('changing how long an action takes', () => {
  it('sets the minutes directly on a timed action', () => {
    const result = resizeTask(plan(), 2, 20, 35);
    expect((result.tasks[2] as any).minutes).toBe(35);
    expect(result.summary).toContain('35 min');
  });

  it('scales a move by speed, because dragging cannot move where the leg ends', () => {
    // Duration = distance ÷ speed, and the distance is not the drag's to change. Scaling by the
    // ratio of durations is exact — the distance cancels — and needs no geodesy in the browser.
    const result = resizeTask(plan(), 1, 30, 60);
    expect((result.tasks[1] as any).speed_kph).toBe(20);
    expect((result.tasks[1] as any).to).toEqual(plan()[1] && (plan()[1] as any).to);
  });

  it('makes a move faster when its bar is shortened', () => {
    expect((resizeTask(plan(), 1, 30, 15).tasks[1] as any).speed_kph).toBe(80);
  });

  it('moves the arrival when a move was given a time rather than a speed', () => {
    const timed: ScenarioTask[] = [
      { type: 'start_at', at: { longitude: 8, latitude: 47 } },
      { type: 'move_to', to: { longitude: 8.2, latitude: 47 }, arrive_by: '2026-08-20T07:00:00Z' },
    ];
    const result = resizeTask(timed, 1, 60, 90);
    expect(Date.parse((result.tasks[1] as any).arrive_by))
      .toBe(Date.parse('2026-08-20T07:30:00Z'));
  });

  it('never produces a zero or negative speed', () => {
    const result = resizeTask(plan(), 1, 30, 100000);
    expect((result.tasks[1] as any).speed_kph).toBeGreaterThanOrEqual(1);
  });

  it('never collapses an action to nothing', () => {
    const result = resizeTask(plan(), 2, 20, -5);
    expect((result.tasks[2] as any).minutes).toBeGreaterThan(0);
  });

  it('says a start point has no duration rather than silently ignoring the drag', () => {
    const result = resizeTask(plan(), 0, 0.5, 20);
    expect(result.noop).toBe(true);
    expect(result.summary).toMatch(/no duration/);
  });

  it('leaves every other action untouched', () => {
    const before = plan();
    const after = resizeTask(before, 1, 30, 45).tasks;
    expect(after[0]).toEqual(before[0]);
    expect(after[2]).toEqual(before[2]);
  });

  it('is a pure function — the input array is never mutated', () => {
    const before = plan();
    const snapshot = JSON.stringify(before);
    resizeTask(before, 1, 30, 45);
    shiftTaskStart(before, 1, 10, PLAN_START);
    expect(JSON.stringify(before)).toBe(snapshot);
  });
});
