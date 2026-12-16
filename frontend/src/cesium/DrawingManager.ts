import * as Cesium from 'cesium';
import { newId } from '@/utils/ids';
import type { ToolMode } from '@/types/domain';
import type { PickInfo, Tool, ToolContext } from './ToolController';

export type DrawMode = 'point' | 'multipoint' | 'polyline' | 'route' | 'polygon' | 'rectangle' | 'circle' | 'ellipse';

export interface DrawResult {
  id: string;
  mode: DrawMode;
  entity: Cesium.Entity;
  positions: Cesium.Cartesian3[];
}

/**
 * Stable id for the in-progress preview entity.
 *
 * Cesium keeps a removed entity's GroundPrimitive alive for a short while after the entity leaves
 * the collection, and that orphan still answers `scene.pick`. Naming the preview lets selection
 * recognise and ignore it instead of selecting a ghost.
 */
export const PREVIEW_ENTITY_ID = '__draw_preview__';

const HINTS: Record<DrawMode, string> = {
  point: 'Click to place a point.',
  multipoint: 'Click to add points. Right-click to finish.',
  polyline: 'Click to add vertices. Right-click to finish.',
  route: 'Click to add route legs. Right-click to finish.',
  polygon: 'Click to add vertices. Right-click to close the polygon.',
  rectangle: 'Click two opposite corners.',
  circle: 'Click the centre, then a point on the radius.',
  ellipse: 'Click the centre, then a point on the major axis.',
};

/**
 * Creates map geometry from canvas input.
 *
 * The in-progress preview is a single entity whose geometry is backed by `CallbackProperty`
 * reading a mutable position array. Previously the preview entity was removed and re-added on
 * every pointer move, forcing Cesium to tear down and rebuild the underlying primitive each
 * frame — the source of the rubber-banding jitter while drawing.
 */
export class DrawingManager implements Tool {
  readonly modes = ['draw', 'measure'] as const;

  private context: ToolContext | null = null;
  private drawMode: DrawMode | null = null;
  private onComplete?: (result: DrawResult) => void;

  /** Committed vertices. Mutated in place; the preview reads it every frame. */
  private points: Cesium.Cartesian3[] = [];
  /** Cursor position, appended to the preview but not yet committed. */
  private hover: Cesium.Cartesian3 | null = null;
  private preview: Cesium.Entity | null = null;

  /** Notified when a drawing completes, so it can be recorded on the shared undo stack. */
  onCreate?: (entity: Cesium.Entity, extras: Cesium.Entity[]) => void;

  constructor(private viewer: Cesium.Viewer) {}

  attach(context: ToolContext) {
    this.context = context;
  }

  /**
   * Begins a drawing operation and switches the canvas into the given mode.
   *
   * `canvasMode` lets measurement reuse the same geometry capture while showing up as its own
   * mode in the toolbar and status bar.
   */
  start(mode: DrawMode, onComplete?: (result: DrawResult) => void, canvasMode: ToolMode = 'draw') {
    this.cancel();
    this.drawMode = mode;
    this.onComplete = onComplete;
    this.createPreview(mode);
    this.context?.requestMode(canvasMode, HINTS[mode]);
  }

  /** True while a shape is being drawn. */
  get isDrawing() { return this.drawMode !== null; }

  /** Committed vertices plus the cursor, for live measurement readouts. */
  currentPositions(): Cesium.Cartesian3[] {
    return this.previewPositions();
  }

  /** Discards any in-progress geometry without leaving draw mode. */
  cancel() {
    this.drawMode = null;
    this.onComplete = undefined;
    this.points = [];
    this.hover = null;
    if (this.preview) {
      this.viewer.entities.remove(this.preview);
      this.preview = null;
    }
  }

  /** Kept for callers that want to leave drawing entirely. */
  stop() {
    this.cancel();
    this.context?.requestMode('navigate');
  }

  // ------------------------------------------------------------------ Tool interface

