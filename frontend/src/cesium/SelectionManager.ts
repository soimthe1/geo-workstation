import * as Cesium from 'cesium';
import type { PickInfo, Tool } from './ToolController';

/** Colour applied to whatever is currently selected. */
const SELECTION_COLOR = Cesium.Color.fromCssColorString('#ffd54a');

/** Everything we overwrite when highlighting, so it can be restored exactly. */
interface StyleSnapshot {
  polylineMaterial?: Cesium.MaterialProperty;
  polylineWidth?: Cesium.Property;
  polygonMaterial?: Cesium.MaterialProperty;
  polygonOutlineColor?: Cesium.Property;
  polygonOutlineWidth?: Cesium.Property;
  rectangleMaterial?: Cesium.MaterialProperty;
  rectangleOutlineColor?: Cesium.Property;
  /** Only for a picture: its tint is changed instead of its material being thrown away. */
  rectangleImageColor?: Cesium.Property;
  ellipseMaterial?: Cesium.MaterialProperty;
  ellipseOutlineColor?: Cesium.Property;
  pointColor?: Cesium.Property;
  pointPixelSize?: Cesium.Property;
  pointOutlineColor?: Cesium.Property;
  billboardColor?: Cesium.Property;
  billboardScale?: Cesium.Property;
  modelSilhouetteColor?: Cesium.Property;
  modelSilhouetteSize?: Cesium.Property;
}

/** Radius of the ring drawn around a selected point-like feature, in metres. */
const MARKER_RADIUS = 30;

/**
 * Turns canvas clicks into feature selection, and makes the selection visible.
 *
 * Two problems this addresses. Clicking used to rely on a single `scene.pick`, which frequently
 * misses thin polylines and small points because it tests one pixel — so clicks appeared to do
 * nothing. And nothing on screen ever indicated what was selected.
 */
export class SelectionManager implements Tool {
  readonly modes = ['navigate', 'select', 'identify'] as const;

  private selectedId: string | null = null;
  private snapshot: StyleSnapshot | null = null;
  /** Ring drawn around whatever is selected, so point-like features read as selected too. */
  private marker: Cesium.Entity | null = null;

  /** Set while the selected point-like feature is being dragged to a new position. */
  private dragging: Cesium.Entity | null = null;
  private context: { setCameraEnabled(enabled: boolean): void } | null = null;
  /** Called when a drag finishes, so the owner can record it or persist the new position. */
  onMoved: ((entity: Cesium.Entity) => void) | null = null;

  constructor(private viewer: Cesium.Viewer, private onSelect: (entity: Cesium.Entity | null) => void) {}

  attach(context: { setCameraEnabled(enabled: boolean): void }) { this.context = context; }

  /**
   * Whether a feature is the kind that can simply be dragged: it has a position and no geometry.
   *
   * Tactical symbols, placed models and points are all "a thing at a place", so dragging them is
   * the obvious gesture. Lines and polygons are the editor's business, because moving them means
   * moving every vertex together and that belongs on the undo stack with the rest of the editing.
   */
  private static isDraggable(entity: Cesium.Entity | undefined): entity is Cesium.Entity {
    if (!entity?.position) return false;
    if (entity.polyline || entity.polygon || entity.rectangle || entity.ellipse) return false;
    return Boolean(entity.billboard || entity.model || entity.point);
  }

  onLeftDown(pick: PickInfo) {
    // Only an already-selected feature starts a drag. Otherwise every press on the globe would
    // fight with panning the camera, and a stray click would move something by accident.
    const entity = pick.entity();
    if (!entity || String(entity.id) !== this.selectedId) return;
    if (!SelectionManager.isDraggable(entity)) return;

    this.dragging = entity;
    this.context?.setCameraEnabled(false);
  }

  onMouseMove(pick: PickInfo) {
    if (!this.dragging) return;
    // The terrain pick, not the scene pick: a scene pick would return the dragged symbol itself,
    // which sits directly under the cursor, and it would appear stuck.
    const position = pick.groundPosition();
    if (!position) return;
    this.dragging.position = new Cesium.ConstantPositionProperty(position);
  }

  onLeftUp() {
    if (!this.dragging) return;
    const moved = this.dragging;
    this.dragging = null;
    this.context?.setCameraEnabled(true);
    this.onMoved?.(moved);
  }

