import * as Cesium from 'cesium';
import { ON_GROUND } from '@/cesium/markers';
import type { PickInfo, Tool, ToolContext } from './ToolController';

type EditKind = 'polyline' | 'polygon' | 'rectangle' | 'ellipse' | 'point';

const HANDLE_PREFIX = '__edit__';

/**
 * Interactive geometry editor for workstation-created entities.
 *
 * - drag a vertex handle to move it
 * - Shift+click inserts a vertex on the nearest segment
 * - right-click a handle deletes that vertex
 * - Alt+drag the feature moves the whole geometry
 * - rectangle corners and circle/ellipse centre/radius are editable
 *
 * While a drag is **in progress**, the target's geometry properties are swapped for
 * `CallbackProperty` instances that read a single mutable position array. Dragging then mutates one
 * array slot and nothing else — no entity is added or removed mid-drag. The implementation before
 * that rewrote the geometry as a `ConstantProperty` and destroyed and recreated every vertex
 * handle on each pointer move, including the handle under the cursor.
 *
 * **Only in progress, though.** A `CallbackProperty` marked non-constant makes Cesium treat the
 * geometry as dynamic and rebuild its primitive *every frame*, for as long as the property is
 * bound — not only while something is moving. Binding it for the whole edit session therefore cost
 * a full geometry rebuild per frame for as long as the session was open, which on a rectangle
 * draped on terrain with a photograph for a texture is enough to make the whole application feel
 * broken. That was the "it goes sluggish and never recovers" report. The binding now lasts exactly
 * as long as the pointer is down.
 */
export class EditManager implements Tool {
  readonly modes = ['edit'] as const;

  private context: ToolContext | null = null;
  private target: Cesium.Entity | null = null;
  private kind: EditKind | null = null;

  /** Live geometry. Mutated in place during drags; read by CallbackProperty every frame. */
  private positions: Cesium.Cartesian3[] = [];
  private handles: Cesium.Entity[] = [];

  private draggingIndex: number | null = null;
  private dragWhole = false;
  private lastDragPosition: Cesium.Cartesian3 | null = null;

  /** semiMinor / semiMajor at the moment editing began, so resizing preserves the shape. */
  private ellipseRatio = 1;
  /** Geometry as it was when editing started, used to build the undo command. */
  private positionsAtEnable: Cesium.Cartesian3[] = [];

  constructor(private viewer: Cesium.Viewer) {}

  attach(context: ToolContext) {
    this.context = context;
  }

  // ------------------------------------------------------------------ lifecycle

  /** Called after an edit session commits, so the change can be undone. */
  onCommit?: (entity: Cesium.Entity, before: Cesium.Cartesian3[], after: Cesium.Cartesian3[]) => void;

  enable(entity: Cesium.Entity) {
    this.disable();

    const kind = EditManager.classify(entity);
    if (!kind) return;

    const now = Cesium.JulianDate.now();
    this.target = entity;
    this.kind = kind;
    this.positions = this.readPositions(entity, kind, now);
    // Snapshot for undo; compared against the committed geometry when editing ends.
    this.positionsAtEnable = this.positions.map(p => Cesium.Cartesian3.clone(p, new Cesium.Cartesian3()));
    if (!this.positions.length) {
      this.target = null;
      this.kind = null;
      return;
    }

    if (kind === 'ellipse') {
      const major = Number(entity.ellipse?.semiMajorAxis?.getValue(now) ?? 1);
      const minor = Number(entity.ellipse?.semiMinorAxis?.getValue(now) ?? major);
      this.ellipseRatio = major > 0 ? Math.max(0.05, Math.min(1, minor / major)) : 1;
    }

    this.rebuildHandles();
    this.context?.requestMode('edit', 'Drag vertices. Shift+click inserts, right-click deletes, Alt+drag moves.');
  }

  disable() {
    const target = this.target;
    const before = this.positionsAtEnable;

    if (target) this.commitGeometry();

    for (const handle of this.handles) this.viewer.entities.remove(handle);
    this.handles = [];

    // Report the net change so it can be pushed onto the undo stack as a single command,
    // rather than one entry per dragged pixel.
    if (target && before.length) {
      const after = this.positions.map(p => Cesium.Cartesian3.clone(p, new Cesium.Cartesian3()));
      const moved = after.length !== before.length
        || after.some((p, i) => !Cesium.Cartesian3.equalsEpsilon(p, before[i], 0, 0.001));
      if (moved) this.onCommit?.(target, before, after);
    }

    this.target = null;
    this.kind = null;
    this.positions = [];
    this.positionsAtEnable = [];
    this.draggingIndex = null;
    this.dragWhole = false;
    this.lastDragPosition = null;
    this.context?.setCameraEnabled(true);
  }