  deactivate() {
    this.cancel();
  }

  onEscape() {
    if (!this.drawMode) return false;
    this.cancel();
    this.context?.requestMode('navigate');
    return true;
  }

  onLeftClick(pick: PickInfo) {
    if (!this.drawMode) return;
    const position = pick.scenePosition();
    if (!position) return;

    this.points.push(Cesium.Cartesian3.clone(position, new Cesium.Cartesian3()));

    if (this.drawMode === 'point') return this.finish();
    if (this.isTwoClickShape(this.drawMode) && this.points.length === 2) return this.finish();
  }

  onMouseMove(pick: PickInfo) {
    if (!this.drawMode || !this.points.length) return;
    const position = pick.groundPosition();
    if (!position) return;
    // Mutating the hover point is enough; CallbackProperty picks it up on the next frame.
    this.hover = Cesium.Cartesian3.clone(position, this.hover ?? new Cesium.Cartesian3());
  }

  onRightClick() {
    if (!this.drawMode) return;
    const minimum = this.drawMode === 'polygon' ? 3 : 2;
    if (this.points.length >= minimum) this.finish();
  }

  /**
   * Double-click finishes the shape.
   *
   * ToolController synthesises clicks from press/release, so both halves of the double-click
   * have already contributed their vertices by the time this runs — it only needs to close
   * the shape.
   */
  onDoubleClick() {
    this.onRightClick();
  }

  // ------------------------------------------------------------------ preview

  private isTwoClickShape(mode: DrawMode) {
    return mode === 'rectangle' || mode === 'circle' || mode === 'ellipse';
  }

  /** Positions the preview should currently display: committed vertices plus the cursor. */
  private previewPositions(): Cesium.Cartesian3[] {
    return this.hover ? [...this.points, this.hover] : [...this.points];
  }

  private previewRectangle(): Cesium.Rectangle | undefined {
    const positions = this.previewPositions();
    if (positions.length < 2) return undefined;
    return Cesium.Rectangle.fromCartographicArray(
      positions.slice(0, 2).map(position => Cesium.Cartographic.fromCartesian(position)),
    );
  }

  private previewRadius(): number {
    const positions = this.previewPositions();
    if (positions.length < 2) return 0;
    return Math.max(1, Cesium.Cartesian3.distance(positions[0], positions[1]));
  }

  /**
   * Creates the preview entity once per drawing operation.
   *
   * `false` as the second CallbackProperty argument marks the value as non-constant, so Cesium
   * re-reads it each frame without us touching the entity collection.
   */
  private createPreview(mode: DrawMode) {
    const outline = Cesium.Color.CYAN;
    const fill = Cesium.Color.CYAN.withAlpha(0.18);

    if (mode === 'point') return; // Completes on the first click; nothing to preview.

    if (mode === 'polyline' || mode === 'route' || mode === 'multipoint') {
      this.preview = this.viewer.entities.add({
        id: PREVIEW_ENTITY_ID,
        polyline: {
          positions: new Cesium.CallbackProperty(() => {
            const positions = this.previewPositions();
            return positions.length >= 2 ? positions : undefined;
          }, false),
          width: 2,
          material: outline,
          clampToGround: true,
        },
      });
      return;
    }

    if (mode === 'polygon') {
      this.preview = this.viewer.entities.add({
        id: PREVIEW_ENTITY_ID,
        polygon: {
          hierarchy: new Cesium.CallbackProperty(() => {
            const positions = this.previewPositions();
            return positions.length >= 3 ? new Cesium.PolygonHierarchy(positions) : undefined;
          }, false),
          material: fill,
          outline: true,
          outlineColor: outline,
        },
        polyline: {
          positions: new Cesium.CallbackProperty(() => {
            const positions = this.previewPositions();
            return positions.length >= 2 ? positions : undefined;
          }, false),
          width: 2,
          material: outline,
          clampToGround: true,
        },
      });
      return;
    }

    if (mode === 'rectangle') {
      this.preview = this.viewer.entities.add({
        id: PREVIEW_ENTITY_ID,
        rectangle: {
          coordinates: new Cesium.CallbackProperty(() => this.previewRectangle(), false),
          material: fill,
          outline: true,
          outlineColor: outline,
        },
      });
      return;
    }

    // circle / ellipse
    this.preview = this.viewer.entities.add({
      id: PREVIEW_ENTITY_ID,
      position: new Cesium.CallbackPositionProperty(() => this.points[0], false),
      ellipse: {
        semiMajorAxis: new Cesium.CallbackProperty(() => this.previewRadius() || undefined, false),
        semiMinorAxis: new Cesium.CallbackProperty(() => {
          const radius = this.previewRadius();
          if (!radius) return undefined;
          return mode === 'circle' ? radius : radius * 0.6;
        }, false),
        material: fill,
        outline: true,
        outlineColor: outline,
      },
    });
  }

