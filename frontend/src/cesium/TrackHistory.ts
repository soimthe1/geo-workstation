import * as Cesium from 'cesium';
import type { ScenarioSchema } from '@/types/domain';
import { controlPoints, type PlanWaypoint } from './geofence';

/**
 * The trail a mover leaves behind it.
 *
 * Aircraft already have one: the CZML generator gives an airborne entity a `path`, and Cesium
 * draws it. Ground movers deliberately have none, and for a good reason — a CZML path is drawn
 * through the entity's own coordinates, so a correctly ground-clamped vehicle would trail a line
 * buried under the hill it is driving over. The consequence, though, was that a convoy had *no*
 * history at all: at any moment you could see where it was and nothing about where it had been.
 *
 * This is the missing half, built the way a ground track has to be: a separate polyline that is
 * clamped to the terrain, rebuilt as the clock moves, and carrying only the part of the plan that
 * has already happened.
 *
 * It is rebuilt on the clock rather than animated, because a `CallbackProperty` returning a
 * growing array is re-evaluated on every frame *and* re-uploads the whole geometry each time. At
 * planning zoom nobody can see the difference between a trail that updates every second and one
 * that updates every frame, and one of them costs nothing.
 */

/** Prefix keeps trails out of selection, the undo stack and the saved workspace. */
const PREFIX = '__track:';

/** How often the trail is rebuilt, in milliseconds of wall clock. */
const REBUILD_MS = 1000;

/** Vertices in one trail. Beyond this the oldest are thinned rather than dropped. */
const MAX_VERTICES = 400;

export class TrackHistory {
  private ids = new Set<string>();
  private scenario: ScenarioSchema | null = null;
  private minutes = 0;
  private lastBuild = 0;
  private readonly onTick = () => this.maybeRebuild();

  constructor(private viewer: Cesium.Viewer) {
    this.viewer.clock.onTick.addEventListener(this.onTick);
  }

  /** The plan to draw history for. Null clears everything. */
  setScenario(scenario: ScenarioSchema | null) {
    this.scenario = scenario;
    this.lastBuild = 0;
    this.rebuild();
  }

  /** How far back to show, in minutes. Zero turns trails off entirely. */
  setMinutes(minutes: number) {
    if (minutes === this.minutes) return;
    this.minutes = minutes;
    this.lastBuild = 0;
    this.rebuild();
  }

  get currentMinutes(): number {
    return this.minutes;
  }

  private maybeRebuild() {
    if (!this.minutes || !this.scenario) return;
    const now = Date.now();
    if (now - this.lastBuild < REBUILD_MS) return;
    this.lastBuild = now;
    this.rebuild();
  }

  private clear() {
    for (const id of this.ids) this.viewer.entities.removeById(id);
    this.ids.clear();
  }

  private rebuild() {
    this.clear();
    if (!this.minutes || !this.scenario) return;

    const clockTime = Cesium.JulianDate.toDate(this.viewer.clock.currentTime).getTime();
    const earliest = clockTime - this.minutes * 60_000;

    for (const entity of this.scenario.entities) {
      const trail = trailPositions(
        (entity.waypoints ?? []) as PlanWaypoint[], earliest, clockTime,
      );
      if (trail.length < 2) continue;

      const id = `${PREFIX}${entity.id}`;
      this.viewer.entities.add({
        id,
        polyline: {
          positions: trail.map(([longitude, latitude]) =>
            Cesium.Cartesian3.fromDegrees(longitude, latitude, 0)),
          width: 2,
          material: new Cesium.PolylineDashMaterialProperty({
            color: sideColour(entity.side),
            dashLength: 12,
          }),
          // Draped, which is the whole reason this exists rather than a CZML path.
          clampToGround: true,
          arcType: Cesium.ArcType.GEODESIC,
        },
      });
      this.ids.add(id);
    }
  }

  destroy() {
    this.viewer.clock.onTick.removeEventListener(this.onTick);
    this.clear();
  }
}

/**
 * The part of a plan between two instants, as ground positions.
 *
 * Exported for testing: the interesting behaviour is entirely in which vertices come out, and that
 * is arithmetic over timestamps rather than anything to do with a globe.
 */
export function trailPositions(
  waypoints: PlanWaypoint[], fromTime: number, toTime: number,
): Array<[number, number]> {
  const points = controlPoints(waypoints);
  if (points.length < 2) return [];

  const positions: Array<[number, number]> = [];

  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1];
    const to = points[i];
    if (to.time < fromTime || from.time > toTime) continue;

    // The window usually cuts a leg rather than landing on a waypoint, so both ends are
    // interpolated. Snapping to the nearest waypoint instead would make the trail visibly jump
    // backwards and forwards as the clock crossed one.
    const start = Math.max(from.time, fromTime);
    const end = Math.min(to.time, toTime);
    if (end < start) continue;

    if (positions.length === 0) positions.push(at(from, to, start));
    positions.push(at(from, to, end));
  }

  return thin(positions, MAX_VERTICES);
}

function at(
  from: { longitude: number; latitude: number; time: number },
  to: { longitude: number; latitude: number; time: number },
  time: number,
): [number, number] {
  const span = to.time - from.time;
  const fraction = span <= 0 ? 0 : (time - from.time) / span;
  return [
    from.longitude + (to.longitude - from.longitude) * fraction,
    from.latitude + (to.latitude - from.latitude) * fraction,
  ];
}

/**
 * Reduces a long trail by taking every nth vertex, always keeping the last.
 *
 * A patrol of fifty laps compiles to thousands of waypoints, and re-uploading that geometry every
 * second is the one way this feature could make playback worse than it was without it. Keeping the
 * final vertex matters: it is the one joined to the mover, and dropping it makes the trail appear
 * to lag behind the thing it belongs to.
 */
function thin<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  const step = Math.ceil(items.length / limit);
  const kept = items.filter((_, index) => index % step === 0);
  const last = items[items.length - 1];
  if (kept[kept.length - 1] !== last) kept.push(last);
  return kept;
}

/** Trails take the force colour, which is the only thing colour is allowed to mean here. */
function sideColour(side: string | undefined | null): Cesium.Color {
  switch (side) {
    case 'red': return Cesium.Color.fromCssColorString('#f05252');
    case 'green': return Cesium.Color.fromCssColorString('#65c466');
    case 'neutral': return Cesium.Color.fromCssColorString('#a9b4bf');
    case 'unknown': return Cesium.Color.fromCssColorString('#f5ad32');
    default: return Cesium.Color.fromCssColorString('#43a5ff');
  }
}
