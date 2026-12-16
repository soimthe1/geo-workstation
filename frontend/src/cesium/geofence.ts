/**
 * When does the plan cross the ground you care about.
 *
 * "BRAVO enters NAI-3 at 06:47 and is inside for twenty-five minutes" is the question a watch
 * area exists to answer, and it needs no live feed at all — a compiled plan already says where
 * every entity is at every second. This module is that arithmetic, and nothing else: no Cesium, no
 * React, no network. It takes waypoints and rings of longitude/latitude and returns visits.
 *
 * Two things it is honest about:
 *
 * **It interpolates linearly in longitude and latitude**, where the globe interpolates linearly in
 * Cartesian space between the same samples. Over a leg of a few tens of kilometres the two differ
 * by metres, which is far below the precision of a hand-drawn area. Over a leg of a thousand
 * kilometres it would not be, and the crossing time would be wrong by seconds.
 *
 * **A ring is a ring on a plate**, not on a sphere. Point-in-polygon is computed in lon/lat, so an
 * area spanning the antimeridian, or one drawn at the poles, is not handled. Both are outside what
 * this application does, and pretending otherwise would be worse than saying so.
 */

/** A closed area, as a ring of [longitude, latitude] in degrees. First point need not repeat. */
export type Ring = Array<[number, number]>;

/** One position on a track. `time` is milliseconds since the epoch. */
export interface TrackPoint {
  longitude: number;
  latitude: number;
  time: number;
}

/** A waypoint as the scenario schema carries it. */
export interface PlanWaypoint {
  longitude: number;
  latitude: number;
  arrival_time: string;
  departure_time?: string | null;
}

/** One continuous period an entity spent inside an area. */
export interface Visit {
  areaId: string;
  areaName: string;
  entityId: string;
  entityName: string;
  /** Milliseconds since the epoch. */
  enteredAt: number;
  /** Null when the entity is still inside when the plan ends. */
  leftAt: number | null;
  /** Seconds between entry and exit, or between entry and the end of the plan. */
  dwellSeconds: number;
  /** Where it crossed in, for a marker and for a camera. */
  entryPosition: [number, number];
}

/** Seconds between samples along a leg. Fine enough that a 60 km/h vehicle moves ~250 m. */
const SAMPLE_SECONDS = 15;

/** Samples per leg, however long it is. Stops one overnight transit costing a hundred thousand. */
const MAX_SAMPLES_PER_LEG = 400;

/** A crossing time is refined until the bracket is this tight. */
const REFINE_SECONDS = 1;

// --------------------------------------------------------------------------- geometry

/**
 * Whether a point is inside a ring, by crossing number.
 *
 * A point exactly on an edge is not guaranteed either way, and deliberately so: forcing a decision
 * there would need an epsilon, and any epsilon is wrong for some scale. It does not matter here —
 * an entity is on the boundary for an instant, and the *crossing time* is what is reported.
 */
export function pointInRing(longitude: number, latitude: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    // Does the edge straddle the point's latitude, and is the crossing to the east?
    const straddles = (yi > latitude) !== (yj > latitude);
    if (!straddles) continue;
    const crossing = xi + ((latitude - yi) / (yj - yi)) * (xj - xi);
    if (longitude < crossing) inside = !inside;
  }
  return inside;
}

/** A circle as a ring, for an area drawn with the circle tool. */
export function circleToRing(
  centre: [number, number], radiusMetres: number, segments = 64,
): Ring {
  const [lon, lat] = centre;
  const ring: Ring = [];
  // Degrees of longitude shrink with latitude; without the cosine a circle in the Alps comes
  // out as an ellipse almost a third too narrow.
  const latDegrees = radiusMetres / 111_320;
  const lonDegrees = radiusMetres / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * 2 * Math.PI;
    ring.push([lon + lonDegrees * Math.cos(angle), lat + latDegrees * Math.sin(angle)]);
  }
  return ring;
}

// --------------------------------------------------------------------------- the track

/**
 * Waypoints as control points, with a hold expanded into two.
 *
 * A hold is stored as a `departure_time` on the waypoint already there — same position, two
 * timestamps — which is exactly how the CZML generator renders a pause. Expanding it here means
 * everything downstream sees one uniform list of (time, position) and dwell inside an area during
 * a hold is counted rather than skipped over.
 */
export function controlPoints(waypoints: PlanWaypoint[]): TrackPoint[] {
  const points: TrackPoint[] = [];
  for (const waypoint of waypoints) {
    const arrival = Date.parse(waypoint.arrival_time);
    if (!Number.isFinite(arrival)) continue;
    points.push({ longitude: waypoint.longitude, latitude: waypoint.latitude, time: arrival });

    if (waypoint.departure_time) {
      const departure = Date.parse(waypoint.departure_time);
      if (Number.isFinite(departure) && departure > arrival) {
        points.push({ longitude: waypoint.longitude, latitude: waypoint.latitude, time: departure });
      }
    }
  }
  return points;
}

