import { describe, expect, it } from 'vitest';
import { trailPositions } from '@/cesium/TrackHistory';

/**
 * The part of a plan a mover has already covered.
 *
 * All of the interesting behaviour is which vertices come out for a given window, and that is
 * arithmetic over timestamps — no globe involved. The drawing on top of it is four lines.
 */

const at = (hour: number) => `2026-08-06T${String(hour).padStart(2, '0')}:00:00Z`;
const ms = (hour: number) => Date.parse(at(hour));

/** Due east along 46°N: one degree an hour from 7 to 11, 06:00 to 10:00. */
const LEG = [
  { longitude: 7, latitude: 46, arrival_time: at(6) },
  { longitude: 8, latitude: 46, arrival_time: at(7) },
  { longitude: 9, latitude: 46, arrival_time: at(8) },
  { longitude: 10, latitude: 46, arrival_time: at(9) },
  { longitude: 11, latitude: 46, arrival_time: at(10) },
];

describe('the trail behind a mover', () => {
  it('covers the whole plan when the window reaches back past its start', () => {
    const trail = trailPositions(LEG, ms(0), ms(10));
    expect(trail[0][0]).toBeCloseTo(7, 6);
    expect(trail[trail.length - 1][0]).toBeCloseTo(11, 6);
  });

  it('stops at the clock, not at the end of the plan', () => {
    // The trail is history. Drawing the part that has not happened yet would make the future
    // indistinguishable from the past, which is the one thing it exists to separate.
    const trail = trailPositions(LEG, ms(0), ms(8));
    expect(trail[trail.length - 1][0]).toBeCloseTo(9, 6);
  });

  it('interpolates both ends rather than snapping to a waypoint', () => {
    /**
     * Snapping would make the trail visibly jump backwards and forwards as the clock crossed a
     * waypoint — it would grow in one-hour steps instead of continuously, and on a plan with few
     * waypoints that reads as the feature being broken.
     */
    const trail = trailPositions(LEG, ms(6) + 1_800_000, ms(8) + 1_800_000);
    expect(trail[0][0]).toBeCloseTo(7.5, 4);
    expect(trail[trail.length - 1][0]).toBeCloseTo(9.5, 4);
  });

  it('drops the part that has fallen out of the window behind', () => {
    // "The last twenty minutes" has to actually forget: on a six-hour plan "all of it" is a solid
    // line that hides the map underneath, which is why the control is a duration.
    const trail = trailPositions(LEG, ms(8), ms(10));
    expect(trail[0][0]).toBeCloseTo(9, 6);
    expect(trail.some(([longitude]) => longitude < 8.9)).toBe(false);
  });

  it('says nothing when the window is entirely before the plan', () => {
    expect(trailPositions(LEG, ms(0), ms(5))).toEqual([]);
  });

  it('says nothing for a plan with a single waypoint', () => {
    // One position is not a track, and a one-vertex polyline draws nothing anyway.
    expect(trailPositions([LEG[0]], ms(0), ms(10))).toEqual([]);
  });

  it('includes a hold, so a parked vehicle keeps its trail rather than losing it', () => {
    const withHold = [
      { longitude: 7, latitude: 46, arrival_time: at(6) },
      { longitude: 8, latitude: 46, arrival_time: at(7), departure_time: at(9) },
      { longitude: 9, latitude: 46, arrival_time: at(10) },
    ];
    const trail = trailPositions(withHold, ms(8), ms(10));
    expect(trail.length).toBeGreaterThanOrEqual(2);
    expect(trail[trail.length - 1][0]).toBeCloseTo(9, 6);
  });

  it('thins a very long plan instead of uploading thousands of vertices every second', () => {
    /**
     * A fifty-lap patrol compiles to thousands of waypoints. Re-uploading that geometry on every
     * rebuild is the one way this feature could make playback worse than it was without it.
     */
    const long = Array.from({ length: 5000 }, (_, i) => ({
      longitude: 7 + i * 0.001,
      latitude: 46,
      arrival_time: new Date(ms(6) + i * 1000).toISOString(),
    }));
    const trail = trailPositions(long, ms(0), ms(10));

    expect(trail.length).toBeLessThanOrEqual(401);
    // The last vertex is the one joined to the mover. Thinning it away makes the trail appear to
    // lag behind the thing it belongs to.
    expect(trail[trail.length - 1][0]).toBeCloseTo(7 + 4999 * 0.001, 6);
  });
});
