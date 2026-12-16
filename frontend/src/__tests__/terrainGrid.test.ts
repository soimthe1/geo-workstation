import { describe, expect, it } from 'vitest';
import { SLOPE_CLASSES, TerrainGrid, slopeClassIndex, type Observer } from '@/cesium/TerrainGrid';

/**
 * Grids built from known surfaces, so slope, visibility and routing can be checked against
 * answers worked out by hand rather than against whatever a terrain server happens to return.
 */
const SIZE = 61;
const CELL = 100; // metres

function gridFrom(height: (col: number, row: number) => number) {
  const heights = new Float32Array(SIZE * SIZE);
  for (let row = 0; row < SIZE; row++) {
    for (let col = 0; col < SIZE; col++) heights[row * SIZE + col] = height(col, row);
  }
  return new TerrainGrid(
    { west: 8.0, south: 47.0, east: 8.06, north: 47.06 },
    SIZE, SIZE, heights, CELL, CELL,
  );
}

const observerAt = (col: number, row: number, height = 2): Observer => {
  const grid = gridFrom(() => 0);
  return {
    id: `o${col}-${row}`, label: 'Observer', height,
    longitude: grid.longitudeAt(col), latitude: grid.latitudeAt(row),
  };
};

describe('slope', () => {
  it('reads zero on flat ground', () => {
    const grid = gridFrom(() => 0);
    expect(grid.slopeDegrees(30, 30)).toBeCloseTo(0, 5);
  });

  it('matches the arithmetic on a constant incline', () => {
    // 10 m rise per 100 m cell is a 45-degree slope... at 1:1. Use 1 m per 100 m for ~0.57 deg.
    const gentle = gridFrom(col => col * 1);
    expect(gentle.slopeDegrees(30, 30)).toBeCloseTo(Math.atan(1 / CELL) * 180 / Math.PI, 2);

    const steep = gridFrom(col => col * 100);
    expect(steep.slopeDegrees(30, 30)).toBeCloseTo(45, 1);
  });

  it('classifies steepness into trafficability bands', () => {
    expect(SLOPE_CLASSES[slopeClassIndex(2)].label).toBe('Easy going');
    expect(SLOPE_CLASSES[slopeClassIndex(12)].label).toBe('Passable');
    expect(SLOPE_CLASSES[slopeClassIndex(20)].label).toBe('Difficult');
    expect(SLOPE_CLASSES[slopeClassIndex(30)].label).toBe('Severe');
    expect(SLOPE_CLASSES[slopeClassIndex(60)].label).toBe('Impassable');
  });

  it('produces one slope value per cell', () => {
    const grid = gridFrom(col => col * 2);
    expect(grid.slopeField()).toHaveLength(SIZE * SIZE);
  });
});

describe('visibility and dead ground', () => {
  /** A north-south wall 200 m tall, three cells wide, through the middle of the grid. */
  const wall = gridFrom(col => (Math.abs(col - 30) <= 1 ? 200 : 0));

  it('sees everything on flat ground within range', () => {
    const flat = gridFrom(() => 0);
    const visible = flat.visibilityFrom(observerAt(30, 30, 50), 0, 1500);
    // Well inside the horizon for a 50 m observer, so nothing should be hidden.
    const withinRange = [...visible].filter((_, i) => {
      const col = i % SIZE, row = Math.floor(i / SIZE);
      return flat.distanceBetween({ col, row }, { col: 30, row: 30 }) <= 1500;
    });
    expect(withinRange.every(v => v === 1)).toBe(true);
  });

  it('is blocked behind a wall', () => {
    const visible = wall.visibilityFrom(observerAt(10, 30, 2));
    // A cell just the far side of the wall must be hidden...
    expect(visible[30 * SIZE + 40]).toBe(0);
    // ...while a cell on the near side is not.
    expect(visible[30 * SIZE + 20]).toBe(1);
  });

  it('opens up when the observer is raised above the wall', () => {
    // The observer stands 2 km short of a 200 m wall; the target lies 1 km beyond it. Sighting
    // over the crest, the line falls (h - 200) / 2000 per metre, so it only reaches the ground at
    // 3 km once h >= 600. Anything less still passes overhead and leaves the target hidden.
    const behindWall = 30 * SIZE + 40;
    expect(wall.visibilityFrom(observerAt(10, 30, 2))[behindWall]).toBe(0);
    expect(wall.visibilityFrom(observerAt(10, 30, 400))[behindWall]).toBe(0);
    expect(wall.visibilityFrom(observerAt(10, 30, 800))[behindWall]).toBe(1);
  });

  it('counts how many observers see each cell', () => {
    const flat = gridFrom(() => 0);
    const counts = flat.coverage([observerAt(20, 30, 30), observerAt(40, 30, 30)], 0, 1200);
    // The midpoint sits within range of both.
    expect(counts[30 * SIZE + 30]).toBe(2);
    // A far corner is beyond both.
    expect(counts[0]).toBe(0);
  });

  it('reports dead ground as cells no observer can see', () => {
    const counts = wall.coverage([observerAt(10, 30, 2)]);
    const hidden = [...counts].filter(c => c === 0).length;
    // The wall shadows a substantial part of the grid.
    expect(hidden).toBeGreaterThan(SIZE * SIZE * 0.2);
    expect(hidden).toBeLessThan(SIZE * SIZE * 0.9);
  });
});