  /** Rewrites geometry directly, used by undo/redo. */
  applyPositions(entity: Cesium.Entity, positions: Cesium.Cartesian3[]) {
    const wasEditing = this.target?.id === entity.id;
    if (wasEditing) this.disable();

    const kind = EditManager.classify(entity);
    if (!kind) return;
    const previousTarget = this.target;
    this.target = entity;
    this.kind = kind;
    this.positions = positions.map(p => Cesium.Cartesian3.clone(p, new Cesium.Cartesian3()));
    if (kind === 'ellipse') {
      const now = Cesium.JulianDate.now();
      const major = Number(entity.ellipse?.semiMajorAxis?.getValue(now) ?? 1);
      const minor = Number(entity.ellipse?.semiMinorAxis?.getValue(now) ?? major);
      this.ellipseRatio = major > 0 ? Math.max(0.05, Math.min(1, minor / major)) : 1;
    }
    this.commitGeometry();
    this.target = previousTarget;
    this.kind = previousTarget ? EditManager.classify(previousTarget) : null;
  }

  isEditing(id: string) {
    return this.target?.id === id;
  }

  /** What is being edited, so the map can say so. Null when no session is open. */
  get editing(): Cesium.Entity | null {
    return this.target;
  }

  // ------------------------------------------------------------------ Tool interface

  deactivate() {
    this.disable();
  }

  onEscape() {
    if (!this.target) return false;
    this.disable();
    this.context?.requestMode('navigate');
    return true;
  }

  onLeftDown(pick: PickInfo) {
    if (!this.target) return;
    const entity = pick.entity();

    const index = EditManager.handleIndex(entity);
    if (index !== null) {
      this.draggingIndex = index;
      this.bindLiveGeometry();
      this.context?.setCameraEnabled(false);
      return;
    }

    // Dragging the shape itself moves the whole feature. This used to require holding Alt,
    // which nobody discovers; plain dragging is what people try first.
    if (entity && entity.id === this.target.id) {
      this.beginWholeDrag(pick);
    }
  }

  onAltLeftDown(pick: PickInfo) {
    // Retained because Alt+drag was the documented gesture.
    if (!this.target) return;
    if (pick.entity()?.id !== this.target.id) return;
    this.beginWholeDrag(pick);
  }

  private beginWholeDrag(pick: PickInfo) {
    this.dragWhole = true;
    this.lastDragPosition = pick.groundPosition() ?? null;
    this.bindLiveGeometry();
    this.context?.setCameraEnabled(false);
  }

  onMouseMove(pick: PickInfo) {
    // Bail before touching the pick accessors. This guard is the reason the editor no longer
    // costs a depth-buffer readback on every pointer move for the lifetime of the application.
    if (!this.target) return;
    if (this.draggingIndex === null && !this.dragWhole) return;

    // Deliberately the terrain-only pick: a full scene pick would return the dragged handle
    // itself, which sits directly under the cursor, and the handle would appear stuck.
    const position = pick.groundPosition();
    if (!position) return;

    if (this.draggingIndex !== null) {
      Cesium.Cartesian3.clone(position, this.positions[this.draggingIndex]);
      return;
    }

    if (this.lastDragPosition) {
      const delta = Cesium.Cartesian3.subtract(position, this.lastDragPosition, new Cesium.Cartesian3());
      for (const current of this.positions) Cesium.Cartesian3.add(current, delta, current);
      this.lastDragPosition = Cesium.Cartesian3.clone(position, this.lastDragPosition);
    }
  }

  onLeftUp() {
    if (this.draggingIndex === null && !this.dragWhole) return;
    this.draggingIndex = null;
    this.dragWhole = false;
    this.lastDragPosition = null;
    // Frozen the instant the pointer comes up, so the scene goes back to a static primitive and
    // the frame rate recovers between drags rather than at the end of the session.
    this.commitGeometry();
    this.context?.setCameraEnabled(true);
  }

