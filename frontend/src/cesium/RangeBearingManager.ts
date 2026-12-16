import * as Cesium from 'cesium';
import { ON_GROUND } from '@/cesium/markers';
import { newId } from '@/utils/ids';
import type { RangeBearingEnd, RangeBearingEntry } from '@/store/workstationStore';
import { formatBearing, formatDistance } from './MeasurementManager';

/**
 * Persistent range-and-bearing lines.
 *
 * A measurement answers a question once and leaves a number on the map. An R&B line is a standing
 * relationship between two things — a line of departure and an objective, an observation post and
 * the road it watches — that stays on the display and keeps answering as the picture changes.
 * That is the whole difference, and it is why this is not a fourth measurement kind.
 *
 * The part that pays for itself: an end can be **anchored** to something on the map. Anchor one
 * end to a scenario mover and the line re-reads on every frame of playback, so "how far is BRAVO
 * from the pass, and on what bearing" is a question the display answers continuously instead of
 * one the operator re-measures at each pause.
 *
 * Lines live in `viewer.entities` alongside measurement labels and symbols, not in a data source
 * of their own. An extra always-present data source shifts `dataSources.get(0)`, which code and
 * tests all over this application reach for expecting the scenario.
 *
 * Their entity ids are prefixed `__`, which `SelectionManager.isSelectable` treats as "not a
 * feature". That is deliberate: a line is not something the operator drew, so clicking it should
 * not select it and pressing Delete should not try to reverse it through the geometry undo stack,
 * which knows nothing about it and would leave the other three entities of the line behind.
 */

/** What a line reports, computed fresh each frame. */
export interface RangeBearingReadout {
  metres: number;
  bearing: number;
  /** Bearing the other way. Half of what an R&B line is used for is the reciprocal. */
  backBearing: number;
  /** Metres of height difference, or null when neither end has a known height. */
  climb: number | null;
  text: string;
}

/** Every entity id this manager owns for one line, so all of them can be removed together. */
interface Drawn {
  entry: RangeBearingEntry;
  ids: string[];
}

export class RangeBearingManager {
  private lines = new Map<string, Drawn>();

  constructor(private viewer: Cesium.Viewer) {}

  // ---------------------------------------------------------------- pure maths

  /**
   * Distance and bearing between two world positions.
   *
   * Distance is an ellipsoidal geodesic — the same measure the measurement tool uses, so the two
   * tools never disagree about how far apart two points are, which would be impossible to explain
   * to an operator looking at both on one screen.
   */
  static readoutFor(from: Cesium.Cartesian3, to: Cesium.Cartesian3): RangeBearingReadout {
    const a = Cesium.Cartographic.fromCartesian(from);
    const b = Cesium.Cartographic.fromCartesian(to);

    const metres = new Cesium.EllipsoidGeodesic(a, b).surfaceDistance;

    const y = Math.sin(b.longitude - a.longitude) * Math.cos(b.latitude);
    const x = Math.cos(a.latitude) * Math.sin(b.latitude)
      - Math.sin(a.latitude) * Math.cos(b.latitude) * Math.cos(b.longitude - a.longitude);
    // Due north computes to a hair under 2π, which renders as "360.0°"; collapsing a negligible
    // angle to a true zero first is the same guard the measurement tool carries.
    const radians = Math.atan2(y, x);
    const bearing = (Cesium.Math.toDegrees(Math.abs(radians) < 1e-9 ? 0 : radians) + 360) % 360;

    // A height of 0 comes back from the Cartesian round trip as nanometres either side of zero at
    // most latitudes (exactly zero only at some), and testing it for truthiness then printed
    // "+0 m" for two ground-clamped ends. Anything under a millimetre is that noise, not a height.
    const hasHeight = Math.abs(a.height) > 1e-3 || Math.abs(b.height) > 1e-3;
    const climb = Number.isFinite(a.height) && Number.isFinite(b.height) && hasHeight
      ? b.height - a.height
      : null;

    const parts = [formatDistance(metres), `${formatBearing(bearing)}T`];
    if (climb !== null) parts.push(`${climb >= 0 ? '+' : ''}${climb.toFixed(0)} m`);

    return {
      metres,
      bearing,
      backBearing: (bearing + 180) % 360,
      climb,
      text: parts.join('  ·  '),
    };
  }

  // ---------------------------------------------------------------- anchors

  /**
   * Where an end is right now.
   *
   * An anchored end reads its entity's position at the *clock's* current time rather than at
   * wall-clock now, which is what makes a line follow a mover through playback, scrubbing and
   * replay alike.
   *
   * A lost anchor — the scenario was unloaded, the symbol deleted — falls back to the coordinate
   * the end was created at instead of vanishing. A line that disappears looks like a defect; a
   * line that stops following looks like what it is, and the panel says the anchor is missing.
   */
  positionOf(end: RangeBearingEnd): Cesium.Cartesian3 {
    if (end.entityId) {
      const entity = this.findEntity(end.entityId);
      const position = entity?.position?.getValue(this.viewer.clock.currentTime);
      if (position) return position;
    }
    return Cesium.Cartesian3.fromDegrees(end.longitude, end.latitude, 0);
  }

