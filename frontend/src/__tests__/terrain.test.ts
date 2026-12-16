import { describe, expect, it } from 'vitest';
import * as Cesium from 'cesium';
import { TerrainAnalysis, type HeightSampler } from '@/cesium/TerrainAnalysis';

/**
 * Synthetic terrain, so the visibility maths can be checked against a surface whose answers are
 * known in advance. No terrain server, no network, and the expected result is arithmetic rather
 * than "whatever the tiles happen to say".
 */
const ORIGIN = { longitude: 8.0, latitude: 47.0 };

/** Metres between a point and the origin, near enough at these distances. */
function metresFromOrigin(p: { longitude: number; latitude: number }) {
  return new Cesium.EllipsoidGeodesic(
    Cesium.Cartographic.fromDegrees(ORIGIN.longitude, ORIGIN.latitude),
    Cesium.Cartographic.fromDegrees(p.longitude, p.latitude),
  ).surfaceDistance;
}

/** Flat ground everywhere. */
const flat: HeightSampler = async points => points.map(() => 0);

/** A 300 m ridge forming a wall 5 km east of the origin. */
const ridgeToTheEast: HeightSampler = async points => points.map(p => {
  const eastMetres = new Cesium.EllipsoidGeodesic(
    Cesium.Cartographic.fromDegrees(ORIGIN.longitude, p.latitude),
    Cesium.Cartographic.fromDegrees(p.longitude, p.latitude),
  ).surfaceDistance * (p.longitude >= ORIGIN.longitude ? 1 : -1);
  // Triangular ridge centred at +5 km, 1 km wide, 300 m tall.
  const distanceFromCrest = Math.abs(eastMetres - 5000);
  return distanceFromCrest < 500 ? 300 * (1 - distanceFromCrest / 500) : 0;
});

/** A cone peaking at the origin. */
const coneAtOrigin: HeightSampler = async points => points.map(p => {
  const d = metresFromOrigin(p);
  return Math.max(0, 500 * (1 - d / 10_000));
});

const analysis = (sampler: HeightSampler) =>
  new TerrainAnalysis({ terrainProvider: {} } as unknown as Cesium.Viewer, sampler);

describe('line of sight', () => {
  it('is clear across flat ground', async () => {
    const result = await analysis(flat).lineOfSight(ORIGIN, { longitude: 8.05, latitude: 47.0 });
    expect(result.visible).toBe(true);
    expect(result.obstruction).toBeNull();
  });

  it('is blocked by a ridge between observer and target', async () => {
    // Target sits 10 km east; the 300 m ridge is at 5 km.
    const result = await analysis(ridgeToTheEast)
      .lineOfSight(ORIGIN, TerrainAnalysis.offset(ORIGIN, 90, 10_000));

    expect(result.visible).toBe(false);
    expect(result.obstruction).not.toBeNull();
    // The block should be reported at the ridge, not at some arbitrary point.
    // The view is first interrupted where the ground rises through the sight line, which is the
    // toe of the ridge rather than its crest.
    expect(result.obstruction!.distance).toBeGreaterThan(4_000);
    expect(result.obstruction!.distance).toBeLessThan(6_000);
    expect(result.obstruction!.height).toBeGreaterThan(0);
  });

  it('reports how much height the observer needs to clear the ridge', async () => {
    const result = await analysis(ridgeToTheEast)
      .lineOfSight(ORIGIN, TerrainAnalysis.offset(ORIGIN, 90, 10_000));
    expect(result.clearanceDeficit).toBeGreaterThan(50);

    // Lifting the observer above the deficit must open the view.
    const raised = await analysis(ridgeToTheEast).lineOfSight(
      ORIGIN, TerrainAnalysis.offset(ORIGIN, 90, 10_000),
      result.clearanceDeficit * 2 + 50, 2,
    );
    expect(raised.visible).toBe(true);
  });

  it('accounts for the curve of the Earth over long distances', async () => {
    // 40 km of dead-flat ground: the target is below the horizon from eye height.
    const target = TerrainAnalysis.offset(ORIGIN, 90, 40_000);
    const result = await analysis(flat).lineOfSight(ORIGIN, target, 2, 2);
    expect(result.visible).toBe(false);

    // The same shot from a 200 m mast clears it.
    const fromMast = await analysis(flat).lineOfSight(ORIGIN, target, 200, 2);
    expect(fromMast.visible).toBe(true);
  });

  it('drops the horizon by roughly the textbook amount', () => {
    // With 4/3-Earth refraction, 30 km gives a little over 50 m of drop.
    const drop = TerrainAnalysis.curvatureDrop(30_000);
    expect(drop).toBeGreaterThan(45);
    expect(drop).toBeLessThan(60);
  });

  it('applies the Earth bulge as zero at both ends and greatest in the middle', () => {
    const span = 40_000;
    expect(TerrainAnalysis.earthBulge(0, span)).toBe(0);
    expect(TerrainAnalysis.earthBulge(span, span)).toBe(0);
    // The mid-span sagitta for 40 km is about 23 m.
    const middle = TerrainAnalysis.earthBulge(span / 2, span);
    expect(middle).toBeGreaterThan(20);
    expect(middle).toBeLessThan(27);
    // Near the far end it must be small, not large — the bug this replaced reported ~90 m here.
    expect(TerrainAnalysis.earthBulge(39_000, span)).toBeLessThan(5);
  });
});