  onLeftClick(pick: PickInfo) {
    const entity = this.pickSelectable(pick);
    this.select(entity ?? null);
  }

  /**
   * Picks with tolerance.
   *
   * `scene.pick` samples a single pixel, so hitting a 3px line requires pixel-perfect aim.
   * This widens the search to a small ring of offsets, which is what makes selection feel
   * reliable rather than fussy.
   */
  private pickSelectable(pick: PickInfo): Cesium.Entity | undefined {
    const scene = this.viewer.scene;
    const { x, y } = pick.screen;

    /**
     * Drill rather than pick.
     *
     * `scene.pick` returns only the topmost primitive. A discarded drawing preview keeps its
     * GroundPrimitive alive briefly after the entity is removed, and that ghost sits directly
     * over the shape the user just finished — so the shape could not be selected at all.
     * Drilling returns everything under the cursor so the first genuinely selectable entity wins.
     */
    const firstSelectableAt = (screen: Cesium.Cartesian2) => {
      const hits = scene.drillPick(screen, 8) as Array<{ id?: unknown }>;
      for (const hit of hits) {
        const candidate = hit?.id instanceof Cesium.Entity ? hit.id : undefined;
        if (this.isSelectable(candidate)) return candidate;
      }
      return undefined;
    };

    const direct = firstSelectableAt(pick.screen);
    if (direct) return direct;

    // Widen the search. A single pixel test makes thin polylines and small points feel
    // unclickable; a small ring of offsets is what makes selection feel reliable.
    for (const radius of [4, 8, 12]) {
      for (const [dx, dy] of [[radius, 0], [-radius, 0], [0, radius], [0, -radius],
                              [radius, radius], [-radius, -radius], [radius, -radius], [-radius, radius]]) {
        const candidate = firstSelectableAt(new Cesium.Cartesian2(x + dx, y + dy));
        if (candidate) return candidate;
      }
    }
    return undefined;
  }

  private isSelectable(entity: Cesium.Entity | undefined): entity is Cesium.Entity {
    if (!entity) return false;

    /*
      Editor handles, the graticule, range-and-bearing lines and the drawing preview are scene
      furniture, not features — the `__` prefix is what keeps them out of selection, undo and the
      saved workspace.

      An image overlay is the one thing wearing that prefix that the operator is *meant* to
      manipulate: it is a picture they dropped on the ground and now need to drag onto the right
      hills. It kept the prefix so it stays out of the workspace file, and the cost was that
      clicking it did nothing at all — the only way back to it was the Image overlays dialog, and
      nothing on screen said so. So it is named here as the deliberate exception.
    */
    const id = String(entity.id);
    if (id.startsWith('__') && !id.startsWith('__overlay:')) return false;

    // Reject orphans. Cesium keeps a removed entity's GroundPrimitive alive briefly after the
    // entity leaves the collection, and that ghost still answers scene.pick — so a polygon that
    // had just been drawn could not be selected, because its own discarded preview was on top.
    return this.viewer.entities.contains(entity);
  }

  /** Selects an entity, restoring the previous one's styling first. */
  select(entity: Cesium.Entity | null) {
    if (entity?.id === this.selectedId) return;
    this.restore();

    this.selectedId = entity ? String(entity.id) : null;
    if (entity) this.highlight(entity);

    this.viewer.selectedEntity = entity ?? undefined;
    this.onSelect(entity);
  }

  selectById(id: string | null) {
    const entity = id ? this.viewer.entities.getById(id) : undefined;
    this.select(entity ?? null);
  }

  get selectedEntityId() { return this.selectedId; }

  isHighlighted(id: string) { return this.selectedId === id; }

  /** Re-applies the highlight, e.g. after geometry is rebuilt by an edit. */
  refresh() {
    if (!this.selectedId) return;
    const entity = this.viewer.entities.getById(this.selectedId);
    if (!entity) {
      this.selectedId = null;
      this.snapshot = null;
      return;
    }
    this.restoreOn(entity);
    this.highlight(entity);
  }

