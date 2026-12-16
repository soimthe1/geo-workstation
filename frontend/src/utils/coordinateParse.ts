import proj4 from 'proj4';
import { fromGars, fromMgrs } from './mgrs';

/**
 * Reads a position out of whatever the operator typed.
 *
 * People arrive at this box holding a coordinate in whichever notation the thing that gave it to
 * them used: a grid off a map sheet, a decimal pair out of a spreadsheet, degrees and minutes off
 * a radio log, a UTM easting and northing from a survey. Asking them to convert it first is
 * asking them to make an arithmetic mistake, so all five are accepted and the format that matched
 * is reported back — seeing "read as MGRS" is how you notice when it guessed wrong.
 *
 * Nothing here is approximate. If a string is not unambiguously a position, this returns null and
 * the caller treats the text as a place name instead.
 */

export type CoordinateFormat = 'MGRS' | 'GARS' | 'UTM' | 'DMS' | 'Decimal';

export interface ParsedCoordinate {
  longitude: number;
  latitude: number;
  /** Which notation matched, so the interface can say how the text was read. */
  format: CoordinateFormat;
  /** The input tidied up — what to show as a confirmation. */
  normalised: string;
}

const HEMISPHERE = /[NSEW]/i;

function valid(longitude: number, latitude: number): boolean {
  return Number.isFinite(longitude) && Number.isFinite(latitude)
    && latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;
}

// --------------------------------------------------------------------------- degrees

interface Component {
  value: number;
  /** N/S/E/W where the text said so, otherwise null and the position decides. */
  hemisphere: string | null;
  /** How many numbers the component was written with: 1 decimal, 2 or 3 sexagesimal. */
  pieces: number;
}

function parseComponent(text: string): Component | null {
  const letter = text.match(HEMISPHERE);
  const numbers = text.match(/-?\d+(?:\.\d+)?/g);
  if (!numbers || numbers.length === 0 || numbers.length > 3) return null;

  const [degrees, minutes = '0', seconds = '0'] = numbers.map(Number);
  if (Number(minutes) >= 60 || Number(seconds) >= 60) return null;

  const magnitude = Math.abs(degrees) + Number(minutes) / 60 + Number(seconds) / 3600;
  const negative = degrees < 0 || /[SW]/i.test(letter?.[0] ?? '');
  return {
    value: negative ? -magnitude : magnitude,
    hemisphere: letter ? letter[0].toUpperCase() : null,
    pieces: numbers.length,
  };
}

/**
 * Splits "24°30'N 54°22'E" into its two halves.
 *
 * A comma is the clearest separator and is tried first. Failing that, two hemisphere letters mark
 * the boundary — before the second one when they lead each half (`N24 E054`), after the first
 * when they trail it (`24N 54E`). Only when there is neither does it fall back to splitting an
 * even run of numbers down the middle.
 */
function splitPair(text: string): [string, string] | null {
  const trimmed = text.trim();

  const comma = trimmed.split(/\s*[,;]\s*/);
  if (comma.length === 2 && comma.every(part => /\d/.test(part))) {
    return [comma[0], comma[1]];
  }

  const letters = [...trimmed.matchAll(/[NSEW]/gi)];
  if (letters.length === 2) {
    const firstDigit = trimmed.search(/\d/);
    const leading = letters[0].index! < firstDigit;
    const cut = leading ? letters[1].index! : letters[0].index! + 1;
    return [trimmed.slice(0, cut), trimmed.slice(cut)];
  }

  const numbers = [...trimmed.matchAll(/-?\d+(?:\.\d+)?/g)];
  if (numbers.length >= 2 && numbers.length % 2 === 0) {
    const cut = numbers[numbers.length / 2].index!;
    return [trimmed.slice(0, cut), trimmed.slice(cut)];
  }

  return null;
}

