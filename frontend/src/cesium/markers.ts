import * as Cesium from 'cesium';

/**
 * Shared options for anything that must sit on the ground and stay there.
 *
 * A point or label positioned with `Cartesian3.fromDegrees(lon, lat)` sits on the ellipsoid at
 * height 0, which with real terrain loaded is usually somewhere underneath the hill it is meant to
 * be marking. Looking straight down it appears roughly right; tilt or rotate the camera and it
 * slides across the ground by the parallax between its true altitude and the surface. Setting a
 * height reference makes Cesium clamp it to the terrain instead, so it stops moving.
 *
 * `disableDepthTestDistance` is kept alongside so the marker still draws over the terrain rather
 * than being buried by the hill it is standing on.
 */
export const ON_GROUND = {
  heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
  disableDepthTestDistance: Number.POSITIVE_INFINITY,
} as const;

/** As above, but for something a known height above the ground — a mast, an antenna, an eye. */
export const ABOVE_GROUND = {
  heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
  disableDepthTestDistance: Number.POSITIVE_INFINITY,
} as const;

/** A position for a ground-clamped marker. The height is supplied by the height reference. */
export function groundPosition(longitude: number, latitude: number) {
  return Cesium.Cartesian3.fromDegrees(longitude, latitude, 0);
}

/**
 * Ring of positions around a centre, for drawing a circle that drapes over terrain.
 *
 * An `ellipse` with `height: 0` floats at ellipsoid level and cuts through hills; an outlined
 * ground ellipse is not supported by Cesium at all. A polyline with `clampToGround` is, so range
 * rings are built as explicit geodesic circles.
 */
export function circlePositions(
  centre: { longitude: number; latitude: number },
  radiusMetres: number,
  segments = 180,
) {
  const positions: Cesium.Cartesian3[] = [];
  const origin = Cesium.Cartographic.fromDegrees(centre.longitude, centre.latitude);
  for (let i = 0; i <= segments; i++) {
    const bearing = (i / segments) * 2 * Math.PI;
    // Walk out along a great circle so the ring stays a true constant-distance ring.
    const angular = radiusMetres / 6_371_008.8;
    const latitude = Math.asin(
      Math.sin(origin.latitude) * Math.cos(angular)
      + Math.cos(origin.latitude) * Math.sin(angular) * Math.cos(bearing),
    );
    const longitude = origin.longitude + Math.atan2(
      Math.sin(bearing) * Math.sin(angular) * Math.cos(origin.latitude),
      Math.cos(angular) - Math.sin(origin.latitude) * Math.sin(latitude),
    );
    positions.push(Cesium.Cartesian3.fromRadians(longitude, latitude, 0));
  }
  return positions;
}

/**
 * Middle of a set of positions, on the surface.
 *
 * `BoundingSphere.fromPoints(...).center` is the centre of a sphere through those points, which
 * for anything larger than a few hundred metres is *inside* the Earth. A label placed there is
 * below the ground and drifts as the camera moves. Averaging in geographic space and letting the
 * height reference put it back on the surface is what is actually wanted.
 */
export function geographicCentroid(positions: Cesium.Cartesian3[]) {
  let longitude = 0;
  let latitude = 0;
  for (const position of positions) {
    const carto = Cesium.Cartographic.fromCartesian(position);
    longitude += carto.longitude;
    latitude += carto.latitude;
  }
  return Cesium.Cartesian3.fromRadians(longitude / positions.length, latitude / positions.length, 0);
}
