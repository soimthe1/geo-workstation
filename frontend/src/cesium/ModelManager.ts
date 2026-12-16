import * as Cesium from 'cesium';
import type { ModelAsset } from '@/types/domain';

export interface ModelPlacement {
  id: string;
  modelId: string;
  longitude: number;
  latitude: number;
  /**
   * Metres above the ground, not above the ellipsoid.
   *
   * This distinction is the whole reason placed models used to float. Cesium heights are measured
   * from the WGS84 ellipsoid, which is not the ground anywhere in particular: on a low coast where
   * the geoid dips below it, a model placed at "height 0" hangs tens of metres in the air; in the
   * Alps, where mean sea level is ~50 m above it and Bern ~540 m above that, the same model is
   * buried. Measuring from the ground instead makes 0 mean "on the ground" everywhere on Earth.
   */
  altitude: number;
  heading: number;
  pitch: number;
  roll: number;
  scale: number;
  name?: string;
}

export class ModelManager {
  constructor(private viewer: Cesium.Viewer) {}

  place(asset: ModelAsset, placement: ModelPlacement) {
    const position = Cesium.Cartesian3.fromDegrees(
      placement.longitude, placement.latitude, placement.altitude);
    const hpr = new Cesium.HeadingPitchRoll(
      Cesium.Math.toRadians(placement.heading), Cesium.Math.toRadians(placement.pitch), Cesium.Math.toRadians(placement.roll),
    );
    const orientation = Cesium.Transforms.headingPitchRollQuaternion(position, hpr);
    return this.viewer.entities.add({
      id: placement.id,
      name: placement.name || asset.name,
      position,
      orientation,
      model: {
        uri: asset.file_url,
        scale: placement.scale,
        minimumPixelSize: 32,
        maximumScale: 500,
        runAnimations: true,
        // Anchored to the terrain, so `altitude` is a height above the ground rather than above
        // the ellipsoid. A model at 0 sits on the surface whatever the terrain does underneath it.
        heightReference: Cesium.HeightReference.RELATIVE_TO_GROUND,
      },
      properties: { kind: 'model', modelId: asset.id, placement },
    });
  }

  update(id: string, patch: Partial<ModelPlacement>) {
    const entity = this.viewer.entities.getById(id);
    if (!entity) return;
    const current = entity.properties?.placement?.getValue(Cesium.JulianDate.now()) as ModelPlacement | undefined;
    if (!current) return;
    const next = { ...current, ...patch };
    const position = Cesium.Cartesian3.fromDegrees(next.longitude, next.latitude, next.altitude);
    entity.position = new Cesium.ConstantPositionProperty(position);
    entity.orientation = new Cesium.ConstantProperty(Cesium.Transforms.headingPitchRollQuaternion(position, new Cesium.HeadingPitchRoll(
      Cesium.Math.toRadians(next.heading), Cesium.Math.toRadians(next.pitch), Cesium.Math.toRadians(next.roll),
    )));
    if (entity.model) entity.model.scale = new Cesium.ConstantProperty(next.scale);
    entity.properties!.placement = new Cesium.ConstantProperty(next);
  }

  remove(id: string) { return this.viewer.entities.removeById(id); }
}
