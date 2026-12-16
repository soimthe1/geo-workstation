import * as Cesium from 'cesium';
import proj4 from 'proj4';
import { ON_GROUND } from '@/cesium/markers';
import type { GraticuleMode } from '@/store/workstationStore';
import { latitudeBand, utmZone } from '@/utils/mgrs';

/**
 * The grid drawn over the map.
 *
 * Two of them, because they answer different questions. A lat/lon graticule is for orientation —
 * where am I on the Earth. An MGRS grid is for *reading a reference off the map*, which is what
 * a grid is actually for: the squares on screen are the squares in the reference, so "he's in
 * BN 34 07" can be found by eye instead of typed into a converter.
 *
 * Three decisions worth knowing:
 *
 * **Redrawn on camera idle, never per frame.** Building a grid means projecting every line, and
 * doing that while the camera is still moving spends the whole frame budget on a picture that is
 * already wrong. Cesium's `camera.changed` fires during movement, so the work is deferred until
 * it stops.
 *
 * **Entities, with `__` ids.** `SelectionManager` treats a leading `__` as "not a feature", and
 * `PersistenceManager` only ever serialises models, symbols and drawings — so the grid cannot be
 * clicked, deleted, undone or saved. A data source of its own would have been tidier but would
 * shift `dataSources.get(0)`, which code all over this application reaches for expecting the
 * scenario.
 *
 * **MGRS lines are curved.** They follow constant easting and northing in a transverse Mercator
 * projection, which in geographic space is not a straight line. Each one is therefore sampled
 * along its length. Drawing them straight is the standard way to get a grid that looks right in
 * the middle of a zone and is visibly wrong at its edges.
 */

/** Prefix that makes these invisible to selection, deletion, undo and workspace saving. */
const PREFIX = '__graticule:';

/** Candidate spacings in degrees, coarsest first: 10° down to one second of arc. */
const LATLON_STEPS = [10, 5, 2, 1, 0.5, 1 / 6, 1 / 12, 1 / 60, 1 / 120, 1 / 360, 1 / 3600];

/** Candidate MGRS spacings in metres. */
const MGRS_STEPS = [100_000, 10_000, 1_000, 100];

/** Roughly how many lines should cross the view. More is clutter; fewer is not a grid. */
const TARGET_LINES = 8;

/** Samples along one grid line. Enough that the curve reads as a curve at any planning zoom. */
const SAMPLES = 24;

/** Above this the grid is hidden: at continental zoom an MGRS grid is a solid block of colour. */
const MGRS_MAX_SPAN_DEGREES = 6;

/** Formats a degree value as degrees, minutes and seconds, dropping the parts that are zero. */
export function formatGraticuleLabel(value: number, axis: 'lat' | 'lon', step: number): string {
  const hemisphere = axis === 'lat' ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'W';
  const absolute = Math.abs(value);
  const degrees = Math.floor(absolute + 1e-9);
  const minutesFloat = (absolute - degrees) * 60;

  if (step >= 1) return `${Math.round(absolute)}°${hemisphere}`;
  if (step >= 1 / 60) return `${degrees}°${String(Math.round(minutesFloat)).padStart(2, '0')}'${hemisphere}`;

  const minutes = Math.floor(minutesFloat + 1e-9);
  const seconds = Math.round((minutesFloat - minutes) * 60);
  return `${degrees}°${String(minutes).padStart(2, '0')}'${String(seconds).padStart(2, '0')}"${hemisphere}`;
}

/**
 * The spacing that puts closest to `TARGET_LINES` lines across the span.
 *
 * "Closest" is measured on a ratio, not a difference, because the candidate spacings step by
 * factors of two to ten: across 60 km, a 10 km grid draws six lines and a 1 km grid draws sixty.
 * Taking the first spacing that *reaches* the target picks the 1 km grid — technically more lines
 * than asked for, and in practice a solid block of colour over the map. Six lines is obviously
 * the intended answer, and comparing ratios is what says so.
 */
