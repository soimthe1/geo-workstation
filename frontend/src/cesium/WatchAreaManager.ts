import * as Cesium from 'cesium';
import { ON_GROUND, geographicCentroid } from '@/cesium/markers';
import { circleToRing, type Ring } from './geofence';

/**
 * Turns a shape the operator drew into ground that the plan can be measured against.
 *
 * A watch area is deliberately **not a new kind of object**. It is a name attached to a shape that
 * already exists in the workspace, and the ring is read back off that shape every time the events
 * are recomputed. So reshaping the polygon moves the area, deleting the polygon removes it, and
 * saving the workspace saves it — none of which needed any code, because the drawing tools, the
 * editor, the undo stack and the persistence layer all already handle drawings.
 *
 * The alternative — a parallel store of rings copied out at the moment of naming — would have
 * been easier to write and would have gone stale the first time anybody dragged a corner.
 */

/** Prefix keeps the labels out of selection, the undo stack and the saved workspace. */
const PREFIX = '__watch:';

/** Segments used when an ellipse or circle is reduced to a ring. */
const ELLIPSE_SEGMENTS = 64;

export interface WatchAreaShape {
  /** The drawing this area is a name for. */
  featureId: string;
  name: string;
}

export class WatchAreaManager {
  private labels = new Set<string>();

  constructor(private viewer: Cesium.Viewer) {}

  /**
   * Every drawn shape that could serve as an area.
   *
   * Lines and points are excluded because "inside" is not a thing they have. Offering them and
   * then silently reporting no events would read as the feature being broken.
   */
  candidates(): Array<{ id: string; name: string; kind: string }> {
    const now = Cesium.JulianDate.now();
    const found: Array<{ id: string; name: string; kind: string }> = [];

    for (const entity of this.viewer.entities.values) {
      if (String(entity.id).startsWith('__')) continue;
      const kind = entity.properties?.kind?.getValue(now);
      if (kind !== 'drawing') continue;

      const shape = entity.polygon ? 'polygon'
        : entity.rectangle ? 'rectangle'
        : entity.ellipse ? 'circle'
        : null;
      if (!shape) continue;

      found.push({ id: String(entity.id), name: entity.name || `Drawn ${shape}`, kind: shape });
    }
    return found;
  }

  /**
   * The ring for a drawn shape, in degrees, or null if it has none any more.
   *
   * Null is a real answer rather than an error: the operator may have deleted the shape, and the
   * panel needs to say "this area's shape is gone" instead of silently reporting no events.
   */
  ringFor(featureId: string): Ring | null {
    const entity = this.viewer.entities.getById(featureId);
    if (!entity) return null;
    const now = Cesium.JulianDate.now();

    if (entity.polygon) {
      const hierarchy = entity.polygon.hierarchy?.getValue(now);
      const positions: Cesium.Cartesian3[] | undefined = hierarchy?.positions ?? hierarchy;
      if (!positions || positions.length < 3) return null;
      return positions.map(toDegrees);
    }

    if (entity.rectangle) {
      const rectangle = entity.rectangle.coordinates?.getValue(now) as Cesium.Rectangle | undefined;
      if (!rectangle) return null;
      const west = Cesium.Math.toDegrees(rectangle.west);
      const east = Cesium.Math.toDegrees(rectangle.east);
      const south = Cesium.Math.toDegrees(rectangle.south);
      const north = Cesium.Math.toDegrees(rectangle.north);
      return [[west, south], [east, south], [east, north], [west, north]];
    }

    if (entity.ellipse) {
      const centre = entity.position?.getValue(now);
      if (!centre) return null;
      const [longitude, latitude] = toDegrees(centre);
      const semiMajor = entity.ellipse.semiMajorAxis?.getValue(now) ?? 0;
      const semiMinor = entity.ellipse.semiMinorAxis?.getValue(now) ?? semiMajor;
      if (!semiMajor) return null;

      // A true circle is the common case and `circleToRing` already handles the longitude
      // foreshortening, so it is reused rather than duplicated.
      if (Math.abs(semiMajor - semiMinor) < 1) {
        return circleToRing([longitude, latitude], semiMajor, ELLIPSE_SEGMENTS);
      }

      const rotation = entity.ellipse.rotation?.getValue(now) ?? 0;
      return ellipseToRing([longitude, latitude], semiMajor, semiMinor, rotation);
    }

    return null;
  }

  /**
   * Draws the area's name on the map.
   *
   * Without this a watch area is invisible — the shape looks like every other drawing, and there
   * is no way to tell by looking which of five polygons the activity log is talking about.
   */
  syncLabels(areas: WatchAreaShape[]) {
    this.clearLabels();

    for (const area of areas) {
      const entity = this.viewer.entities.getById(area.featureId);
      if (!entity) continue;

      const ring = this.ringFor(area.featureId);
      if (!ring || ring.length < 3) continue;

      const positions = ring.map(([longitude, latitude]) =>
        Cesium.Cartesian3.fromDegrees(longitude, latitude, 0));

      const id = `${PREFIX}${area.featureId}`;
      this.viewer.entities.add({
        id,
        // Geographic centroid, not a bounding-sphere centre: the latter is inside the Earth for
        // anything more than a few hundred metres across, and the label slides as the camera turns.
        position: geographicCentroid(positions),
        label: {
          text: area.name,
          font: 'bold 12px sans-serif',
          fillColor: Cesium.Color.fromCssColorString('#f5ad32'),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 4,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#0b1723').withAlpha(0.8),
          ...ON_GROUND,
        },
      });
      this.labels.add(id);
    }
  }

  private clearLabels() {
    for (const id of this.labels) this.viewer.entities.removeById(id);
    this.labels.clear();
  }

  destroy() {
    this.clearLabels();
  }
}

function toDegrees(position: Cesium.Cartesian3): [number, number] {
  const carto = Cesium.Cartographic.fromCartesian(position);
  return [Cesium.Math.toDegrees(carto.longitude), Cesium.Math.toDegrees(carto.latitude)];
}

/** An ellipse as a ring, honouring its rotation. */
function ellipseToRing(
  centre: [number, number], semiMajor: number, semiMinor: number, rotation: number,
): Ring {
  const [longitude, latitude] = centre;
  const metresPerDegreeLat = 111_320;
  const metresPerDegreeLon = 111_320 * Math.cos((latitude * Math.PI) / 180);
  const ring: Ring = [];

  for (let i = 0; i < ELLIPSE_SEGMENTS; i++) {
    const angle = (i / ELLIPSE_SEGMENTS) * 2 * Math.PI;
    // Cesium measures an ellipse's rotation from north, clockwise; the parametric form below is
    // from east, anticlockwise. Hence the axes being swapped rather than a sign flip.
    const east = semiMinor * Math.cos(angle);
    const north = semiMajor * Math.sin(angle);
    const rotatedEast = east * Math.cos(rotation) + north * Math.sin(rotation);
    const rotatedNorth = -east * Math.sin(rotation) + north * Math.cos(rotation);
    ring.push([
      longitude + rotatedEast / metresPerDegreeLon,
      latitude + rotatedNorth / metresPerDegreeLat,
    ]);
  }
  return ring;
}
