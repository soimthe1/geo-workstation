import * as Cesium from 'cesium';
import { describe, expect, it } from 'vitest';
import { RangeBearingManager } from '@/cesium/RangeBearingManager';
import { MeasurementManager } from '@/cesium/MeasurementManager';

/**
 * What a range-and-bearing line reports.
 *
 * The readout is static and takes two world positions, so it is testable without a viewer, a
 * canvas or WebGL — which is the reason it was written that way. Everything below is about the
 * numbers agreeing with the rest of the application rather than about how the line is drawn.
 */

const at = (longitude: number, latitude: number, height = 0) =>
  Cesium.Cartesian3.fromDegrees(longitude, latitude, height);

describe('range and bearing readout', () => {
  it('agrees with the measurement tool about distance', () => {
    /**
     * The two tools are visible on one screen at the same time. If they used different distance
     * models — a straight chord through the Earth against a surface geodesic — a line and a
     * measurement drawn between the same two points would print different numbers, and there
     * would be no way to explain which one was right.
     */
    const from = at(7.4474, 46.948);
    const to = at(7.6586, 45.9763);

    const line = RangeBearingManager.readoutFor(from, to);
    const measured = MeasurementManager.geodesicDistance([from, to]);

    expect(line.metres).toBeCloseTo(measured, 3);
  });

  it('agrees with the measurement tool about bearing', () => {
    const from = at(7.4474, 46.948);
    const to = at(7.6586, 45.9763);

    expect(RangeBearingManager.readoutFor(from, to).bearing)
      .toBeCloseTo(MeasurementManager.bearing(from, to), 6);
  });

  it('reports due north as zero rather than 359.999', () => {
    // A hair under 2π renders as "360.0°", which reads as an error. The measurement tool carries
    // the same guard, and a line drawn straight up a map should not disagree with it.
    const readout = RangeBearingManager.readoutFor(at(7, 46), at(7, 47));
    expect(readout.bearing).toBe(0);
    expect(readout.text).toContain('0.0°T');
  });

  it('reports the reciprocal, which is half of what the tool is used for', () => {
    const east = RangeBearingManager.readoutFor(at(7, 46), at(8, 46));
    expect(east.bearing).toBeGreaterThan(80);
    expect(east.bearing).toBeLessThan(100);
    expect(east.backBearing).toBeCloseTo((east.bearing + 180) % 360, 6);
  });

  it('wraps the reciprocal rather than running past 360', () => {
    const west = RangeBearingManager.readoutFor(at(8, 46), at(7, 46));
    expect(west.bearing).toBeGreaterThan(260);
    expect(west.backBearing).toBeLessThan(180);
  });

  describe('height difference', () => {
    it('is reported when either end has a height', () => {
      const readout = RangeBearingManager.readoutFor(at(7, 46, 0), at(7.1, 46, 1500));
      expect(readout.climb).toBeCloseTo(1500, 0);
      expect(readout.text).toContain('+1500 m');
    });

    it('signs a descent', () => {
      const readout = RangeBearingManager.readoutFor(at(7, 46, 1500), at(7.1, 46, 0));
      expect(readout.climb).toBeCloseTo(-1500, 0);
      expect(readout.text).toContain('-1500 m');
    });

    it('is omitted entirely when both ends sit on the ellipsoid', () => {
      /**
       * Two ground-clamped ends both read height 0, and "+0 m" is not information — it is a
       * number that looks like a measurement of terrain and is actually a measurement of nothing.
       * The line is better off saying only what it knows.
       */
      const readout = RangeBearingManager.readoutFor(at(7, 46), at(8, 47));
      expect(readout.climb).toBeNull();
      expect(readout.text).not.toContain('m ');
      expect(readout.text.split('·')).toHaveLength(2);
    });
  });

  it('formats as distance, bearing and climb in that order', () => {
    const readout = RangeBearingManager.readoutFor(at(7, 46, 0), at(7.5, 46.5, 200));
    const parts = readout.text.split('·').map(part => part.trim());
    expect(parts).toHaveLength(3);
    expect(parts[0]).toMatch(/km$/);
    expect(parts[1]).toMatch(/°T$/);
    expect(parts[2]).toMatch(/^\+\d+ m$/);
  });
});