  // ------------------------------------------------------------------ completion

  private finish() {
    const mode = this.drawMode;
    const onComplete = this.onComplete;
    if (!mode) return;

    const positions = [...this.points];
    const id = newId('drawing');
    const extras: Cesium.Entity[] = [];
    const outline = Cesium.Color.CYAN;

    // Tear the preview down before adding the final geometry so the two never overlap.
    this.cancel();

    let entity: Cesium.Entity;

    if (mode === 'point') {
      entity = this.viewer.entities.add({
        id,
        position: positions[0],
        point: {
          pixelSize: 10, color: outline, outlineColor: Cesium.Color.WHITE, outlineWidth: 2,
          heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
        },
      });
    } else if (mode === 'multipoint') {
      entity = this.viewer.entities.add({
        id,
        polyline: { positions, width: 1, material: Cesium.Color.TRANSPARENT },
      });
      // Satellite point entities are recorded on the undo record so undo removes them too.
      positions.forEach((position, index) => {
        extras.push(this.viewer.entities.add({
          id: `${id}-${index}`,
          position,
          point: { pixelSize: 8, color: outline, heightReference: Cesium.HeightReference.CLAMP_TO_GROUND },
          properties: { kind: 'drawingVertex', parentId: id },
        }));
      });
    } else if (mode === 'polyline' || mode === 'route') {
      entity = this.viewer.entities.add({
        id,
        polyline: { positions, width: mode === 'route' ? 4 : 3, material: outline, clampToGround: true },
      });
    } else if (mode === 'polygon') {
      entity = this.viewer.entities.add({
        id,
        polygon: {
          hierarchy: new Cesium.PolygonHierarchy(positions),
          material: Cesium.Color.CYAN.withAlpha(0.28),
          outline: true,
          outlineColor: outline,
        },
      });
    } else if (mode === 'rectangle') {
      const cartographics = positions.map(position => Cesium.Cartographic.fromCartesian(position));
      entity = this.viewer.entities.add({
        id,
        rectangle: {
          coordinates: Cesium.Rectangle.fromCartographicArray(cartographics),
          material: Cesium.Color.CYAN.withAlpha(0.25),
          outline: true,
          outlineColor: outline,
        },
      });
    } else {
      const radius = Math.max(1, Cesium.Cartesian3.distance(positions[0], positions[1]));
      entity = this.viewer.entities.add({
        id,
        position: positions[0],
        ellipse: {
          semiMajorAxis: radius,
          semiMinorAxis: mode === 'circle' ? radius : radius * 0.6,
          material: Cesium.Color.CYAN.withAlpha(0.25),
          outline: true,
          outlineColor: outline,
        },
      });
    }

    entity.properties = new Cesium.PropertyBag({ kind: 'drawing', drawMode: mode });
    this.onCreate?.(entity, extras);

    this.context?.requestMode('navigate');
    onComplete?.({ id, mode, entity, positions });
  }

  destroy() {
    this.cancel();
  }
}
