import proj4 from 'proj4';

/**
 * Military grid references: MGRS and GARS.
 *
 * Both are ways of naming a *patch of ground* rather than a point, which is why they are used on
 * paper and over a radio: "39R TK 12 34" is four digits a person can read aloud without losing
 * their place, and it means a square, not a false precision of six decimal places.
 *
 * Built on the `proj4` already in this project — there is no new dependency here, and there must
 * not be. proj4 supplies the UTM projection; the grid lettering on top of it is implemented here
 * because that part is not a projection at all, it is a naming convention.
 *
 * Three things in the MGRS scheme routinely get implemented wrongly, so each is called out at the
 * code that handles it: the zone exceptions around Norway and Svalbard, the 100 km row letters
 * repeating every 2,000,000 m, and the omission of I and O from every alphabet involved.
 */

// --------------------------------------------------------------------------- alphabets

/**
 * I and O are absent from every MGRS alphabet, because in handwriting and on a poor display they
 * are the digits 1 and 0. Writing `A-Z` anywhere in this file is therefore a bug, not a shortcut.
 */
const LATITUDE_BANDS = 'CDEFGHJKLMNPQRSTUVWX';

/** 100 km column letters, in the three sets that rotate with the zone number. */
const COLUMN_SETS = ['ABCDEFGH', 'JKLMNPQR', 'STUVWXYZ'] as const;

/** 100 km row letters. Twenty of them, so the sequence repeats every 2,000,000 m of northing. */
const ROW_LETTERS = 'ABCDEFGHJKLMNPQRSTUV';

/**
 * The lowest northing each latitude band can contain, in metres.
 *
 * Needed because the twenty row letters repeat every 2,000,000 m while the world is 10,000,000 m
 * tall: the letters alone cannot say which repetition a reference belongs to. The band letter
 * resolves it. Without this table a grid in the Alps decodes to a plausible-looking position
 * 2,000 km further south, which is the kind of error that reads as a typo rather than a defect.
 */
const BAND_MIN_NORTHING: Record<string, number> = {
  C: 1_100_000, D: 2_000_000, E: 2_800_000, F: 3_700_000, G: 4_600_000,
  H: 5_500_000, J: 6_400_000, K: 7_300_000, L: 8_200_000, M: 9_100_000,
  N: 0, P: 800_000, Q: 1_700_000, R: 2_600_000, S: 3_500_000,
  T: 4_400_000, U: 5_300_000, V: 6_200_000, W: 7_000_000, X: 7_900_000,
};

const ROW_CYCLE_METRES = 2_000_000;
const SQUARE_METRES = 100_000;

export interface MgrsParts {
  zone: number;
  band: string;
  /** The two-letter 100 km square, e.g. "TK". */
  square: string;
  /** Metres east within the 100 km square, 0–99999. */
  easting: number;
  /** Metres north within the 100 km square, 0–99999. */
  northing: number;
  /** Digits per axis in the reference as written: 5 is one metre, 3 is 100 m. */
  digits: number;
}

// --------------------------------------------------------------------------- zones

/**
 * UTM zone for a position, including the exceptions the standard carves out.
 *
 * Zone 32 is widened over southern Norway and four zones are widened over Svalbard, so that each
 * landmass falls in one zone instead of being split down the middle. None of this matters in the
 * Alps; it is here because a grid library that silently disagrees with every other grid library
 * north of 56° is worse than useless, and the exceptions are five lines.
 */
export function utmZone(longitude: number, latitude: number): number {
  if (latitude >= 56 && latitude < 64 && longitude >= 3 && longitude < 12) return 32;
  if (latitude >= 72 && latitude < 84) {
    if (longitude >= 0 && longitude < 9) return 31;
    if (longitude >= 9 && longitude < 21) return 33;
    if (longitude >= 21 && longitude < 33) return 35;
    if (longitude >= 33 && longitude < 42) return 37;
  }
  return Math.floor((longitude + 180) / 6) + 1;
}

/**
 * The latitude band letter, or null outside the grid's coverage.
 *
 * MGRS stops at 84°N and 80°S; the poles use UPS, a different system entirely. Returning null
 * rather than clamping is deliberate — a reference that claims to be MGRS at the pole is a lie,
 * and an empty readout is an honest one.
 */
export function latitudeBand(latitude: number): string | null {
  if (latitude < -80 || latitude > 84) return null;
  // Band X runs 72°–84°, twelve degrees rather than eight, so the last index is clamped.
  const index = Math.min(Math.floor((latitude + 80) / 8), LATITUDE_BANDS.length - 1);
  return LATITUDE_BANDS[index];
}

/** The proj4 definition for a zone, registered on first use. */
function utmDefinition(zone: number, northern: boolean): string {
  const code = `MGRS:UTM${zone}${northern ? 'N' : 'S'}`;
  if (!proj4.defs(code)) {
    proj4.defs(code, `+proj=utm +zone=${zone} ${northern ? '' : '+south'} +datum=WGS84 +units=m +no_defs`);
  }
  return code;
}

