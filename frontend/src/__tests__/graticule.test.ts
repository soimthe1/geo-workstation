import { describe, expect, it } from 'vitest';
import {
  chooseStep, chooseStepMetres, digitsOf, formatGraticuleLabel, squareLetters,
} from '@/cesium/GraticuleManager';

/**
 * The parts of the grid that are arithmetic rather than rendering.
 *
 * Drawing needs a viewer and a canvas; choosing what to draw does not. Everything that decides
 * *which* lines appear and what they are labelled is pulled out here so it can be checked without
 * WebGL — and because these are the parts that produce a grid which looks plausible and is wrong,
 * rather than one that visibly fails.
 */

describe('choosing a spacing', () => {
  it('coarsens as the view widens', () => {
    const wide = chooseStep(40);
    const close = chooseStep(0.2);
    expect(wide).toBeGreaterThan(close);
  });

  it('keeps roughly the intended number of lines across the view', () => {
    for (const span of [40, 12, 3, 0.8, 0.2, 0.03, 0.005]) {
      const lines = span / chooseStep(span);
      // Fewer than about eight is not a grid; far more is a block of colour over the map.
      // Never fewer than about three, never more than about twenty-five: outside that it has
      // stopped being a grid and become either a pair of crosshairs or a wash of colour.
      expect(lines).toBeGreaterThanOrEqual(2.5);
      expect(lines).toBeLessThanOrEqual(25);
    }
  });

  it('never returns zero, which would make the drawing loop run forever', () => {
    expect(chooseStep(0)).toBeGreaterThan(0);
    expect(chooseStepMetres(0)).toBeGreaterThan(0);
  });

  it('picks 100 km squares at operational scale and finer as you close in', () => {
    expect(chooseStepMetres(800_000)).toBe(100_000);
    expect(chooseStepMetres(60_000)).toBe(10_000);
    expect(chooseStepMetres(6_000)).toBe(1_000);
  });

  it('prefers six lines over sixty when the candidates jump by a factor of ten', () => {
    // Across 60 km, 10 km draws six lines and 1 km draws sixty. Taking the first spacing that
    // *reaches* eight lines picks the 1 km grid, which covers the map. Six is the right answer.
    expect(chooseStepMetres(60_000)).toBe(10_000);
    expect(chooseStep(3)).toBeGreaterThanOrEqual(0.5);
  });
});

describe('edge labels', () => {
  it('drops the parts that are zero, so a whole degree reads as one', () => {
    expect(formatGraticuleLabel(46, 'lat', 1)).toBe('46°N');
    expect(formatGraticuleLabel(7, 'lon', 5)).toBe('7°E');
  });

  it('adds minutes when the spacing is finer than a degree', () => {
    expect(formatGraticuleLabel(46.5, 'lat', 1 / 6)).toBe('46°30\'N');
  });

  it('adds seconds only when the spacing needs them', () => {
    expect(formatGraticuleLabel(46.50417, 'lat', 1 / 360)).toBe('46°30\'15"N');
  });

  it('names the hemisphere rather than printing a minus sign', () => {
    // A negative sign in front of a sexagesimal value is ambiguous about what it applies to.
    expect(formatGraticuleLabel(-33.8688, 'lat', 1)).toBe('34°S');
    expect(formatGraticuleLabel(-77.0353, 'lon', 1)).toBe('77°W');
  });
});

describe('MGRS square labels', () => {
  it('matches what the coordinate formatter would produce for the same ground', () => {
    /**
     * The grid on screen and the reference in the status strip have to name the same square, or
     * an operator reading a position off the map gets a different answer from one hovering over
     * it — and there is nothing on screen to say which is right.
     *
     * Bern is 32T LT 81849 00555. The L means the third 100 km column of zone 32's set, so the
     * easting is 381 849 rather than 81 849 — reading the digits off the reference without adding
     * the column's own 300 km is a mistake that lands a position exactly three squares too far west.
     */
    expect(squareLetters(32, 381_849, 5_200_555)).toBe('LT');
  });

  it('offsets the row letters on even zones', () => {
    // Without the five-letter offset, adjacent zones share 100 km square names and a reference
    // becomes ambiguous the moment it crosses one.
    expect(squareLetters(32, 381_000, 5_200_000))
      .not.toBe(squareLetters(31, 381_000, 5_200_000));
  });

  it('rotates the column letters every three zones', () => {
    const sets = [32, 33, 34, 35].map(zone => squareLetters(zone, 381_000, 5_200_000)[0]);
    expect(new Set(sets.slice(0, 3)).size).toBe(3);
    // Zone 35 is back to zone 32's set.
    expect(sets[3]).toBe(sets[0]);
  });
});

describe('reference digits', () => {
  it('takes the digits a reference carries at that spacing', () => {
    expect(digitsOf(381_849, 2)).toBe('81');
    expect(digitsOf(381_849, 3)).toBe('818');
    expect(digitsOf(381_849, 5)).toBe('81849');
  });

  it('pads, so a low value is not silently shortened', () => {
    // 5 200 555 in a 100 km square is 00555, and "555" would be read as a different square.
    expect(digitsOf(5_200_555, 5)).toBe('00555');
    expect(digitsOf(5_200_555, 2)).toBe('00');
  });

  it('is unaffected by which 100 km square the value falls in', () => {
    expect(digitsOf(381_849, 3)).toBe(digitsOf(981_849, 3));
  });
});
