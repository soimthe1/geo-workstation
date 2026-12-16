import { describe, expect, it } from 'vitest';
import {
  circleToRing, controlPoints, detectAll, detectVisits, formatDwell, pointInRing, type Ring,
} from '@/cesium/geofence';

/**
 * When a plan crosses ground somebody is watching.
 *
 * The whole point of this feature is that it needs no live data — a compiled plan already says
 * where everything is at every second — so every case here is ordinary arithmetic over a plan, and
 * every one of them is a sentence an operator would want the panel to be able to say.
 */

/** A 1° box with its south-west corner at 7E 46N. Big, so the numbers stay readable. */
const BOX: Ring = [[7, 46], [8, 46], [8, 47], [7, 47]];

const at = (hour: number, minute = 0) =>
  `2026-08-06T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`;

const ms = (hour: number, minute = 0) => Date.parse(at(hour, minute));

const options = {
  entityId: 'e1', entityName: 'BRAVO', areaId: 'a1', areaName: 'NAI-3',
};

describe('point in ring', () => {
  it('finds a point inside', () => {
    expect(pointInRing(7.5, 46.5, BOX)).toBe(true);
  });

  it.each([[6.5, 46.5], [8.5, 46.5], [7.5, 45.5], [7.5, 47.5]])(
    'finds %s, %s outside', (longitude, latitude) => {
      expect(pointInRing(longitude, latitude, BOX)).toBe(false);
    },
  );

  it('handles a concave area, where a bounding box would be wrong', () => {
    /**
     * An L. The notch is inside the bounding box and outside the shape — which is exactly the
     * case a "does it overlap the extent" shortcut gets wrong, and exactly the shape somebody
     * draws when they trace a valley around a hill.
     */
    const L: Ring = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]];
    expect(pointInRing(0.5, 0.5, L)).toBe(true);
    expect(pointInRing(1.5, 1.5, L)).toBe(false);
  });

  it('is not fooled by a ring given in the other winding order', () => {
    const clockwise: Ring = [...BOX].reverse();
    expect(pointInRing(7.5, 46.5, clockwise)).toBe(true);
  });
});

describe('a circle as a ring', () => {
  it('narrows with latitude, because a degree of longitude does', () => {
    // A 10 km circle at 46°N reaches about 0.1293° east of its centre and 0.0898° north. Treating
    // them as equal makes a circle drawn in the Alps come out almost a third too narrow.
    const ring = circleToRing([8, 46], 10_000, 4);
    const width = Math.max(...ring.map(p => p[0])) - Math.min(...ring.map(p => p[0]));
    const height = Math.max(...ring.map(p => p[1])) - Math.min(...ring.map(p => p[1]));
    expect(width).toBeGreaterThan(height);
    expect(width / height).toBeCloseTo(1 / Math.cos((46 * Math.PI) / 180), 2);
  });

  it('contains its own centre and excludes a point beyond its radius', () => {
    const ring = circleToRing([8, 46], 10_000);
    expect(pointInRing(8, 46, ring)).toBe(true);
    expect(pointInRing(8.2, 46, ring)).toBe(false);
  });
});

describe('expanding a plan into control points', () => {
  it('turns a hold into two points, so time spent stationary inside an area is counted', () => {
    /**
     * A hold is stored as a `departure_time` on the waypoint already there. Without expanding it,
     * a vehicle that drives into an area and parks for an hour would be recorded as passing
     * straight through — the exact case a watch area is most often set up to catch.
     */
    const points = controlPoints([
      { longitude: 7, latitude: 46, arrival_time: at(6), departure_time: at(7) },
      { longitude: 9, latitude: 46, arrival_time: at(8) },
    ]);
    expect(points).toHaveLength(3);
    expect(points[0].time).toBe(ms(6));
    expect(points[1].time).toBe(ms(7));
    expect(points[1].longitude).toBe(points[0].longitude);
  });

  it('ignores a departure that is not after its arrival', () => {
    const points = controlPoints([
      { longitude: 7, latitude: 46, arrival_time: at(6), departure_time: at(6) },
    ]);
    expect(points).toHaveLength(1);
  });

  it('drops a waypoint with an unparseable time rather than producing NaN', () => {
    expect(controlPoints([
      { longitude: 7, latitude: 46, arrival_time: 'not a time' },
    ])).toEqual([]);
  });
});

