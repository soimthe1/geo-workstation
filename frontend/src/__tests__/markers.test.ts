import { describe, expect, it } from 'vitest';
import * as Cesium from 'cesium';
import { ABOVE_GROUND, ON_GROUND, circlePositions, geographicCentroid, groundPosition } from '@/cesium/markers';

const carto = (p: Cesium.Cartesian3) => {
  const c = Cesium.Cartographic.fromCartesian(p);
  return {
    longitude: Cesium.Math.toDegrees(c.longitude),
    latitude: Cesium.Math.toDegrees(c.latitude),
    height: c.height,
  };
};

const CENTRE = { longitude: 8.0, latitude: 47.0 };

const metresBetween = (a: { longitude: number; latitude: number }, b: { longitude: number; latitude: number }) =>
  new Cesium.EllipsoidGeodesic(
    Cesium.Cartographic.fromDegrees(a.longitude, a.latitude),
    Cesium.Cartographic.fromDegrees(b.longitude, b.latitude),
  ).surfaceDistance;

describe('ground anchoring', () => {
  it('asks Cesium to clamp markers to the terrain', () => {
    // This is the whole fix: without a height reference a marker sits at ellipsoid height and
    // slides across the ground as the camera tilts.
    expect(ON_GROUND.heightReference).toBe(Cesium.HeightReference.CLAMP_TO_GROUND);
    expect(ABOVE_GROUND.heightReference).toBe(Cesium.HeightReference.RELATIVE_TO_GROUND);
    expect(ON_GROUND.disableDepthTestDistance).toBe(Number.POSITIVE_INFINITY);
  });

  it('places a marker position at zero height, leaving the clamp to do the rest', () => {
    const position = carto(groundPosition(CENTRE.longitude, CENTRE.latitude));
    expect(position.longitude).toBeCloseTo(CENTRE.longitude, 9);
    expect(position.latitude).toBeCloseTo(CENTRE.latitude, 9);
    expect(position.height).toBeCloseTo(0, 6);
  });
});

describe('range ring geometry', () => {
  it('puts every point at the requested distance from the centre', () => {
    const radius = 5_000;
    const distances = circlePositions(CENTRE, radius, 72).map(p => metresBetween(CENTRE, carto(p)));
    for (const distance of distances) {
      // A spherical-Earth ring on an ellipsoid is within a few metres over 5 km.
      expect(Math.abs(distance - radius)).toBeLessThan(30);
    }
  });

  it('closes the ring', () => {
    const positions = circlePositions(CENTRE, 2_000, 60);
    expect(positions).toHaveLength(61);
    const first = carto(positions[0]);
    const last = carto(positions.at(-1)!);
    expect(metresBetween(first, last)).toBeLessThan(1);
  });

  it('stays a true circle at high latitude, where degrees of longitude are short', () => {
    const arctic = { longitude: 20, latitude: 78 };
    const distances = circlePositions(arctic, 10_000, 48).map(p => metresBetween(arctic, carto(p)));
    expect(Math.max(...distances) - Math.min(...distances)).toBeLessThan(100);
  });
});

describe('centroid', () => {
  it('sits on the surface, not inside the Earth', () => {
    const square = [
      [7.9, 46.9], [8.1, 46.9], [8.1, 47.1], [7.9, 47.1],
    ].map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat));

    const centre = carto(geographicCentroid(square));
    expect(centre.longitude).toBeCloseTo(8.0, 6);
    expect(centre.latitude).toBeCloseTo(47.0, 6);
    expect(centre.height).toBeCloseTo(0, 3);
  });

  it('is far better than a bounding-sphere centre for a large shape', () => {
    // Roughly 300 by 450 km here. The sagitta over a 225 km half-chord is about 4.0 km, and the
    // corners push it further, so the bounding-sphere centre lands a few kilometres underground —
    // which is what put area measurement labels below the surface and made them drift.
    const wide = [
      [6, 45], [10, 45], [10, 49], [6, 49],
    ].map(([lon, lat]) => Cesium.Cartesian3.fromDegrees(lon, lat));

    expect(carto(geographicCentroid(wide)).height).toBeCloseTo(0, 3);
    expect(carto(Cesium.BoundingSphere.fromPoints(wide).center).height).toBeLessThan(-4_000);
  });
});
