import * as Cesium from 'cesium';
import { ON_GROUND, geographicCentroid } from '@/cesium/markers';
import { newId } from '@/utils/ids';
import type { DrawingManager, DrawResult } from './DrawingManager';

export type MeasureKind = 'distance' | 'area' | 'bearing';

export interface MeasurementResult {
  id: string;
  kind: MeasureKind;
  /** Formatted for display, e.g. "12.480 km". */
  text: string;
  /** Raw value in metres, square metres or degrees. */
  value: number;
  detail: string;
}

/** Metres formatted as metres or kilometres, whichever reads better. */
export function formatDistance(metres: number): string {
  return metres < 1000 ? `${metres.toFixed(1)} m` : `${(metres / 1000).toFixed(3)} km`;
}

/**
 * Bearing formatted for display.
 *
 * A due-north bearing computes to a hair under 360 degrees, which renders as "360.0°". Rounding
 * before taking the modulus turns that back into "0.0°".
 */
export function formatBearing(degrees: number): string {
  return `${(Number(degrees.toFixed(1)) % 360).toFixed(1)}°`;
}

/** Square metres formatted as m², hectares or km². */
export function formatArea(squareMetres: number): string {
  if (squareMetres < 10_000) return `${squareMetres.toFixed(0)} m²`;
  if (squareMetres < 1_000_000) return `${(squareMetres / 10_000).toFixed(2)} ha`;
  return `${(squareMetres / 1_000_000).toFixed(3)} km²`;
}

/**
 * Distance, area and bearing measurement, with the answer drawn on the map.
 *
 * The previous implementation computed a value into React state belonging to a dialog that had
 * already been closed — and therefore unmounted — so the result was discarded before it could be
 * shown. Nothing ever appeared, which made the tool look like a plain drawing tool.
 *
 * Measurements now render as a label on the geometry itself, update live while drawing, and are
 * also returned to the caller so a panel can list them.
 */
export class MeasurementManager {
  private labels = new Map<string, Cesium.Entity>();
  private liveLabel: Cesium.Entity | null = null;

  constructor(private viewer: Cesium.Viewer, private drawings: DrawingManager) {}

  // ---------------------------------------------------------------- pure maths

  static straightDistance(positions: Cesium.Cartesian3[]) {
    let total = 0;
    for (let i = 1; i < positions.length; i++) total += Cesium.Cartesian3.distance(positions[i - 1], positions[i]);
    return total;
  }

  /** Distance across the ellipsoid surface, which is what a map measurement means. */
  static geodesicDistance(positions: Cesium.Cartesian3[]) {
    let total = 0;
    for (let i = 1; i < positions.length; i++) {
      const a = Cesium.Cartographic.fromCartesian(positions[i - 1]);
      const b = Cesium.Cartographic.fromCartesian(positions[i]);
      if (!a || !b) continue;
      total += new Cesium.EllipsoidGeodesic(a, b).surfaceDistance;
    }
    return total;
  }

  static bearing(a: Cesium.Cartesian3, b: Cesium.Cartesian3) {
    const ca = Cesium.Cartographic.fromCartesian(a);
    const cb = Cesium.Cartographic.fromCartesian(b);
    const y = Math.sin(cb.longitude - ca.longitude) * Math.cos(cb.latitude);
    const x = Math.cos(ca.latitude) * Math.sin(cb.latitude)
      - Math.sin(ca.latitude) * Math.cos(cb.latitude) * Math.cos(cb.longitude - ca.longitude);

    // Due north lands on a very small negative angle, which `+360 % 360` turns into 359.999…
    // and displays as "360.0°". Collapse that to a true zero first.
    const radians = Math.atan2(y, x);
    const normalized = Math.abs(radians) < 1e-9 ? 0 : radians;
    return (Cesium.Math.toDegrees(normalized) + 360) % 360;
  }

