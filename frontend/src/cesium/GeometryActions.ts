import * as Cesium from 'cesium';
import type { HistoryManager } from './HistoryManager';
import type { EditManager } from './EditManager';
import type { SelectionManager } from './SelectionManager';

/**
 * Delete and move operations for workstation-created geometry, recorded on the undo stack.
 *
 * The application previously had no way at all to delete a feature or move one without entering
 * edit mode and discovering an undocumented Alt+drag.
 */
export class GeometryActions {
  constructor(
    private viewer: Cesium.Viewer,
    private history: HistoryManager,
    private selection: SelectionManager,
    private editor: EditManager,
  ) {}

  /** Entities that belong to a drawing but are not the drawing itself (multipoint vertices). */
  private childrenOf(id: string): Cesium.Entity[] {
    const now = Cesium.JulianDate.now();
    return this.viewer.entities.values.filter(entity => {
      const parent = entity.properties?.parentId?.getValue(now);
      return parent === id;
    });
  }

  private describe(entity: Cesium.Entity) {
    const now = Cesium.JulianDate.now();
    const mode = entity.properties?.drawMode?.getValue(now);
    const kind = entity.properties?.kind?.getValue(now);
    return entity.name || (mode ? `${mode}` : kind || 'feature');
  }

  /** Removes an entity and everything that belongs to it. Undoable. */
  remove(id: string): boolean {
    const entity = this.viewer.entities.getById(id);
    if (!entity) return false;

    const children = this.childrenOf(id);
    const label = `Delete ${this.describe(entity)}`;

    // Cesium entities can be removed and re-added, so the objects themselves are the undo record.
    const apply = () => {
      if (this.editor.isEditing(id)) this.editor.disable();
      this.selection.forget(id);
      this.viewer.entities.remove(entity);
      for (const child of children) this.viewer.entities.remove(child);
    };
    const revert = () => {
      this.viewer.entities.add(entity);
      for (const child of children) this.viewer.entities.add(child);
    };

    apply();
    this.history.push({ label, undo: revert, redo: apply });
    return true;
  }

  /** Records a completed reshape/move so it can be undone as one step. */
  recordEdit(entity: Cesium.Entity, before: Cesium.Cartesian3[], after: Cesium.Cartesian3[]) {
    const label = `Edit ${this.describe(entity)}`;
    const snapshot = (positions: Cesium.Cartesian3[]) =>
      positions.map(p => Cesium.Cartesian3.clone(p, new Cesium.Cartesian3()));
    const from = snapshot(before);
    const to = snapshot(after);

    this.history.push({
      label,
      undo: () => { this.editor.applyPositions(entity, from); this.selection.refresh(); },
      redo: () => { this.editor.applyPositions(entity, to); this.selection.refresh(); },
    });
  }

  /** Records a newly drawn feature. */
  recordCreate(entity: Cesium.Entity, extras: Cesium.Entity[]) {
    const label = `Draw ${this.describe(entity)}`;
    this.history.push({
      label,
      undo: () => {
        this.selection.forget(String(entity.id));
        this.viewer.entities.remove(entity);
        for (const extra of extras) this.viewer.entities.remove(extra);
      },
      redo: () => {
        this.viewer.entities.add(entity);
        for (const extra of extras) this.viewer.entities.add(extra);
      },
    });
  }

  /** Records a placed 3D model. */
  recordPlacement(entity: Cesium.Entity) {
    this.recordCreate(entity, []);
  }
}