  private highlight(entity: Cesium.Entity) {
    const snapshot: StyleSnapshot = {};
    const selected = new Cesium.ColorMaterialProperty(SELECTION_COLOR);
    const outline = new Cesium.ConstantProperty(SELECTION_COLOR);

    if (entity.polyline) {
      snapshot.polylineMaterial = entity.polyline.material;
      snapshot.polylineWidth = entity.polyline.width;
      entity.polyline.material = selected;
      const width = Number(entity.polyline.width?.getValue(Cesium.JulianDate.now()) ?? 3);
      entity.polyline.width = new Cesium.ConstantProperty(width + 2);
    }
    if (entity.polygon) {
      snapshot.polygonMaterial = entity.polygon.material;
      snapshot.polygonOutlineColor = entity.polygon.outlineColor;
      snapshot.polygonOutlineWidth = entity.polygon.outlineWidth;
      entity.polygon.material = new Cesium.ColorMaterialProperty(SELECTION_COLOR.withAlpha(0.35));
      entity.polygon.outlineColor = outline;
      entity.polygon.outlineWidth = new Cesium.ConstantProperty(3);
    }
    if (entity.rectangle) {
      const material = entity.rectangle.material;
      if (material instanceof Cesium.ImageMaterialProperty) {
        /*
          A picture is tinted, never painted over.

          Replacing the material with a flat colour is right for a drawn rectangle and catastrophic
          for an image overlay: the moment you select the photograph in order to place it, the
          photograph disappears and you are dragging a yellow box onto ground you can no longer
          see. `ImageMaterialProperty.color` multiplies the texture, so this reads as "selected"
          while leaving every feature of the image legible.
        */
        snapshot.rectangleImageColor = material.color;
        const current = material.color?.getValue(Cesium.JulianDate.now()) as Cesium.Color | undefined;
        // The existing alpha is kept, because opacity is how the operator checks the alignment
        // against the map underneath and selecting must not quietly change it.
        material.color = new Cesium.ConstantProperty(
          SELECTION_COLOR.withAlpha(current ? current.alpha : 1),
        );
      } else {
        snapshot.rectangleMaterial = material;
        snapshot.rectangleOutlineColor = entity.rectangle.outlineColor;
        entity.rectangle.material = new Cesium.ColorMaterialProperty(SELECTION_COLOR.withAlpha(0.35));
        entity.rectangle.outlineColor = outline;
      }
    }
    if (entity.ellipse) {
      snapshot.ellipseMaterial = entity.ellipse.material;
      snapshot.ellipseOutlineColor = entity.ellipse.outlineColor;
      entity.ellipse.material = new Cesium.ColorMaterialProperty(SELECTION_COLOR.withAlpha(0.35));
      entity.ellipse.outlineColor = outline;
    }
    if (entity.point) {
      snapshot.pointColor = entity.point.color;
      snapshot.pointPixelSize = entity.point.pixelSize;
      snapshot.pointOutlineColor = entity.point.outlineColor;
      entity.point.color = new Cesium.ConstantProperty(SELECTION_COLOR);
      const size = Number(entity.point.pixelSize?.getValue(Cesium.JulianDate.now()) ?? 10);
      entity.point.pixelSize = new Cesium.ConstantProperty(size + 4);
      entity.point.outlineColor = new Cesium.ConstantProperty(Cesium.Color.BLACK);
    }
    if (entity.billboard) {
      // Tactical symbols are billboards. Recolouring them would destroy the affiliation colour
      // that carries the symbol's meaning, so they are enlarged instead and the ring below does
      // the rest of the work.
      snapshot.billboardScale = entity.billboard.scale;
      const scale = Number(entity.billboard.scale?.getValue(Cesium.JulianDate.now()) ?? 1);
      entity.billboard.scale = new Cesium.ConstantProperty(scale * 1.25);
    }
    if (entity.model) {
      // Cesium can outline a glTF model directly, which is far clearer than tinting it.
      snapshot.modelSilhouetteColor = entity.model.silhouetteColor;
      snapshot.modelSilhouetteSize = entity.model.silhouetteSize;
      entity.model.silhouetteColor = new Cesium.ConstantProperty(SELECTION_COLOR);
      entity.model.silhouetteSize = new Cesium.ConstantProperty(3);
    }

    this.showMarker(entity);
    this.snapshot = snapshot;
  }

