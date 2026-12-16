import proj4 from 'proj4';
import { toGars, toMgrs } from './mgrs';

proj4.defs('EPSG:3857', '+proj=merc +a=6378137 +b=6378137 +lat_ts=0.0 +lon_0=0.0 +x_0=0.0 +y_0=0 +k=1.0 +units=m +nadgrids=@null +wktext +no_defs');

export function toDms(value: number, axis: 'lat' | 'lon'): string {
  const absolute = Math.abs(value);
  const degrees = Math.floor(absolute);
  const minutesFloat = (absolute - degrees) * 60;
  const minutes = Math.floor(minutesFloat);
  const seconds = (minutesFloat - minutes) * 60;
  const hemisphere = axis === 'lat' ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'W';
  return `${degrees}° ${minutes}' ${seconds.toFixed(2)}\" ${hemisphere}`;
}

export function wgs84ToWebMercator(longitude: number, latitude: number): [number, number] {
  return proj4('EPSG:4326', 'EPSG:3857', [longitude, latitude]) as [number, number];
}

export function webMercatorToWgs84(x: number, y: number): [number, number] {
  return proj4('EPSG:3857', 'EPSG:4326', [x, y]) as [number, number];
}

export function utmEpsg(longitude: number, latitude: number): string {
  const zone = Math.floor((longitude + 180) / 6) + 1;
  return `EPSG:${latitude >= 0 ? 32600 + zone : 32700 + zone}`;
}

export function defineUtm(longitude: number, latitude: number): string {
  const zone = Math.floor((longitude + 180) / 6) + 1;
  const code = utmEpsg(longitude, latitude);
  proj4.defs(code, `+proj=utm +zone=${zone} ${latitude < 0 ? '+south' : ''} +datum=WGS84 +units=m +no_defs`);
  return code;
}

export function wgs84ToUtm(longitude: number, latitude: number): { easting: number; northing: number; epsg: string } {
  const epsg = defineUtm(longitude, latitude);
  const [easting, northing] = proj4('EPSG:4326', epsg, [longitude, latitude]) as [number, number];
  return { easting, northing, epsg };
}

/**
 * The display formats an operator can choose between.
 *
 * Stored in the workspace, so this list only ever grows — an older saved workspace carrying
 * "UTM" has to keep meaning UTM.
 */
export const COORDINATE_SYSTEMS = ['WGS84', 'DMS', 'MGRS', 'GARS', 'UTM', 'WebMercator'] as const;
export type CoordinateSystem = typeof COORDINATE_SYSTEMS[number];

/** What each format is for, shown where one is chosen. */
export const COORDINATE_SYSTEM_NOTES: Record<CoordinateSystem, string> = {
  WGS84: 'Decimal degrees, latitude first — the order the search box reads back.',
  DMS: 'Degrees, minutes and seconds. What charts and radio logs use.',
  MGRS: 'Military grid reference. Names a square, not a point — the usual notation on a map sheet.',
  GARS: 'Global Area Reference System. 30, 15 and 5 minute cells, used to name an area.',
  UTM: 'Universal Transverse Mercator. Metres east and north within a zone.',
  WebMercator: 'The projection web maps are drawn in. Metres, and distorted away from the equator.',
};

/**
 * One position in whichever notation is selected. The single formatter.
 *
 * The status strip, the coordinate tools and the search box all show the operator's chosen format,
 * and a second copy of this switch is how two of them end up disagreeing about what "UTM" means
 * after someone fixes a rounding complaint in one of them.
 */
export function formatCoordinate(
  longitude: number | null | undefined,
  latitude: number | null | undefined,
  system: CoordinateSystem | string,
): string {
  if (longitude == null || latitude == null
    || !Number.isFinite(longitude) || !Number.isFinite(latitude)) return '—';

  switch (system) {
    case 'DMS':
      return `${toDms(latitude, 'lat')}  ${toDms(longitude, 'lon')}`;
    case 'MGRS':
      // Null above 84°N or below 80°S, where MGRS simply does not reach. Falling back to decimal
      // degrees is honest; printing a reference the grid does not define would not be.
      return toMgrs(longitude, latitude) ?? `${latitude.toFixed(5)}, ${longitude.toFixed(5)} (outside MGRS)`;
    case 'GARS':
      return toGars(longitude, latitude) ?? '—';
    case 'UTM': {
      const utm = wgs84ToUtm(longitude, latitude);
      return `${utm.epsg} E ${utm.easting.toFixed(1)} N ${utm.northing.toFixed(1)}`;
    }
    case 'WebMercator': {
      const [x, y] = wgs84ToWebMercator(longitude, latitude);
      return `X ${x.toFixed(1)}  Y ${y.toFixed(1)}`;
    }
    default:
      /*
       * Latitude first.
       *
       * This used to print longitude first, and the status strip was the only place it showed —
       * so nothing contradicted it. Now the same position is printed by the search box, the
       * coordinate tools and the Properties panel, all of which say "lat, lon", and `parseCoordinate`
       * *reads* latitude first. That made a copy-and-paste round trip silently wrong: the strip
       * offered "7.658600, 45.976300" for the Matterhorn, and pasting it back put the camera in
       * the Horn of Africa, because both values are legal latitudes and nothing could tell they were
       * swapped. One order has to win, and it has to be the one the input accepts.
       */
      return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
  }
}
