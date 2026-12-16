import * as Cesium from 'cesium';
import { ON_GROUND } from '@/cesium/markers';
import type { GeocodePlace } from '@/types/domain';

/**
 * The pin dropped on a place that was searched for.
 *
 * Deliberately *not* a feature. Flying the camera somewhere and leaving nothing behind makes a
 * search feel like it missed — at planning zoom a town is a patch of identical fields, and there
 * is no way to tell whether the map moved to the right patch. But a search result is also not a
 * thing the operator drew: it should not appear in the layer tree, should not enter the undo
 * stack, and should not be saved with the workspace.
 *
 * So there is exactly one of these at a time, under a fixed id, and the next search replaces it.
 * The operator keeps what they want by drawing on it or building a symbol there.
 */

/** Fixed so a second search replaces the first rather than littering the globe. */
export const PLACE_MARKER_ID = '__place_result__';

/** How high to sit above a result when it has no extent of its own, by how significant it is.
 *
 * The index reports significance as `rank_address`: roughly 4 for a country, 16 for a district,
 * 26 for a street, 30 for a shop. Flying to a fixed altitude for all of them means a country
 * fills a pixel or a laundry fills the screen, and in both cases the operator cannot tell whether
 * the search worked.
 */
export function altitudeForRank(rank: number | null | undefined): number {
  if (rank == null) return 12_000;
  if (rank <= 8) return 900_000;
  if (rank <= 12) return 220_000;
  if (rank <= 16) return 60_000;
  if (rank <= 20) return 18_000;
  if (rank <= 26) return 4_000;
  return 1_800;
}

/** Removes the marker, if there is one. */
export function clearPlaceMarker(viewer: Cesium.Viewer | undefined | null) {
  viewer?.entities.removeById(PLACE_MARKER_ID);
}

/** Drops the marker on a place, replacing any previous one. */
export function showPlaceMarker(viewer: Cesium.Viewer, place: GeocodePlace) {
  clearPlaceMarker(viewer);
  viewer.entities.add({
    id: PLACE_MARKER_ID,
    // Ground-clamped, like every other marker in this application. A pin at ellipsoid height
    // slides across the terrain as soon as the camera is tilted, which reads as the search having
    // landed somewhere slightly different each time you look at it.
    position: Cesium.Cartesian3.fromDegrees(place.longitude, place.latitude, 0),
    point: {
      pixelSize: 11,
      color: Cesium.Color.fromCssColorString('#2f9df4'),
      outlineColor: Cesium.Color.WHITE,
      outlineWidth: 2,
      ...ON_GROUND,
    },
    label: {
      text: place.name,
      font: 'bold 13px sans-serif',
      fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 4,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString('#0b1723').withAlpha(0.85),
      pixelOffset: new Cesium.Cartesian2(0, -18),
      ...ON_GROUND,
    },
    // The `__` prefix is what `SelectionManager.isSelectable` uses to mean "not a feature", so
    // this cannot be clicked, deleted through the undo stack, or saved with the workspace.
    properties: { kind: 'placeResult', placeId: place.id, source: 'geocoder' },
  });
}

/**
 * Moves the camera to a place and returns the flight.
 *
 * A record with an extent is framed by it; a single point is approached from an altitude matched
 * to how significant the place is. The flight is deliberately *not* awaited anywhere: a camera
 * flight that is interrupted leaves its promise pending forever, and sequencing anything after
 * one is how `ScenarioManager.load` silently stopped drawing waypoint markers.
 */
export function flyToPlace(viewer: Cesium.Viewer, place: GeocodePlace) {
  if (place.bbox && place.bbox.length === 4) {
    const [west, south, east, north] = place.bbox;
    return viewer.camera.flyTo({
      destination: Cesium.Rectangle.fromDegrees(west, south, east, north),
      duration: 1.2,
    });
  }
  return viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(
      place.longitude, place.latitude, altitudeForRank(place.rank),
    ),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(-60), roll: 0 },
    duration: 1.2,
  });
}