describe('routing', () => {
  const flat = gridFrom(() => 0);
  const from = { longitude: flat.longitudeAt(5), latitude: flat.latitudeAt(30) };
  const to = { longitude: flat.longitudeAt(55), latitude: flat.latitudeAt(30) };

  it('takes the direct line across flat ground', () => {
    const route = flat.findRoute(from, to);
    expect(route).not.toBeNull();
    // 50 cells at 100 m is 5 km; allow a little for diagonal stepping.
    expect(route!.length).toBeGreaterThan(4_800);
    expect(route!.length).toBeLessThan(5_600);
    expect(route!.maxSlope).toBeCloseTo(0, 3);
  });

  it('refuses to climb ground steeper than the limit', () => {
    // A cliff across the middle, with a gap in the north the route can use.
    const cliff = gridFrom((col, row) =>
      Math.abs(col - 30) <= 1 && row < 50 ? 1000 : 0);
    const route = cliff.findRoute(from, to, { maxSlope: 30 });
    expect(route).not.toBeNull();
    expect(route!.maxSlope).toBeLessThanOrEqual(30);
    // Going around costs more than the direct 5 km.
    expect(route!.length).toBeGreaterThan(5_600);
  });

  it('returns null when there is no passable way through', () => {
    const sealed = gridFrom(col => (Math.abs(col - 30) <= 1 ? 1000 : 0));
    expect(sealed.findRoute(from, to, { maxSlope: 30 })).toBeNull();
  });

  it('detours around observed ground when exposure is weighted', () => {
    // Everything in the middle band is watched.
    const exposure = new Uint8Array(SIZE * SIZE);
    for (let row = 25; row <= 35; row++) {
      for (let col = 0; col < SIZE; col++) exposure[row * SIZE + col] = 1;
    }

    const direct = flat.findRoute(from, to, { exposure, exposureWeight: 0 })!;
    const covered = flat.findRoute(from, to, { exposure, exposureWeight: 8 })!;

    // Ignoring exposure, the straight line stays inside the watched band.
    expect(direct.exposedFraction).toBeGreaterThan(0.9);
    // Weighting it, the route should leave the band for most of its length.
    expect(covered.exposedFraction).toBeLessThan(direct.exposedFraction);
    expect(covered.length).toBeGreaterThan(direct.length);
  });

  it('reports the slope and observation status of every step', () => {
    const route = flat.findRoute(from, to)!;
    expect(route.path.length).toBeGreaterThan(10);
    expect(route.path[0]).toHaveProperty('longitude');
    expect(route.path[0]).toHaveProperty('slope');
    expect(route.path[0]).toHaveProperty('seenBy');
  });
});

describe('grid geometry', () => {
  it('maps positions to cells and back', () => {
    const grid = gridFrom(() => 0);
    const cell = grid.cellAt(grid.longitudeAt(17), grid.latitudeAt(42));
    expect(cell.col).toBe(17);
    expect(cell.row).toBe(42);
  });

  it('clamps positions outside the patch to the edge', () => {
    const grid = gridFrom(() => 0);
    const cell = grid.cellAt(0, 0);
    expect(cell.col).toBeGreaterThanOrEqual(0);
    expect(cell.row).toBeGreaterThanOrEqual(0);
  });

  it('measures ground distance between cells', () => {
    const grid = gridFrom(() => 0);
    expect(grid.distanceBetween({ col: 0, row: 0 }, { col: 10, row: 0 })).toBeCloseTo(1000, 3);
  });
});