  onRightClick(pick: PickInfo) {
    if (!this.target) return;
    const index = EditManager.handleIndex(pick.entity());
    if (index === null) return;
    this.deleteVertex(index);
  }

  onShiftLeftClick(pick: PickInfo) {
    if (!this.target) return;
    const position = pick.groundPosition();
    if (position) this.insertVertex(position);
  }

  // ------------------------------------------------------------------ geometry binding

  private static classify(entity: Cesium.Entity): EditKind | null {
    if (entity.polyline) return 'polyline';
    if (entity.polygon) return 'polygon';
    if (entity.rectangle) return 'rectangle';
    if (entity.ellipse && entity.position) return 'ellipse';
    if (entity.position) return 'point';
    return null;
  }

  private static handleIndex(entity: Cesium.Entity | undefined): number | null {
    const id = entity?.id;
    if (typeof id !== 'string' || !id.startsWith(HANDLE_PREFIX)) return null;
    const index = Number(id.split(':').at(-1));
    return Number.isInteger(index) ? index : null;
  }

  private readPositions(entity: Cesium.Entity, kind: EditKind, now: Cesium.JulianDate): Cesium.Cartesian3[] {
    const clone = (positions: readonly Cesium.Cartesian3[]) =>
      positions.map(position => Cesium.Cartesian3.clone(position, new Cesium.Cartesian3()));

    if (kind === 'polyline') return clone(entity.polyline?.positions?.getValue(now) ?? []);

    if (kind === 'polygon') {
      const hierarchy = entity.polygon?.hierarchy?.getValue(now) as Cesium.PolygonHierarchy | undefined;
      return clone(hierarchy?.positions ?? []);
    }

    if (kind === 'rectangle') {
      const rectangle = entity.rectangle?.coordinates?.getValue(now);
      if (!rectangle) return [];
      return [
        Cesium.Cartesian3.fromRadians(rectangle.west, rectangle.south),
        Cesium.Cartesian3.fromRadians(rectangle.east, rectangle.north),
      ];
    }

    const centre = entity.position?.getValue(now);
    if (!centre) return [];

    if (kind === 'point') return [Cesium.Cartesian3.clone(centre, new Cesium.Cartesian3())];

    // Ellipse: represent the radius as a second draggable point due east of the centre.
    const major = Number(entity.ellipse?.semiMajorAxis?.getValue(now) ?? 1000);
    const frame = Cesium.Transforms.eastNorthUpToFixedFrame(centre);
    const radiusPoint = Cesium.Matrix4.multiplyByPoint(frame, new Cesium.Cartesian3(major, 0, 0), new Cesium.Cartesian3());
    return [Cesium.Cartesian3.clone(centre, new Cesium.Cartesian3()), radiusPoint];
  }

  private rectangleFromPositions(): Cesium.Rectangle | undefined {
    if (this.positions.length < 2) return undefined;
    return Cesium.Rectangle.fromCartographicArray(
      this.positions.map(position => Cesium.Cartographic.fromCartesian(position)),
    );
  }

  private ellipseRadius(): number {
    if (this.positions.length < 2) return 1;
    return Math.max(1, Cesium.Cartesian3.distance(this.positions[0], this.positions[1]));
  }

  /** Points the target's geometry at the live position array for the duration of the edit. */
  private bindLiveGeometry() {
    const entity = this.target;
    if (!entity) return;

    switch (this.kind) {
      case 'polyline':
        entity.polyline!.positions = new Cesium.CallbackProperty(() => this.positions, false);
        break;
      case 'polygon':
        entity.polygon!.hierarchy = new Cesium.CallbackProperty(
          () => new Cesium.PolygonHierarchy(this.positions), false,
        );
        break;
      case 'rectangle':
        entity.rectangle!.coordinates = new Cesium.CallbackProperty(() => this.rectangleFromPositions(), false);
        break;
      case 'ellipse':
        entity.position = new Cesium.CallbackPositionProperty(() => this.positions[0], false);
        entity.ellipse!.semiMajorAxis = new Cesium.CallbackProperty(() => this.ellipseRadius(), false);
        entity.ellipse!.semiMinorAxis = new Cesium.CallbackProperty(() => this.ellipseRadius() * this.ellipseRatio, false);
        break;
      case 'point':
        entity.position = new Cesium.CallbackPositionProperty(() => this.positions[0], false);
        break;
    }
  }