export function chooseStep(spanDegrees: number, steps: readonly number[] = LATLON_STEPS): number {
  let best = steps[steps.length - 1];
  let bestError = Infinity;
  for (const step of steps) {
    const lines = spanDegrees / step;
    if (!Number.isFinite(lines) || lines <= 0) continue;
    const error = Math.abs(Math.log(lines / TARGET_LINES));
    if (error < bestError) {
      bestError = error;
      best = step;
    }
  }
  return best;
}

export class GraticuleManager {
  private mode: GraticuleMode = 'off';
  private ids: string[] = [];
  private pending: number | null = null;
  private readonly onCameraChanged = () => this.scheduleRedraw();

  constructor(private viewer: Cesium.Viewer) {
    this.viewer.camera.changed.addEventListener(this.onCameraChanged);
    // Cesium only raises `changed` once the camera has moved by a percentage of the view, so a
    // small pan can leave the grid stale. `moveEnd` catches the rest.
    this.viewer.camera.moveEnd.addEventListener(this.onCameraChanged);
  }

  setMode(mode: GraticuleMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.redraw();
  }

  get currentMode(): GraticuleMode {
    return this.mode;
  }

  private scheduleRedraw() {
    if (this.mode === 'off') return;
    if (this.pending !== null) window.clearTimeout(this.pending);
    // A short settle, so a continuous drag rebuilds the grid once at the end rather than
    // repeatedly against camera positions nobody ever saw.
    this.pending = window.setTimeout(() => {
      this.pending = null;
      this.redraw();
    }, 180);
  }

  private clear() {
    for (const id of this.ids) this.viewer.entities.removeById(id);
    this.ids = [];
  }

  /** The visible extent, or null when the camera is looking at space. */
  private extent(): Cesium.Rectangle | null {
    const rectangle = this.viewer.camera.computeViewRectangle(this.viewer.scene.globe.ellipsoid);
    if (!rectangle) return null;
    if (!Number.isFinite(rectangle.west) || rectangle.east <= rectangle.west) return null;
    return rectangle;
  }

  private redraw() {
    this.clear();
    if (this.mode === 'off') return;
    const rectangle = this.extent();
    if (!rectangle) return;

    if (this.mode === 'latlon') this.drawLatLon(rectangle);
    else this.drawMgrs(rectangle);
  }

  // ---------------------------------------------------------------- lat / lon

  private drawLatLon(rectangle: Cesium.Rectangle) {
    const west = Cesium.Math.toDegrees(rectangle.west);
    const east = Cesium.Math.toDegrees(rectangle.east);
    const south = Cesium.Math.toDegrees(rectangle.south);
    const north = Cesium.Math.toDegrees(rectangle.north);

    const step = chooseStep(Math.max(east - west, north - south));
    // Near-opaque, and cased in black by `line()`. A translucent pale line over satellite imagery
    // is invisible at exactly the zoom where somebody needs to read a coordinate off it, which is
    // what "the graticule is barely there" meant.
    const colour = Cesium.Color.fromCssColorString('#d7e3ee').withAlpha(0.95);

    for (let lon = Math.ceil(west / step) * step; lon <= east; lon += step) {
      const positions: number[] = [];
      for (let i = 0; i <= SAMPLES; i++) positions.push(lon, south + (north - south) * (i / SAMPLES));
      this.line(positions, colour);
      this.label(lon, south + (north - south) * 0.06, formatGraticuleLabel(lon, 'lon', step));
    }

    for (let lat = Math.ceil(south / step) * step; lat <= north; lat += step) {
      const positions: number[] = [];
      for (let i = 0; i <= SAMPLES; i++) positions.push(west + (east - west) * (i / SAMPLES), lat);
      this.line(positions, colour);
      // 6% in from the edge, not 4%: at 4% the leading digit of a label sat half off the canvas,
      // and a latitude reading "3°N" where it means "23°N" is worse than no label.
      this.label(west + (east - west) * 0.06, lat, formatGraticuleLabel(lat, 'lat', step));
    }
  }

  // ---------------------------------------------------------------- MGRS

