/**
 * DEPRECATED — this module is dead code and is safe to delete.
 *
 * CoordinateManager used to install its own `ScreenSpaceEventHandler` on the map canvas purely
 * to report the cursor's geographic position. That made it one of several handlers competing for
 * the same events, and it performed an independent globe pick on every pointer move in addition
 * to the picks already being done by the editor and the drawing tool.
 *
 * The cursor readout is now published by `ToolController`, which owns the single canvas handler,
 * picks at most once per animation frame, and shares that result with whichever tool is active.
 *
 * The file is retained only because the assistant that refactored this code could not delete
 * files on the workstation. Nothing imports it. Delete it at your convenience.
 *
 * @see ./ToolController.ts
 * @see ../store/mapReadoutStore.ts
 */
export {};