  /**
   * Freezes the edited geometry back into constant properties.
   *
   * Leaving CallbackProperty in place would keep the entity tied to this manager's array and
   * would not survive serialisation, so every edit session ends by writing plain values.
   */
  private commitGeometry() {
    const entity = this.target;
    if (!entity) return;
    const positions = this.positions.map(position => Cesium.Cartesian3.clone(position, new Cesium.Cartesian3()));

    switch (this.kind) {
      case 'polyline':
        entity.polyline!.positions = new Cesium.ConstantProperty(positions);
        break;
      case 'polygon':
        entity.polygon!.hierarchy = new Cesium.ConstantProperty(new Cesium.PolygonHierarchy(positions));
        break;
      case 'rectangle': {
        const rectangle = this.rectangleFromPositions();
        if (rectangle) entity.rectangle!.coordinates = new Cesium.ConstantProperty(rectangle);
        break;
      }
      case 'ellipse': {
        const radius = this.ellipseRadius();
        entity.position = new Cesium.ConstantPositionProperty(positions[0]);
        entity.ellipse!.semiMajorAxis = new Cesium.ConstantProperty(radius);
        entity.ellipse!.semiMinorAxis = new Cesium.ConstantProperty(radius * this.ellipseRatio);
        break;
      }
      case 'point':
        entity.position = new Cesium.ConstantPositionProperty(positions[0]);
        break;
    }
  }

  // ------------------------------------------------------------------ handles

  /** Handles are only rebuilt when the vertex count changes, never during a drag. */
  private rebuildHandles() {
    for (const handle of this.handles) this.viewer.entities.remove(handle);
    this.handles = [];
    if (!this.target) return;

    const isEllipse = this.kind === 'ellipse';
    this.positions.forEach((_, index) => {
      this.handles.push(this.viewer.entities.add({
        id: `${HANDLE_PREFIX}:${this.target!.id}:${index}`,
        position: new Cesium.CallbackPositionProperty(() => this.positions[index], false),
        point: {
          pixelSize: 11,
          color: isEllipse && index === 0 ? Cesium.Color.YELLOW : Cesium.Color.ORANGE,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          // The shapes themselves are draped on the terrain, so the handles must be too or they
          // sit at ellipsoid height and slide away from their vertex as the camera tilts.
          ...ON_GROUND,
        },
        properties: { kind: 'editHandle', index },
      }));
    });
  }

  private insertVertex(position: Cesium.Cartesian3) {
    if (this.kind !== 'polyline' && this.kind !== 'polygon') return;
    if (this.positions.length < 2) return;

    // Insert on whichever segment the click is closest to.
    let bestIndex = 1;
    let bestDistance = Number.POSITIVE_INFINITY;
    const segmentCount = this.kind === 'polygon' ? this.positions.length : this.positions.length - 1;

    for (let i = 0; i < segmentCount; i++) {
      const a = this.positions[i];
      const b = this.positions[(i + 1) % this.positions.length];
      const ab = Cesium.Cartesian3.subtract(b, a, new Cesium.Cartesian3());
      const ap = Cesium.Cartesian3.subtract(position, a, new Cesium.Cartesian3());
      const t = Math.max(0, Math.min(1,
        Cesium.Cartesian3.dot(ap, ab) / Math.max(Cesium.Cartesian3.magnitudeSquared(ab), 1),
      ));
      const projected = Cesium.Cartesian3.add(
        a, Cesium.Cartesian3.multiplyByScalar(ab, t, new Cesium.Cartesian3()), new Cesium.Cartesian3(),
      );
      const distance = Cesium.Cartesian3.distance(position, projected);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = i + 1;
      }
    }

    this.positions.splice(bestIndex, 0, Cesium.Cartesian3.clone(position, new Cesium.Cartesian3()));
    this.commitGeometry();
    this.rebuildHandles();
  }

  private deleteVertex(index: number) {
    if (this.kind !== 'polyline' && this.kind !== 'polygon') return;
    const minimum = this.kind === 'polygon' ? 3 : 2;
    if (this.positions.length <= minimum) return;
    this.positions.splice(index, 1);
    // Committed here as well: outside a drag nothing is bound to the live array, so the shape
    // would otherwise keep the vertex it no longer has until the next drag.
    this.commitGeometry();
    this.rebuildHandles();
  }

  destroy() {
    this.disable();
  }
}