  /** Spherical polygon area, accurate enough at map scale and independent of projection. */
  static polygonArea(positions: Cesium.Cartesian3[]) {
    if (positions.length < 3) return 0;
    const points = positions.map(p => Cesium.Cartographic.fromCartesian(p));
    const radius = 6_371_008.8;
    let total = 0;
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      total += (b.longitude - a.longitude) * (2 + Math.sin(a.latitude) + Math.sin(b.latitude));
    }
    return Math.abs(total * radius * radius / 2);
  }

  // ---------------------------------------------------------------- measuring

  /** Starts a measurement. Resolves with the result, or null if cancelled. */
  measure(kind: MeasureKind): Promise<MeasurementResult | null> {
    return new Promise(resolve => {
      this.showLiveLabel(kind);
      this.drawings.start(
        kind === 'area' ? 'polygon' : 'polyline',
        (result: DrawResult) => {
          this.clearLiveLabel();
          resolve(this.attachResult(kind, result));
        },
        'measure',
      );
      // If the user presses Escape the completion callback never fires, so watch for the tool
      // leaving measure mode and resolve with null rather than leaving the promise pending.
      const check = window.setInterval(() => {
        if (!this.drawings.isDrawing) {
          window.clearInterval(check);
          this.clearLiveLabel();
          resolve(null);
        }
      }, 400);
    });
  }

  /** Live readout that follows the cursor while the shape is being drawn. */
  private showLiveLabel(kind: MeasureKind) {
    this.clearLiveLabel();
    this.liveLabel = this.viewer.entities.add({
      id: '__measure_live__',
      position: new Cesium.CallbackPositionProperty(() => {
        const positions = this.drawings.currentPositions();
        return positions.at(-1);
      }, false),
      label: {
        text: new Cesium.CallbackProperty(() => this.liveText(kind), false),
        font: 'bold 14px sans-serif',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 4,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cesium.Cartesian2(0, -26),
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#0b1118').withAlpha(0.75),
        ...ON_GROUND,
      },
    });
  }

  private liveText(kind: MeasureKind): string {
    const positions = this.drawings.currentPositions();
    if (positions.length < 2) return kind === 'area' ? 'Click to outline an area' : 'Click to add points';
    if (kind === 'area') {
      return positions.length < 3
        ? 'Add another point'
        : `${formatArea(MeasurementManager.polygonArea(positions))}\nperimeter ${formatDistance(MeasurementManager.geodesicDistance([...positions, positions[0]]))}`;
    }
    if (kind === 'bearing') {
      return formatBearing(MeasurementManager.bearing(positions[0], positions.at(-1)!));
    }
    return formatDistance(MeasurementManager.geodesicDistance(positions));
  }

  private clearLiveLabel() {
    if (this.liveLabel) this.viewer.entities.remove(this.liveLabel);
    this.liveLabel = null;
  }

  /** Computes the final value and pins a permanent label to the measured geometry. */
  private attachResult(kind: MeasureKind, result: DrawResult): MeasurementResult {
    const positions = result.positions;
    let text: string;
    let value: number;
    let detail: string;

    if (kind === 'area') {
      value = MeasurementManager.polygonArea(positions);
      text = formatArea(value);
      const perimeter = MeasurementManager.geodesicDistance([...positions, positions[0]]);
      detail = `${positions.length} vertices · perimeter ${formatDistance(perimeter)}`;
    } else if (kind === 'bearing') {
      value = MeasurementManager.bearing(positions[0], positions.at(-1)!);
      text = formatBearing(value);
      detail = `initial bearing, true north · ${formatDistance(MeasurementManager.geodesicDistance(positions))} apart`;
    } else {
      value = MeasurementManager.geodesicDistance(positions);
      text = formatDistance(value);
      const straight = MeasurementManager.straightDistance(positions);
      detail = `${positions.length - 1} segment(s) · straight-line ${formatDistance(straight)}`;
    }

    // Anchor the label at the midpoint of a line, or the centroid of an area. The centroid is
    // taken in geographic space: a bounding-sphere centre is inside the Earth for anything more
    // than a few hundred metres across, which put the label underground and made it slide about
    // as the camera turned.
    const anchor = kind === 'area'
      ? geographicCentroid(positions)
      : positions[Math.floor(positions.length / 2)];

    const id = newId('measurement');
    const label = this.viewer.entities.add({
      id,
      position: anchor,
      label: {
        text,
        font: 'bold 14px sans-serif',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 4,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#146da3').withAlpha(0.85),
        pixelOffset: new Cesium.Cartesian2(0, -14),
        ...ON_GROUND,
      },
      properties: { kind: 'measurementLabel', measures: String(result.id) },
    });
    this.labels.set(id, label);

    return { id, kind, text, value, detail };
  }

  /** Removes a measurement label and the geometry it annotates. */
  remove(id: string, geometryId?: string) {
    const label = this.labels.get(id);
    if (label) this.viewer.entities.remove(label);
    this.labels.delete(id);
    if (geometryId) this.viewer.entities.removeById(geometryId);
  }

  clearAll() {
    for (const label of this.labels.values()) this.viewer.entities.remove(label);
    this.labels.clear();
    this.clearLiveLabel();
  }

  destroy() {
    this.clearAll();
  }
}
