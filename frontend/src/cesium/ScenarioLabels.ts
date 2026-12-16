import * as Cesium from 'cesium';
import { ON_GROUND } from '@/cesium/markers';

/**
 * Waypoint markers and labels for the scenario currently on the globe.
 *
 * Purely a visualisation of data the compiler already produced. Every compiled waypoint carries
 * `metadata.task` and `metadata.source`, so a label like "WP2 · move to" is a lookup, not an
 * invention — nothing here decides where anything is or when it happens.
 *
 * They live in **their own data source**, never in `viewer.entities` and never in the CZML data
 * source. That matters for three reasons: clearing a scenario cannot leave orphans behind, the
 * drawing tools' entity counts are unaffected, and the scenario's own packets stay exactly as the
 * generator emitted them.
 */

const NAME = 'scenario-waypoints';

/** How the compiler describes each task type, in the words the panel uses. */
const SOURCE_LABEL: Record<string, string> = {
  start_at: 'start',
  move_to: 'move to',
  hold: 'hold',
  orbit: 'orbit',
  patrol: 'patrol',
  unresolved: 'unresolved',
};

export interface WaypointMark {
  longitude: number;
  latitude: number;
  altitude: number;
  /** 1-based index within its mover's route. */
  ordinal: number;
  source: string;
  entityName: string;
  /** Affiliation colour for the mover this waypoint belongs to. */
  colour: Cesium.Color;
}

export class ScenarioLabels {
  private source = new Cesium.CustomDataSource(NAME);
  private added = false;

  constructor(private viewer: Cesium.Viewer) {}

  private ensureAdded() {
    if (this.added) return;
    void this.viewer.dataSources.add(this.source);
    this.added = true;
  }

  /**
   * Replaces every mark. Passing an empty list is how the overlay is cleared.
   *
   * An empty overlay removes its data source from the viewer rather than lingering as an empty
   * one. That is not tidiness: code all over the application — and every browser test — reaches
   * for `viewer.dataSources.get(0)` expecting the scenario. An always-present extra source
   * silently shifts that index and the scenario appears to have vanished.
   */
  render(marks: WaypointMark[]) {
    if (!marks.length) { this.clear(); return; }
    this.ensureAdded();
    this.source.entities.removeAll();

    for (const mark of marks) {
      const label = `WP${mark.ordinal}${
        SOURCE_LABEL[mark.source] ? ` · ${SOURCE_LABEL[mark.source]}` : ''}`;

      this.source.entities.add({
        position: Cesium.Cartesian3.fromDegrees(mark.longitude, mark.latitude, mark.altitude),
        point: {
          pixelSize: 7,
          color: mark.colour,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 1.5,
          ...ON_GROUND,
        },
        label: {
          text: label,
          font: 'bold 11px sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.fromCssColorString('#08131d'),
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          // Offset to the side, not straight up: the mover's own name label is drawn above its
          // symbol, so a waypoint label centred overhead lands on top of it at the start point.
          pixelOffset: new Cesium.Cartesian2(9, 0),
          horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          // Labels are navigational furniture: useful over a plan, clutter from orbit. The cutoff
          // is set past country scale — a plan spanning Switzerland is roughly 350 km across, and
          // hiding its labels the moment the whole route fits on screen defeats the point of them.
          distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 2_500_000),
          ...ON_GROUND,
        },
        description: `${mark.entityName} — waypoint ${mark.ordinal}`,
      });
    }
  }

  clear() {
    this.source.entities.removeAll();
    if (this.added) {
      this.viewer.dataSources.remove(this.source, false);
      this.added = false;
    }
  }

  get count() { return this.source.entities.values.length; }

  destroy() {
    if (this.added) this.viewer.dataSources.remove(this.source, true);
    this.added = false;
  }
}

/** Affiliation colour for a scenario side, matching the panel's tree and timeline. */
export function sideColour(side: string | undefined): Cesium.Color {
  switch (side) {
    case 'red': return Cesium.Color.fromCssColorString('#f05252');
    case 'green':
    case 'neutral': return Cesium.Color.fromCssColorString('#65c466');
    case 'unknown': return Cesium.Color.fromCssColorString('#f5ad32');
    default: return Cesium.Color.fromCssColorString('#43a5ff');
  }
}