  private drawMgrs(rectangle: Cesium.Rectangle) {
    const west = Cesium.Math.toDegrees(rectangle.west);
    const east = Cesium.Math.toDegrees(rectangle.east);
    const south = Cesium.Math.toDegrees(rectangle.south);
    const north = Cesium.Math.toDegrees(rectangle.north);

    // At continental zoom a 100 km grid is a solid block of colour that hides the map it is drawn
    // over, so above this span nothing is drawn at all rather than something unreadable.
    if (Math.max(east - west, north - south) > MGRS_MAX_SPAN_DEGREES) return;

    const centreLon = (west + east) / 2;
    const centreLat = (south + north) / 2;
    const zone = utmZone(centreLon, centreLat);
    const band = latitudeBand(centreLat);
    if (band === null) return;  // MGRS does not reach the poles.

    const code = `GRATICULE:UTM${zone}${centreLat >= 0 ? 'N' : 'S'}`;
    if (!proj4Defined(code)) {
      defineUtm(code, zone, centreLat >= 0);
    }

    // Project the visible corners into the zone to find the easting/northing range to cover.
    const corners = [[west, south], [east, south], [west, north], [east, north]]
      .map(([lon, lat]) => project(code, lon, lat));
    if (corners.some(corner => !corner)) return;
    const eastings = corners.map(c => c![0]);
    const northings = corners.map(c => c![1]);

    const spanMetres = Math.max(
      Math.max(...eastings) - Math.min(...eastings),
      Math.max(...northings) - Math.min(...northings),
    );
    const step = chooseStepMetres(spanMetres);
    const colour = Cesium.Color.fromCssColorString('#5cb8ff').withAlpha(0.9);
    const major = Cesium.Color.fromCssColorString('#8ed0ff').withAlpha(1.0);

    const minE = Math.floor(Math.min(...eastings) / step) * step;
    const maxE = Math.ceil(Math.max(...eastings) / step) * step;
    const minN = Math.floor(Math.min(...northings) / step) * step;
    const maxN = Math.ceil(Math.max(...northings) / step) * step;

    // Guard against a projection that has gone wrong producing an unbounded loop.
    if ((maxE - minE) / step > 400 || (maxN - minN) / step > 400) return;

    for (let easting = minE; easting <= maxE; easting += step) {
      const positions: number[] = [];
      for (let i = 0; i <= SAMPLES; i++) {
        const point = unproject(code, easting, minN + (maxN - minN) * (i / SAMPLES));
        if (point) positions.push(point[0], point[1]);
      }
      // A 100 km line is the edge of a named square, so it is drawn heavier than the lines
      // subdividing it — which is what lets the eye find the square before reading the digits.
      if (positions.length >= 4) this.line(positions, easting % 100_000 === 0 ? major : colour);
    }

    for (let northing = minN; northing <= maxN; northing += step) {
      const positions: number[] = [];
      for (let i = 0; i <= SAMPLES; i++) {
        const point = unproject(code, minE + (maxE - minE) * (i / SAMPLES), northing);
        if (point) positions.push(point[0], point[1]);
      }
      if (positions.length >= 4) this.line(positions, northing % 100_000 === 0 ? major : colour);
    }

    // Label each intersection with the digits that belong in a reference at this spacing, so what
    // is on screen can be read straight out as `40R BN 34 07`.
    const digits = step >= 100_000 ? 0 : String(100_000 / step).length - 1;
    for (let easting = minE; easting <= maxE; easting += step) {
      for (let northing = minN; northing <= maxN; northing += step) {
        const point = unproject(code, easting + step / 2, northing + step / 2);
        if (!point || point[0] < west || point[0] > east || point[1] < south || point[1] > north) continue;
        const square = squareLetters(zone, easting, northing);
        const text = digits === 0
          ? `${zone}${band} ${square}`
          : `${square} ${digitsOf(easting, digits)} ${digitsOf(northing, digits)}`;
        this.label(point[0], point[1], text, major);
      }
    }
  }

  // ---------------------------------------------------------------- primitives

