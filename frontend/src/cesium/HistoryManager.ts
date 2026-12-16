/**
 * Unified undo/redo for every map edit.
 *
 * Previously only drawing *creation* was undoable: moving a vertex, moving a whole feature or
 * deleting something could not be taken back. Each action now records a command that knows how to
 * reverse and reapply itself, so one stack covers create, delete, move and reshape.
 */
export interface HistoryCommand {
  /** Short human-readable description, shown in the history panel. */
  label: string;
  undo(): void;
  redo(): void;
}

export class HistoryManager {
  private undoStack: HistoryCommand[] = [];
  private redoStack: HistoryCommand[] = [];
  private listeners = new Set<() => void>();
  private readonly limit = 100;

  /** Records an action that has *already been performed*. */
  push(command: HistoryCommand) {
    this.undoStack.push(command);
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    // Any new action invalidates the redo branch.
    this.redoStack = [];
    this.notify();
  }

  undo() {
    const command = this.undoStack.pop();
    if (!command) return null;
    command.undo();
    this.redoStack.push(command);
    this.notify();
    return command.label;
  }

  redo() {
    const command = this.redoStack.pop();
    if (!command) return null;
    command.redo();
    this.undoStack.push(command);
    this.notify();
    return command.label;
  }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.notify();
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get nextUndoLabel() { return this.undoStack.at(-1)?.label ?? null; }
  get nextRedoLabel() { return this.redoStack.at(-1)?.label ?? null; }

  /** Most recent first, for display. */
  get entries() { return [...this.undoStack].reverse().map(c => c.label); }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }
}