describe('detecting visits', () => {
  it('reports a crossing with a time, not just the fact of it', () => {
    // Straight west to east across the box at a steady rate: in at 7, out at 8. Two hours to
    // cover 6→9, so the entry is a third of the way through and the exit two thirds.
    const visits = detectVisits([
      { longitude: 6, latitude: 46.5, arrival_time: at(6) },
      { longitude: 9, latitude: 46.5, arrival_time: at(9) },
    ], BOX, options);

    expect(visits).toHaveLength(1);
    expect(visits[0].enteredAt).toBeCloseTo(ms(7), -3.2);   // within a second or two of 07:00
    expect(visits[0].leftAt).toBeCloseTo(ms(8), -3.2);
    expect(visits[0].dwellSeconds).toBeCloseTo(3600, -1.5);
  });

  it('counts an entity that starts inside from the beginning of the plan', () => {
    // Not from its first crossing — it never crosses in. Reporting nothing would say the plan
    // never touches the area, which is the opposite of what is happening.
    const visits = detectVisits([
      { longitude: 7.5, latitude: 46.5, arrival_time: at(6) },
      { longitude: 9, latitude: 46.5, arrival_time: at(8) },
    ], BOX, options);

    expect(visits).toHaveLength(1);
    expect(visits[0].enteredAt).toBe(ms(6));
  });

  it('reports a null exit when the plan ends with the entity still inside', () => {
    /**
     * A fabricated exit time would be a statement about something that does not happen in this
     * plan. "It never came out" and "it left at 09:00" are different answers and the panel has to
     * be able to say which one it means.
     */
    const visits = detectVisits([
      { longitude: 6, latitude: 46.5, arrival_time: at(6) },
      { longitude: 7.5, latitude: 46.5, arrival_time: at(8) },
    ], BOX, options);

    expect(visits).toHaveLength(1);
    expect(visits[0].leftAt).toBeNull();
    expect(visits[0].dwellSeconds).toBeGreaterThan(0);
  });

  it('records a re-entry as a second visit, not a longer first one', () => {
    /**
     * A patrol that crosses an area four times has done four things. Merging them into one long
     * dwell would describe something that never happened, and the dwell figure is usually the
     * number somebody is looking at.
     */
    const visits = detectVisits([
      { longitude: 6, latitude: 46.5, arrival_time: at(6) },
      { longitude: 9, latitude: 46.5, arrival_time: at(8) },
      { longitude: 6, latitude: 46.5, arrival_time: at(10) },
    ], BOX, options);

    expect(visits).toHaveLength(2);
    expect(visits[0].leftAt).not.toBeNull();
    expect(visits[1].enteredAt).toBeGreaterThan(visits[0].leftAt!);
  });

  it('counts a hold inside the area as dwell', () => {
    const visits = detectVisits([
      { longitude: 6, latitude: 46.5, arrival_time: at(6) },
      { longitude: 7.5, latitude: 46.5, arrival_time: at(7), departure_time: at(9) },
      { longitude: 9, latitude: 46.5, arrival_time: at(10) },
    ], BOX, options);

    expect(visits).toHaveLength(1);
    // Two hours parked plus the legs in and out: comfortably more than the hold alone.
    expect(visits[0].dwellSeconds).toBeGreaterThan(7200);
  });

  it('says nothing about a plan that never goes near the area', () => {
    expect(detectVisits([
      { longitude: 13, latitude: 52, arrival_time: at(6) },
      { longitude: 14, latitude: 52, arrival_time: at(8) },
    ], BOX, options)).toEqual([]);
  });

  it('carries the entry position, so the event can be flown to', () => {
    const visits = detectVisits([
      { longitude: 6, latitude: 46.5, arrival_time: at(6) },
      { longitude: 9, latitude: 46.5, arrival_time: at(9) },
    ], BOX, options);

    expect(visits[0].entryPosition[0]).toBeCloseTo(7, 1);
    expect(visits[0].entryPosition[1]).toBeCloseTo(46.5, 3);
  });

  it('survives a plan with one waypoint, or none', () => {
    expect(detectVisits([], BOX, options)).toEqual([]);
    expect(detectVisits(
      [{ longitude: 13, latitude: 52, arrival_time: at(6) }], BOX, options,
    )).toEqual([]);
  });

  it('survives a ring that is not a shape', () => {
    expect(detectVisits([
      { longitude: 6, latitude: 46.5, arrival_time: at(6) },
      { longitude: 9, latitude: 46.5, arrival_time: at(9) },
    ], [[0, 0], [1, 1]], options)).toEqual([]);
  });
});

describe('across a whole plan', () => {
  it('orders every entity and area by when it happened', () => {
    const entities = [
      {
        id: 'e1', name: 'ALPHA', waypoints: [
          { longitude: 6, latitude: 46.5, arrival_time: at(8) },
          { longitude: 9, latitude: 46.5, arrival_time: at(11) },
        ],
      },
      {
        id: 'e2', name: 'BRAVO', waypoints: [
          { longitude: 6, latitude: 46.5, arrival_time: at(6) },
          { longitude: 9, latitude: 46.5, arrival_time: at(9) },
        ],
      },
    ];
    const areas = [{ id: 'a1', name: 'NAI-3', ring: BOX }];

    const visits = detectAll(entities, areas);
    expect(visits.map(visit => visit.entityName)).toEqual(['BRAVO', 'ALPHA']);
  });
});

describe('formatting a dwell', () => {
  it.each([
    [12, '12 s'],
    [89, '89 s'],
    [150, '3 min'],
    [1500, '25 min'],
    [3900, '1 h 05'],
    [7380, '2 h 03'],
  ])('%i seconds reads as %s', (seconds, expected) => {
    expect(formatDwell(seconds)).toBe(expected);
  });
});