/** The position at a time between two control points. */
function interpolate(from: TrackPoint, to: TrackPoint, time: number): [number, number] {
  const span = to.time - from.time;
  const fraction = span <= 0 ? 0 : (time - from.time) / span;
  return [
    from.longitude + (to.longitude - from.longitude) * fraction,
    from.latitude + (to.latitude - from.latitude) * fraction,
  ];
}

/**
 * The instant, within one leg, at which the track crosses into or out of a ring.
 *
 * Bisection rather than a closed-form edge intersection. The closed form has to pick *which* edge
 * was crossed, which for a concave area at a corner is genuinely ambiguous; bisecting on the
 * inside/outside test answers the question actually being asked and cannot disagree with the test
 * used everywhere else in this module.
 */
function refineCrossing(
  from: TrackPoint, to: TrackPoint, outsideAt: number, insideAt: number, ring: Ring,
): { time: number; position: [number, number] } {
  let outside = outsideAt;
  let inside = insideAt;

  while (Math.abs(inside - outside) > REFINE_SECONDS * 1000) {
    const middle = (outside + inside) / 2;
    const position = interpolate(from, to, middle);
    if (pointInRing(position[0], position[1], ring)) inside = middle;
    else outside = middle;
  }

  return { time: inside, position: interpolate(from, to, inside) };
}

// --------------------------------------------------------------------------- detection

export interface DetectOptions {
  entityId: string;
  entityName: string;
  areaId: string;
  areaName: string;
}

/**
 * Every continuous period this track spends inside this ring.
 *
 * Re-entry produces a second visit rather than extending the first: a patrol that crosses an area
 * four times has done four things, and collapsing them into "inside for two hours" would describe
 * something that never happened.
 */
export function detectVisits(
  waypoints: PlanWaypoint[], ring: Ring, options: DetectOptions,
): Visit[] {
  const points = controlPoints(waypoints);
  if (points.length === 0 || ring.length < 3) return [];

  const visits: Visit[] = [];
  let open: { enteredAt: number; entryPosition: [number, number] } | null = null;

  // Seed from the first control point, so an entity that *starts* inside is counted from the
  // beginning of the plan rather than only from its first crossing.
  let wasInside = pointInRing(points[0].longitude, points[0].latitude, ring);
  if (wasInside) {
    open = { enteredAt: points[0].time, entryPosition: [points[0].longitude, points[0].latitude] };
  }

  for (let leg = 1; leg < points.length; leg++) {
    const from = points[leg - 1];
    const to = points[leg];
    const seconds = (to.time - from.time) / 1000;

    // A hold contributes no movement, so one sample at its end is enough to carry the state
    // forward. Sampling it finely would be a lot of arithmetic about a stationary thing.
    const steps = seconds <= 0
      ? 1
      : Math.min(Math.max(Math.ceil(seconds / SAMPLE_SECONDS), 2), MAX_SAMPLES_PER_LEG);

    let previousTime = from.time;
    for (let step = 1; step <= steps; step++) {
      const time = from.time + ((to.time - from.time) * step) / steps;
      const position = interpolate(from, to, time);
      const inside = pointInRing(position[0], position[1], ring);

      if (inside !== wasInside) {
        const crossing = inside
          ? refineCrossing(from, to, previousTime, time, ring)
          : refineCrossing(from, to, time, previousTime, ring);

        if (inside) {
          open = { enteredAt: crossing.time, entryPosition: crossing.position };
        } else if (open) {
          visits.push({
            ...options,
            enteredAt: open.enteredAt,
            leftAt: crossing.time,
            dwellSeconds: (crossing.time - open.enteredAt) / 1000,
            entryPosition: open.entryPosition,
          });
          open = null;
        }
        wasInside = inside;
      }

      previousTime = time;
    }
  }

  // Still inside when the plan runs out. Reported with a null exit rather than a fabricated one,
  // because "it never came out within this plan" is a different statement from "it left at 09:00".
  if (open) {
    const end = points[points.length - 1].time;
    visits.push({
      ...options,
      enteredAt: open.enteredAt,
      leftAt: null,
      dwellSeconds: Math.max(0, (end - open.enteredAt) / 1000),
      entryPosition: open.entryPosition,
    });
  }

  return visits;
}

/** Every visit by every entity to every area, ordered by when it happened. */
export function detectAll(
  entities: Array<{ id: string; name: string; waypoints: PlanWaypoint[] }>,
  areas: Array<{ id: string; name: string; ring: Ring }>,
): Visit[] {
  const visits: Visit[] = [];
  for (const entity of entities) {
    for (const area of areas) {
      visits.push(...detectVisits(entity.waypoints, area.ring, {
        entityId: entity.id,
        entityName: entity.name,
        areaId: area.id,
        areaName: area.name,
      }));
    }
  }
  return visits.sort((a, b) => a.enteredAt - b.enteredAt);
}

/** "25 min", "1 h 05", "40 s" — a duration an operator reads rather than parses. */
export function formatDwell(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return `${hours} h ${String(minutes).padStart(2, '0')}`;
}