// --------------------------------------------------------------------------- encoding

/**
 * A position as an MGRS reference, or null where MGRS does not reach.
 *
 * `digits` is per axis: 5 names a one-metre square, 4 a ten-metre square, 3 a hundred-metre
 * square. It truncates rather than rounds, because a grid reference names the square a point is
 * *in* — rounding would move a position into its neighbour, and the whole point of a grid is that
 * the square containing something does not change depending on how you asked.
 */
export function toMgrs(longitude: number, latitude: number, digits = 5): string | null {
  const band = latitudeBand(latitude);
  if (band === null) return null;
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null;

  const zone = utmZone(longitude, latitude);
  const code = utmDefinition(zone, latitude >= 0);
  const [easting, northing] = proj4('EPSG:4326', code, [longitude, latitude]) as [number, number];
  if (!Number.isFinite(easting) || !Number.isFinite(northing)) return null;

  const columnIndex = Math.floor(easting / SQUARE_METRES) - 1;
  const columns = COLUMN_SETS[(zone - 1) % 3];
  if (columnIndex < 0 || columnIndex >= columns.length) return null;

  // Even zones start their row letters five places along. Without the offset, adjacent zones
  // share 100 km square names, and a reference becomes ambiguous the moment it crosses one.
  const rowIndex = (Math.floor(northing / SQUARE_METRES) + (zone % 2 === 0 ? 5 : 0))
    % ROW_LETTERS.length;

  const width = Math.max(1, Math.min(5, Math.round(digits)));
  const scale = 10 ** (5 - width);
  const east = String(Math.floor((easting % SQUARE_METRES) / scale)).padStart(width, '0');
  const north = String(Math.floor((northing % SQUARE_METRES) / scale)).padStart(width, '0');

  return `${zone}${band} ${columns[columnIndex]}${ROW_LETTERS[rowIndex]} ${east} ${north}`;
}

// --------------------------------------------------------------------------- decoding

const MGRS_PATTERN = /^(\d{1,2})\s*([C-HJ-NP-X])\s*([A-HJ-NP-Z])([A-HJ-NP-Z])\s*(\d+)\s*$/;

/** Splits an MGRS reference into its parts. Null if it is not one. */
export function parseMgrs(text: string): MgrsParts | null {
  const cleaned = (text || '').toUpperCase().replace(/[\s,]+/g, ' ').trim();
  // The numeric tail may be written as one run or split across the axes; either way the digits
  // are what matter, so whitespace inside it is removed before matching.
  const compact = cleaned.replace(/(\d)\s+(?=\d)/g, '$1');
  const match = MGRS_PATTERN.exec(compact);
  if (!match) return null;

  const [, zoneText, band, columnLetter, rowLetter, digitsText] = match;
  const zone = Number(zoneText);
  if (zone < 1 || zone > 60) return null;
  if (digitsText.length % 2 !== 0 || digitsText.length > 10) return null;

  const digits = digitsText.length / 2;
  if (digits < 1) return null;

  const columns = COLUMN_SETS[(zone - 1) % 3];
  if (!columns.includes(columnLetter)) return null;
  if (!ROW_LETTERS.includes(rowLetter)) return null;

  // A reference names a square; its position is that square's south-west corner plus the offset.
  const scale = 10 ** (5 - digits);
  return {
    zone,
    band,
    square: `${columnLetter}${rowLetter}`,
    easting: Number(digitsText.slice(0, digits)) * scale,
    northing: Number(digitsText.slice(digits)) * scale,
    digits,
  };
}

/**
 * An MGRS reference as a position, taken at the centre of the square it names.
 *
 * The centre rather than the corner, because a four-figure reference names a 1 km square and
 * flying the camera to its south-west corner puts the thing being looked for off to one side.
 */
export function fromMgrs(text: string): { longitude: number; latitude: number } | null {
  const parts = parseMgrs(text);
  if (!parts) return null;

  const columns = COLUMN_SETS[(parts.zone - 1) % 3];
  const columnIndex = columns.indexOf(parts.square[0]);
  const rowIndex = ROW_LETTERS.indexOf(parts.square[1]);

  const easting = (columnIndex + 1) * SQUARE_METRES + parts.easting;

  let northing = ((rowIndex - (parts.zone % 2 === 0 ? 5 : 0)) + ROW_LETTERS.length)
    % ROW_LETTERS.length * SQUARE_METRES + parts.northing;
  // Row letters repeat every 2,000,000 m. The band says which repetition this one is, and
  // stepping up until the northing is inside the band is what disambiguates it.
  const minimum = BAND_MIN_NORTHING[parts.band] ?? 0;
  while (northing < minimum) northing += ROW_CYCLE_METRES;

  const half = SQUARE_METRES / 10 ** parts.digits / 2;
  const northern = parts.band >= 'N';
  const code = utmDefinition(parts.zone, northern);
  const [longitude, latitude] = proj4(
    code, 'EPSG:4326', [easting + half, northing + half],
  ) as [number, number];

  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null;
  // A reference whose letters and band contradict each other decodes to a real-looking position
  // in the wrong band. Checking the result against the band it claimed is what catches that.
  if (latitudeBand(latitude) !== parts.band) return null;

  return { longitude, latitude };
}