  private line(degrees: number[], colour: Cesium.Color) {
    const id = `${PREFIX}${this.ids.length}`;
    this.viewer.entities.add({
      id,
      polyline: {
        positions: Cesium.Cartesian3.fromDegreesArray(degrees),
        // 4px total: a 2px core inside a 1px dark casing each side. `PolylineOutlineMaterial`
        // takes the outline out of the width rather than adding to it, so the first attempt —
        // width 3, outline 1 — left a single pixel of core, and over pale ground the line read as
        // plain black. The casing is meant to separate the line from the map, not to be the line.
        //
        // A hairline was the original defect: on a high-density display one CSS pixel of polyline
        // lands on a fraction of a device pixel and antialiases almost out of existence.
        width: 4,
        material: new Cesium.PolylineOutlineMaterialProperty({
          color: colour,
          outlineColor: Cesium.Color.BLACK.withAlpha(0.55),
          outlineWidth: 1,
        }),
        // Draped, so the grid stays on the ground when the camera is tilted instead of floating
        // through hillsides at ellipsoid height.
        clampToGround: true,
        arcType: Cesium.ArcType.GEODESIC,
      },
    });
    this.ids.push(id);
  }

  private label(longitude: number, latitude: number, text: string, colour?: Cesium.Color) {
    const id = `${PREFIX}label:${this.ids.length}`;
    this.viewer.entities.add({
      id,
      position: Cesium.Cartesian3.fromDegrees(longitude, latitude, 0),
      label: {
        text,
        // 12px rather than 11: this is the one piece of text on the map an operator reads a
        // number off, and it competes with whatever imagery is underneath it.
        font: 'bold 12px ui-monospace, monospace',
        fillColor: colour ?? Cesium.Color.fromCssColorString('#e8f0f6'),
        outlineColor: Cesium.Color.BLACK.withAlpha(0.85),
        outlineWidth: 4,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        ...ON_GROUND,
      },
    });
    this.ids.push(id);
  }

  destroy() {
    if (this.pending !== null) window.clearTimeout(this.pending);
    this.viewer.camera.changed.removeEventListener(this.onCameraChanged);
    this.viewer.camera.moveEnd.removeEventListener(this.onCameraChanged);
    this.clear();
  }
}

// --------------------------------------------------------------------------- helpers

/** As `chooseStep`, in metres, for the MGRS grid. Same ratio rule, same reason. */
export function chooseStepMetres(spanMetres: number): number {
  return chooseStep(spanMetres, MGRS_STEPS);
}

/** The digits of a grid reference at a given precision — 340000 at three digits is "340". */
export function digitsOf(metres: number, digits: number): string {
  const within = ((metres % 100_000) + 100_000) % 100_000;
  return String(Math.floor(within / 10 ** (5 - digits))).padStart(digits, '0');
}

const COLUMN_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'];
const ROW_LETTERS = 'ABCDEFGHJKLMNPQRSTUV';

/** The two-letter 100 km square containing an easting and northing in a zone. */
export function squareLetters(zone: number, easting: number, northing: number): string {
  const columns = COLUMN_SETS[(zone - 1) % 3];
  const column = columns[Math.floor(easting / 100_000) - 1] ?? '?';
  const row = ROW_LETTERS[
    (Math.floor(northing / 100_000) + (zone % 2 === 0 ? 5 : 0)) % ROW_LETTERS.length
  ] ?? '?';
  return `${column}${row}`;
}

// proj4 is reached through these wrappers so that projection failures — which are ordinary near a
// zone edge, and which throw rather than return NaN — are handled in one place instead of being
// allowed to abort a redraw halfway through and leave a half-drawn grid on screen.

function proj4Defined(code: string): boolean {
  return Boolean(proj4.defs(code));
}

function defineUtm(code: string, zone: number, northern: boolean) {
  proj4.defs(code, `+proj=utm +zone=${zone} ${northern ? '' : '+south'} +datum=WGS84 +units=m +no_defs`);
}

function project(code: string, longitude: number, latitude: number): [number, number] | null {
  try {
    const result = proj4('EPSG:4326', code, [longitude, latitude]) as [number, number];
    return Number.isFinite(result[0]) && Number.isFinite(result[1]) ? result : null;
  } catch {
    return null;
  }
}

function unproject(code: string, easting: number, northing: number): [number, number] | null {
  try {
    const result = proj4(code, 'EPSG:4326', [easting, northing]) as [number, number];
    return Number.isFinite(result[0]) && Number.isFinite(result[1])
      && Math.abs(result[1]) <= 90 ? result : null;
  } catch {
    return null;
  }
}