  /** Searches the viewer's own entities and every data source, because scenarios live in CZML. */
  findEntity(id: string): Cesium.Entity | undefined {
    const direct = this.viewer.entities.getById(id);
    if (direct) return direct;
    for (let index = 0; index < this.viewer.dataSources.length; index++) {
      const found = this.viewer.dataSources.get(index).entities.getById(id);
      if (found) return found;
    }
    return undefined;
  }

  /** True when an anchored end can no longer find what it was following. */
  anchorLost(end: RangeBearingEnd): boolean {
    return Boolean(end.entityId) && !this.findEntity(end.entityId!);
  }

  // ---------------------------------------------------------------- drawing

  /**
   * Draws a line and returns the record of it.
   *
   * Whether the line is draped on terrain is decided once, here, from the ends as they are at
   * creation. A ground-to-ground line is clamped so it follows the valley instead of cutting
   * through the ridge between; a line with an end in the air is left alone, because clamping it
   * would drag an aircraft's end down to the surface and report a bearing to a place nothing is.
   * This is the same trade-off the CZML path has, and it is resolved the same way.
   */
  create(from: RangeBearingEnd, to: RangeBearingEnd, name?: string): RangeBearingEntry {
    const id = newId('rangebearing');
    const airborne = this.isAirborne(from) || this.isAirborne(to);

    const at = () => [this.positionOf(from), this.positionOf(to)];

    const entry: RangeBearingEntry = {
      id,
      name: name || `R&B ${this.lines.size + 1}`,
      from,
      to,
      readout: RangeBearingManager.readoutFor(this.positionOf(from), this.positionOf(to)).text,
      visible: true,
    };

    const line = this.viewer.entities.add({
      id: `__rb:${id}:line`,
      polyline: {
        positions: new Cesium.CallbackProperty(at, false),
        width: 2,
        material: Cesium.Color.fromCssColorString('#2f9df4'),
        clampToGround: !airborne,
        arcType: Cesium.ArcType.GEODESIC,
      },
      properties: { kind: 'rangeBearing', lineId: id },
    });

    const label = this.viewer.entities.add({
      id: `__rb:${id}:label`,
      position: new Cesium.CallbackPositionProperty(() => {
        const [a, b] = at();
        return Cesium.Cartesian3.midpoint(a, b, new Cesium.Cartesian3());
      }, false),
      label: {
        text: new Cesium.CallbackProperty(() => {
          const [a, b] = at();
          return `${entry.name}\n${RangeBearingManager.readoutFor(a, b).text}`;
        }, false),
        font: 'bold 12px sans-serif',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 4,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#0b1723').withAlpha(0.85),
        pixelOffset: new Cesium.Cartesian2(0, -12),
        ...ON_GROUND,
      },
      properties: { kind: 'rangeBearingLabel', lineId: id },
    });

    const ends = [from, to].map((end, index) => this.viewer.entities.add({
      id: `__rb:${id}:end${index}`,
      position: new Cesium.CallbackPositionProperty(() => this.positionOf(end), false),
      point: {
        pixelSize: 8,
        color: Cesium.Color.fromCssColorString('#2f9df4'),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        // An anchored end moves, so it cannot be clamped to the ground it started on.
        ...(end.entityId ? { disableDepthTestDistance: Number.POSITIVE_INFINITY } : ON_GROUND),
      },
      properties: { kind: 'rangeBearingEnd', lineId: id },
    }));

    this.lines.set(id, {
      entry,
      ids: [line.id, label.id, ...ends.map(e => e.id)].map(String),
    });
    return entry;
  }

  /** Whether an end is meaningfully above the surface, which decides terrain clamping. */
  private isAirborne(end: RangeBearingEnd): boolean {
    if (!end.entityId) return false;
    const position = this.positionOf(end);
    const carto = Cesium.Cartographic.fromCartesian(position);
    const ground = this.viewer.scene.globe.getHeight(carto);
    // Ten metres, not zero. Terrain sampling and an entity's own height rarely agree exactly, and
    // a one-metre disagreement is not an aircraft.
    return Number.isFinite(carto.height) && carto.height - (ground ?? 0) > 10;
  }

  /** Current value of a line, for the panel to show without reaching into Cesium. */
  read(id: string): RangeBearingReadout | null {
    const drawn = this.lines.get(id);
    if (!drawn) return null;
    return RangeBearingManager.readoutFor(
      this.positionOf(drawn.entry.from), this.positionOf(drawn.entry.to),
    );
  }

  setVisible(id: string, visible: boolean) {
    const drawn = this.lines.get(id);
    if (!drawn) return;
    for (const entityId of drawn.ids) {
      const entity = this.viewer.entities.getById(entityId);
      if (entity) entity.show = visible;
    }
    drawn.entry.visible = visible;
  }

  rename(id: string, name: string) {
    const drawn = this.lines.get(id);
    if (drawn) drawn.entry.name = name;
  }

  remove(id: string) {
    const drawn = this.lines.get(id);
    if (!drawn) return;
    for (const entityId of drawn.ids) this.viewer.entities.removeById(entityId);
    this.lines.delete(id);
  }

  clearAll() {
    for (const id of [...this.lines.keys()]) this.remove(id);
  }

  list(): RangeBearingEntry[] {
    return [...this.lines.values()].map(drawn => drawn.entry);
  }

  destroy() {
    this.clearAll();
  }
}
