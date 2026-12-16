import * as Cesium from 'cesium';
import { newId } from '@/utils/ids';

/**
 * Drapes a picture on the ground.
 *
 * The thing this is actually for is a scanned map sheet, a screenshot of somebody else's product,
 * or a photograph of a whiteboard — material that exists on paper or in an email and has no
 * georeferencing at all. An operator who can put it roughly over the right ground and trace from
 * it has got what they needed; asking them for corner coordinates first has not.
 *
 * **It is a `rectangle` entity, on purpose.** Two consequences, both good:
 *
 * The existing `EditManager` already knows how to drag a rectangle's corners, so placing the image
 * needed no new interaction code at all — it is the same handles as every other drawn shape, with
 * the same undo behaviour.
 *
 * And a rectangle with `stRotation` covers the real case honestly. A true four-corner rubber-sheet
 * is a projective warp and needs a custom shader; what a rectangle plus texture rotation gives you
 * is a *rotatable image inside a north-aligned extent*, which is exactly right for a map sheet at
 * an angle and visibly not a general quadrilateral. Pretending otherwise would produce a picture
 * that looked placed and was wrong by an amount nobody could see.
 *
 * Nothing here touches the network. The image is read as a data URL from a file the operator
 * chooses, which is the only way it could work in an air-gapped install anyway.
 */

/** Marks the entity as ours, and keeps it out of selection, undo and the saved workspace. */
const PREFIX = '__overlay:';

/** How large the image starts, as a fraction of the visible extent. */
const INITIAL_EXTENT_FRACTION = 0.5;

export interface ImageOverlay {
  id: string;
  name: string;
  opacity: number;
  /** Radians. Rotates the picture inside its extent, for a sheet that is not north-up. */
  rotation: number;
  visible: boolean;
}

export class ImageOverlayManager {
  private overlays = new Map<string, ImageOverlay>();

  constructor(private viewer: Cesium.Viewer) {}

  /**
   * Adds an image over the middle of the current view.
   *
   * Placed where the operator is already looking rather than at a fixed extent: they opened this
   * because of the ground in front of them, and an image that lands in the Atlantic reads as the
   * import having failed.
   */
  add(name: string, dataUrl: string): ImageOverlay | null {
    const view = this.viewer.camera.computeViewRectangle(this.viewer.scene.globe.ellipsoid);
    if (!view) return null;

    const width = (view.east - view.west) * INITIAL_EXTENT_FRACTION;
    const height = (view.north - view.south) * INITIAL_EXTENT_FRACTION;
    const centreLon = (view.east + view.west) / 2;
    const centreLat = (view.north + view.south) / 2;

    const overlay: ImageOverlay = {
      id: newId('overlay'),
      name,
      opacity: 0.75,
      rotation: 0,
      visible: true,
    };

    this.viewer.entities.add({
      id: `${PREFIX}${overlay.id}`,
      name: overlay.name,
      rectangle: {
        coordinates: new Cesium.Rectangle(
          centreLon - width / 2, centreLat - height / 2,
          centreLon + width / 2, centreLat + height / 2,
        ),
        material: new Cesium.ImageMaterialProperty({
          image: dataUrl,
          transparent: true,
          color: Cesium.Color.WHITE.withAlpha(overlay.opacity),
        }),
        // Draped over the terrain rather than floating at ellipsoid height, so it stays put when
        // the camera is tilted instead of sliding across the hill it is meant to be covering.
        classificationType: Cesium.ClassificationType.TERRAIN,
      },
      /*
        A kind of its own, and `drawMode` kept so the editor's rectangle path still applies.
        It used to claim `kind: 'drawing'` to borrow the editing flow — but the editor classifies
        by *geometry*, not by kind, so that bought nothing and cost three things:

          - `PersistenceManager` saved it as an ordinary rectangle. Save a workspace with an image
            on it, reload, and the picture came back as a plain cyan box.
          - `WatchAreaManager` offered it as an area of interest. A photograph is not ground you
            are watching.
          - `scenarioContext` sent it to the language model as a drawn shape.
      */
      properties: { kind: 'imageOverlay', drawMode: 'rectangle', overlay: overlay.id },
    });

    this.overlays.set(overlay.id, overlay);
    return overlay;
  }

  /** The Cesium entity for an overlay, if it is still there. */
  entity(id: string): Cesium.Entity | undefined {
    return this.viewer.entities.getById(`${PREFIX}${id}`);
  }

  setOpacity(id: string, opacity: number) {
    const overlay = this.overlays.get(id);
    const entity = this.entity(id);
    if (!overlay || !entity?.rectangle) return;

    const material = entity.rectangle.material as Cesium.ImageMaterialProperty;
    // The alpha lives on the material's *colour*, not on the image. Setting it anywhere else has
    // no effect and looks like the slider is broken.
    material.color = new Cesium.ConstantProperty(Cesium.Color.WHITE.withAlpha(opacity));
    overlay.opacity = opacity;
  }

  setRotation(id: string, radians: number) {
    const overlay = this.overlays.get(id);
    const entity = this.entity(id);
    if (!overlay || !entity?.rectangle) return;

    entity.rectangle.stRotation = new Cesium.ConstantProperty(radians);
    overlay.rotation = radians;
  }

  setVisible(id: string, visible: boolean) {
    const overlay = this.overlays.get(id);
    const entity = this.entity(id);
    if (!overlay || !entity) return;
    entity.show = visible;
    overlay.visible = visible;
  }

  /** Moves the camera to the overlay, so a misplaced one can be found again. */
  zoomTo(id: string) {
    const entity = this.entity(id);
    // Not awaited: an interrupted camera flight never settles, and nothing is sequenced after it.
    if (entity) void this.viewer.zoomTo(entity).catch(() => undefined);
  }

  remove(id: string) {
    this.viewer.entities.removeById(`${PREFIX}${id}`);
    this.overlays.delete(id);
  }

  list(): ImageOverlay[] {
    // Filtered, not pruned. Deleting an overlay on the map is undoable — the entity object itself
    // is the undo record and comes straight back — so forgetting its name, opacity and rotation
    // here would make Ctrl+Z restore a picture the panel no longer knows about.
    return [...this.overlays.values()].filter(overlay => this.entity(overlay.id));
  }

  destroy() {
    for (const id of [...this.overlays.keys()]) this.remove(id);
  }
}

/**
 * Reads a chosen file as a data URL.
 *
 * A data URL rather than an object URL because the image has to survive the entity being rebuilt,
 * and an object URL is revoked with the page. Large images make a large string; that is the price
 * of an install with no file server, and a scanned A3 sheet is a few megabytes.
 */
export function readImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}