// --------------------------------------------------------------------------- GARS

/**
 * GARS: the Global Area Reference System.
 *
 * A far coarser grid than MGRS — 30, 15 and 5 minute cells — and unlike MGRS it is continuous
 * across the whole globe with no zones or bands. That makes it the usual way to name an area for
 * air coordination, where "somewhere in this 5-minute box" is the intended precision.
 */

/** Twenty-four letters. I and O are omitted here too, for the same reason. */
const GARS_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

/** The three nested cell sizes, in degrees: 30, 15 and 5 minutes. */
const GARS_CELL_DEGREES = 0.5;
const GARS_QUADRANT_DEGREES = GARS_CELL_DEGREES / 2;
const GARS_KEY_DEGREES = GARS_CELL_DEGREES / 6;

/**
 * A position as a GARS reference — `006AG39`, 5-minute precision.
 *
 * Everything below works in degrees rather than in fractions of a cell. The first version of this
 * mixed the two — a 0–1 fraction divided by a size in degrees — and the arithmetic happened to be
 * dimensionally plausible, so it produced a reference of the right shape that named the wrong
 * keypad square. It agreed with itself on decode, too, which is why it needed an independent
 * check to find at all.
 */
export function toGars(longitude: number, latitude: number): string | null {
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null;
  if (latitude < -90 || latitude > 90) return null;

  const lon = ((longitude + 180) % 360 + 360) % 360;
  const lat = Math.min(latitude + 90, 180 - 1e-9);

  const column = Math.floor(lon / GARS_CELL_DEGREES) + 1;
  const row = Math.floor(lat / GARS_CELL_DEGREES);

  // Degrees east and north of the 30-minute cell's south-west corner.
  const east = lon - Math.floor(lon / GARS_CELL_DEGREES) * GARS_CELL_DEGREES;
  const north = lat - Math.floor(lat / GARS_CELL_DEGREES) * GARS_CELL_DEGREES;

  // Quadrants are numbered from the north-west: 1 NW, 2 NE, 3 SW, 4 SE.
  const northern = north >= GARS_QUADRANT_DEGREES;
  const eastern = east >= GARS_QUADRANT_DEGREES;
  const quadrant = (northern ? 0 : 2) + (eastern ? 2 : 1);

  const eastInQuadrant = east - (eastern ? GARS_QUADRANT_DEGREES : 0);
  const northInQuadrant = north - (northern ? GARS_QUADRANT_DEGREES : 0);

  // Keys are laid out like a telephone keypad: 1 at the top left, 9 at the bottom right. The
  // column counts up going east, the row counts *down* going north — which is the inversion that
  // makes this easy to get backwards.
  const keyColumn = Math.min(2, Math.floor(eastInQuadrant / GARS_KEY_DEGREES));
  const keyRow = 2 - Math.min(2, Math.floor(northInQuadrant / GARS_KEY_DEGREES));
  const key = keyRow * 3 + keyColumn + 1;

  return `${String(column).padStart(3, '0')}`
    + `${GARS_LETTERS[Math.floor(row / GARS_LETTERS.length)]}${GARS_LETTERS[row % GARS_LETTERS.length]}`
    + `${quadrant}${key}`;
}

const GARS_PATTERN = /^(\d{3})([A-HJ-NP-Z])([A-HJ-NP-Z])(?:([1-4])([1-9])?)?$/;

/** A GARS reference as the centre of the cell it names. */
export function fromGars(text: string): { longitude: number; latitude: number } | null {
  const match = GARS_PATTERN.exec((text || '').toUpperCase().replace(/\s+/g, ''));
  if (!match) return null;

  const [, columnText, first, second, quadrantText, keyText] = match;
  const column = Number(columnText);
  if (column < 1 || column > 720) return null;

  const firstIndex = GARS_LETTERS.indexOf(first);
  const secondIndex = GARS_LETTERS.indexOf(second);
  const row = firstIndex * GARS_LETTERS.length + secondIndex;
  if (row > 359) return null;

  let west = (column - 1) * GARS_CELL_DEGREES - 180;
  let south = row * GARS_CELL_DEGREES - 90;
  let size = GARS_CELL_DEGREES;

  if (quadrantText) {
    const quadrant = Number(quadrantText);
    size = GARS_QUADRANT_DEGREES;
    if (quadrant === 2 || quadrant === 4) west += size;
    if (quadrant === 1 || quadrant === 2) south += size;

    if (keyText) {
      const key = Number(keyText) - 1;
      size = GARS_KEY_DEGREES;
      west += (key % 3) * size;
      // Key 1 is the *top* left, so the row index counts down from the north edge.
      south += (2 - Math.floor(key / 3)) * size;
    }
  }

  return { longitude: west + size / 2, latitude: south + size / 2 };
}