  /**
   * Draws a ring around the selected feature.
   *
   * Recolouring works for geometry but says nothing about a symbol, a placed model or a point,
   * which is why selection used to be invisible until the Properties tab was opened. A ring that
   * follows the feature is one indicator that works for every kind of thing on the globe.
   */
  private showMarker(entity: Cesium.Entity) {
    this.clearMarker();
    if (!entity.position) return;

    this.marker = this.viewer.entities.add({
      id: '__selection_marker__',
      position: new Cesium.CallbackPositionProperty(
        () => entity.position?.getValue(this.viewer.clock.currentTime), false),
      ellipse: {
        semiMajorAxis: MARKER_RADIUS,
        semiMinorAxis: MARKER_RADIUS,
        material: SELECTION_COLOR.withAlpha(0.25),
        outline: true,
        outlineColor: SELECTION_COLOR,
        outlineWidth: 2,
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      },
      label: {
        text: 'SELECTED',
        font: 'bold 10px sans-serif',
        fillColor: Cesium.Color.BLACK,
        showBackground: true,
        backgroundColor: SELECTION_COLOR,
        pixelOffset: new Cesium.Cartesian2(0, 26),
        heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
  }

  private clearMarker() {
    if (this.marker) this.viewer.entities.remove(this.marker);
    this.marker = null;
  }

  private restore() {
    this.clearMarker();
    if (!this.selectedId) return;
    const entity = this.viewer.entities.getById(this.selectedId);
    if (entity) this.restoreOn(entity);
    this.snapshot = null;
  }

  private restoreOn(entity: Cesium.Entity) {
    const snapshot = this.snapshot;
    if (!snapshot) return;
    if (entity.polyline) {
      if (snapshot.polylineMaterial) entity.polyline.material = snapshot.polylineMaterial;
      if (snapshot.polylineWidth) entity.polyline.width = snapshot.polylineWidth;
    }
    if (entity.polygon) {
      if (snapshot.polygonMaterial) entity.polygon.material = snapshot.polygonMaterial;
      if (snapshot.polygonOutlineColor) entity.polygon.outlineColor = snapshot.polygonOutlineColor;
      if (snapshot.polygonOutlineWidth) entity.polygon.outlineWidth = snapshot.polygonOutlineWidth;
    }
    if (entity.rectangle) {
      // An image overlay had its tint changed rather than its material replaced, so it is the tint
      // that has to go back. Restoring the material here would be a no-op and the picture would
      // stay yellow for the rest of the session.
      const material = entity.rectangle.material;
      if (snapshot.rectangleImageColor && material instanceof Cesium.ImageMaterialProperty) {
        material.color = snapshot.rectangleImageColor;
      }
      if (snapshot.rectangleMaterial) entity.rectangle.material = snapshot.rectangleMaterial;
      if (snapshot.rectangleOutlineColor) entity.rectangle.outlineColor = snapshot.rectangleOutlineColor;
    }
    if (entity.ellipse) {
      if (snapshot.ellipseMaterial) entity.ellipse.material = snapshot.ellipseMaterial;
      if (snapshot.ellipseOutlineColor) entity.ellipse.outlineColor = snapshot.ellipseOutlineColor;
    }
    if (entity.point) {
      if (snapshot.pointColor) entity.point.color = snapshot.pointColor;
      if (snapshot.pointPixelSize) entity.point.pixelSize = snapshot.pointPixelSize;
      if (snapshot.pointOutlineColor) entity.point.outlineColor = snapshot.pointOutlineColor;
    }
    if (entity.billboard && snapshot.billboardScale) {
      entity.billboard.scale = snapshot.billboardScale;
    }
    if (entity.model) {
      entity.model.silhouetteColor = snapshot.modelSilhouetteColor;
      entity.model.silhouetteSize = snapshot.modelSilhouetteSize;
    }
  }

  /** Drops the highlight without restoring, for entities that are being removed anyway. */
  forget(id: string) {
    if (this.selectedId !== id) return;
    this.clearMarker();
    this.selectedId = null;
    this.snapshot = null;
    this.viewer.selectedEntity = undefined;
    this.onSelect(null);
  }

  destroy() {
    this.restore();
    this.selectedId = null;
    this.viewer.selectedEntity = undefined;
  }
}