describe('viewshed', () => {
  it('sees a long way from the top of a steep hill', async () => {
    // A steep cone falls away faster than the horizon drops, so nothing shadows anything.
    const steepCone: HeightSampler = async points => points.map(p =>
      Math.max(0, 800 * (1 - metresFromOrigin(p) / 4_000)));
    const result = await analysis(steepCone).viewshed(ORIGIN, 3_500, { rays: 24, steps: 20 });
    expect(result.visibleFraction).toBeGreaterThan(0.95);
    expect(result.observer.groundHeight).toBeCloseTo(800, 0);
  });

  it('stops at the true horizon on flat ground', async () => {
    // From 2 m of eye height the horizon is about 5.8 km; the sweep must not claim more.
    const result = await analysis(flat).viewshed(ORIGIN, 20_000, { rays: 8, steps: 40 });
    const reach = Math.max(...result.rays.map(r => r.visibleDistance));
    expect(reach).toBeGreaterThan(4_000);
    expect(reach).toBeLessThan(8_000);

    // Raising the observer pushes the horizon out, as it must.
    const raised = await analysis(flat).viewshed(ORIGIN, 60_000, { rays: 8, steps: 40, observerHeight: 300 });
    expect(Math.max(...raised.rays.map(r => r.visibleDistance))).toBeGreaterThan(40_000);
  });

  it('is shadowed behind a ridge', async () => {
    const result = await analysis(ridgeToTheEast).viewshed(ORIGIN, 10_000, { rays: 36, steps: 40 });

    const eastward = result.rays.filter(r => r.bearing > 60 && r.bearing < 120);
    const westward = result.rays.filter(r => r.bearing > 240 && r.bearing < 300);

    // Looking east the view stops at the ridge; looking west it runs to the full radius.
    // Eastward the ridge cuts the view short. Westward it runs to the open horizon, which from
    // 2 m of eye height is about 5.8 km — the ridge is the constraint, not the radius.
    const eastReach = Math.max(...eastward.map(r => r.visibleDistance));
    const westReach = Math.min(...westward.map(r => r.visibleDistance));
    expect(eastReach).toBeLessThan(5_500);
    expect(westReach).toBeGreaterThan(eastReach);
  });

  it('produces one ray per requested bearing, covering the full circle', async () => {
    const result = await analysis(flat).viewshed(ORIGIN, 5_000, { rays: 36, steps: 10 });
    expect(result.rays).toHaveLength(36);
    expect(result.rays[0].bearing).toBe(0);
    expect(result.rays.at(-1)!.bearing).toBe(350);
  });
});

describe('bearing offset', () => {
  it('moves the requested distance in the requested direction', () => {
    const north = TerrainAnalysis.offset(ORIGIN, 0, 10_000);
    expect(north.latitude).toBeGreaterThan(ORIGIN.latitude);
    expect(metresFromOrigin(north)).toBeGreaterThan(9_900);
    expect(metresFromOrigin(north)).toBeLessThan(10_100);

    const east = TerrainAnalysis.offset(ORIGIN, 90, 10_000);
    expect(east.longitude).toBeGreaterThan(ORIGIN.longitude);
    expect(east.latitude).toBeCloseTo(ORIGIN.latitude, 2);
  });
});

describe('elevation profile', () => {
  it('measures climb, descent and steepest grade across a ridge', async () => {
    const profile = await analysis(ridgeToTheEast).profile(
      [ORIGIN, TerrainAnalysis.offset(ORIGIN, 90, 10_000)], 100,
    );
    expect(profile.maxHeight).toBeGreaterThan(250);
    expect(profile.minHeight).toBeCloseTo(0, 0);
    // Up one side and down the other.
    expect(profile.ascent).toBeGreaterThan(250);
    expect(profile.descent).toBeGreaterThan(250);
    // 300 m over 500 m of ground is a 60% grade.
    expect(profile.maxGrade).toBeGreaterThan(30);
  });

  it('reports zero relief on flat ground', async () => {
    const profile = await analysis(flat).profile(
      [ORIGIN, TerrainAnalysis.offset(ORIGIN, 45, 5_000)], 100,
    );
    expect(profile.ascent).toBe(0);
    expect(profile.descent).toBe(0);
    expect(profile.maxGrade).toBe(0);
  });
});