function parseDegrees(text: string): ParsedCoordinate | null {
  const halves = splitPair(text);
  if (!halves) return null;

  const first = parseComponent(halves[0]);
  const second = parseComponent(halves[1]);
  if (!first || !second) return null;

  let latitude: number;
  let longitude: number;

  if (first.hemisphere && second.hemisphere) {
    // The letters say which is which, so the written order does not matter.
    const isLatitudeFirst = /[NS]/.test(first.hemisphere);
    if (isLatitudeFirst === /[NS]/.test(second.hemisphere)) return null;  // both the same axis
    latitude = isLatitudeFirst ? first.value : second.value;
    longitude = isLatitudeFirst ? second.value : first.value;
  } else {
    // Latitude first is the near-universal convention and what the geocoder console uses, so it
    // is the default. A first value outside ±90 cannot be a latitude, though, so that one case is
    // swapped rather than rejected — pasting "7.659, 45.976" is a common enough slip.
    const swap = Math.abs(first.value) > 90 && Math.abs(second.value) <= 90;
    latitude = swap ? second.value : first.value;
    longitude = swap ? first.value : second.value;
  }

  if (!valid(longitude, latitude)) return null;

  // A hemisphere letter alone does not make it sexagesimal — "N24 E054" is decimal degrees that
  // happens to name its hemispheres, and reporting it as DMS would misdescribe what was read.
  const sexagesimal = first.pieces > 1 || second.pieces > 1;
  return {
    longitude,
    latitude,
    format: sexagesimal ? 'DMS' : 'Decimal',
    normalised: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`,
  };
}

// --------------------------------------------------------------------------- UTM

const UTM_PATTERN = /^(\d{1,2})\s*([A-HJ-NP-Z])\s+(\d{1,7}(?:\.\d+)?)\s*m?E?\s*[,\s]\s*(\d{1,8}(?:\.\d+)?)\s*m?N?$/i;

/**
 * The notation this application's own status strip and coordinate tools print.
 *
 * `EPSG:32640 E 375666.6 N 2661252.1` — a CRS code rather than a zone letter. It is also what
 * every GIS tool in the building writes, so a position pasted from QGIS or a shapefile's metadata
 * arrives in this shape. 326xx is WGS84 UTM north, 327xx is south; the last two digits are the
 * zone.
 *
 * This branch exists because of a round-trip test: the application was displaying UTM in a form
 * it could not read back, so copying its own readout into the search box silently found nothing.
 */
const EPSG_UTM_PATTERN =
  /^EPSG:\s*32([67])(\d{2})\s+E?\s*(\d{1,7}(?:\.\d+)?)\s*m?E?\s*[,\s]\s*N?\s*(\d{1,8}(?:\.\d+)?)\s*m?N?$/i;

function parseEpsgUtm(text: string): ParsedCoordinate | null {
  const match = EPSG_UTM_PATTERN.exec(text.trim().replace(/\s+/g, ' '));
  if (!match) return null;

  const northern = match[1] === '6';
  const zone = Number(match[2]);
  if (zone < 1 || zone > 60) return null;

  const code = `PARSE:UTM${zone}${northern ? 'N' : 'S'}`;
  if (!proj4.defs(code)) {
    proj4.defs(code, `+proj=utm +zone=${zone} ${northern ? '' : '+south'} +datum=WGS84 +units=m +no_defs`);
  }

  const [longitude, latitude] = proj4(
    code, 'EPSG:4326', [Number(match[3]), Number(match[4])],
  ) as [number, number];
  if (!valid(longitude, latitude)) return null;

  return {
    longitude,
    latitude,
    format: 'UTM',
    normalised: `EPSG:32${match[1]}${match[2]} E ${match[3]} N ${match[4]}`,
  };
}

function parseUtm(text: string): ParsedCoordinate | null {
  const match = UTM_PATTERN.exec(text.trim().replace(/\s+/g, ' '));
  if (!match) return null;

  const zone = Number(match[1]);
  if (zone < 1 || zone > 60) return null;

  const letter = match[2].toUpperCase();
  // A UTM reference carries either a hemisphere (N/S) or an MGRS latitude band. Bands from N
  // upwards are northern, which also makes a bare "N" northern and a bare "S" southern — the two
  // conventions agree, so one test serves both.
  const northern = letter >= 'N';

  const code = `PARSE:UTM${zone}${northern ? 'N' : 'S'}`;
  if (!proj4.defs(code)) {
    proj4.defs(code, `+proj=utm +zone=${zone} ${northern ? '' : '+south'} +datum=WGS84 +units=m +no_defs`);
  }

  const [longitude, latitude] = proj4(
    code, 'EPSG:4326', [Number(match[3]), Number(match[4])],
  ) as [number, number];
  if (!valid(longitude, latitude)) return null;

  return {
    longitude,
    latitude,
    format: 'UTM',
    normalised: `${zone}${letter} ${match[3]}E ${match[4]}N`,
  };
}

// --------------------------------------------------------------------------- entry point

/**
 * A position, or null if the text is not one.
 *
 * Order matters. MGRS and GARS are tried first because they are unambiguous — nothing else looks
 * like `39R TK 12345 67890` — and the looser degree formats last, so a grid reference is never
 * mistaken for a pair of numbers with letters attached.
 */
export function parseCoordinate(text: string): ParsedCoordinate | null {
  const input = (text || '').trim();
  if (!input || !/\d/.test(input)) return null;

  const mgrs = fromMgrs(input);
  if (mgrs && valid(mgrs.longitude, mgrs.latitude)) {
    return { ...mgrs, format: 'MGRS', normalised: input.toUpperCase().replace(/\s+/g, ' ') };
  }

  // GARS is only attempted on something shaped exactly like one. Left looser, a five-figure
  // number with a stray letter would resolve to a cell in the middle of an ocean.
  if (/^\d{3}\s*[A-HJ-NP-Z]{2}\s*[1-4]?[1-9]?$/i.test(input)) {
    const gars = fromGars(input);
    if (gars && valid(gars.longitude, gars.latitude)) {
      return { ...gars, format: 'GARS', normalised: input.toUpperCase().replace(/\s+/g, '') };
    }
  }

  return parseEpsgUtm(input) ?? parseUtm(input) ?? parseDegrees(input);
}
