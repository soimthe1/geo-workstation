import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SPEED, SPEED_OPTIONS, nearestSpeed, speedForDuration, speedLabel,
} from '@/cesium/playbackSpeed';

/**
 * These exist because the speed selector and the clock disagreed in shipped code.
 *
 * The generator suggests a multiplier in the CZML document packet and Cesium copies it into the
 * viewer's clock; the selector only ever offered values up to 10x, so there was no honest reading
 * it could show for a scenario running at 60x. Every rule below is about the selector being able
 * to tell the truth.
 */
describe('the offered speeds', () => {
  it('are strictly increasing, so the list reads as a scale', () => {
    for (let i = 1; i < SPEED_OPTIONS.length; i++) {
      expect(SPEED_OPTIONS[i]).toBeGreaterThan(SPEED_OPTIONS[i - 1]);
    }
  });

  it('include real time and slower, for watching a single manoeuvre closely', () => {
    expect(SPEED_OPTIONS).toContain(1);
    expect(SPEED_OPTIONS.some(value => value < 1)).toBe(true);
  });

  it('reach far enough to watch a multi-hour plan in a sitting', () => {
    // Eight hours at the fastest offered speed must be under a couple of minutes, or a planner
    // watching a full day of movement is simply staring at a frozen map.
    expect((8 * 3600) / Math.max(...SPEED_OPTIONS)).toBeLessThan(120);
  });

  it('are all representable, so nothing the app adopts is unshowable', () => {
    for (const value of SPEED_OPTIONS) expect(nearestSpeed(value)).toBe(value);
  });
});

describe('choosing the nearest offered speed', () => {
  it('picks the neighbour a viewer would call closer, not the one arithmetic prefers', () => {
    // 45 is 15 from 60 and 15 from 30 by subtraction, but these values are logarithmic: dropping
    // to 30 halves the speed while going to 60 adds a third.
    expect(nearestSpeed(45)).toBe(60);
    expect(nearestSpeed(58)).toBe(60);
    expect(nearestSpeed(3)).toBe(2);
  });

  it('clamps beyond the ends of the list rather than inventing a value', () => {
    expect(nearestSpeed(100000)).toBe(Math.max(...SPEED_OPTIONS));
    expect(nearestSpeed(0.001)).toBe(Math.min(...SPEED_OPTIONS));
  });

  it('refuses nonsense instead of freezing or reversing the clock', () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(nearestSpeed(bad)).toBe(DEFAULT_SPEED);
    }
  });
});

describe('deriving a speed from the length of a scenario', () => {
  it('makes an hour and eight hours both watchable', () => {
    expect(3600 / speedForDuration(3600)).toBeLessThan(120);
    expect((8 * 3600) / speedForDuration(8 * 3600)).toBeLessThan(180);
  });

  it('does not race through something short', () => {
    expect(speedForDuration(120)).toBeLessThanOrEqual(2);
  });

  it('falls back to real time for a scenario with no duration', () => {
    expect(speedForDuration(0)).toBe(DEFAULT_SPEED);
    expect(speedForDuration(Number.NaN)).toBe(DEFAULT_SPEED);
  });
});

describe('the label', () => {
  it('says what a second of watching buys, not just a bare number', () => {
    expect(speedLabel(1)).toContain('real time');
    expect(speedLabel(60)).toContain('1 min/s');
    expect(speedLabel(600)).toContain('10 min/s');
    expect(speedLabel(0.5)).toContain('slow');
  });

  it('always leads with the multiplier itself', () => {
    for (const value of SPEED_OPTIONS) expect(speedLabel(value).startsWith(`${value}x`)).toBe(true);
  });
});
