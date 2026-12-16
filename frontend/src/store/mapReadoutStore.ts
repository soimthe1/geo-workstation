import { create } from 'zustand';

/**
 * High-frequency map readout state, deliberately kept OUT of the main workstation store.
 *
 * Mouse position updates on every pointer move and camera altitude/scale update on every
 * camera change. When these lived in `workstationStore`, every component that called
 * `useWorkstationStore()` without a selector — the toolbars, the right panel, the layer
 * tree — re-rendered at pointer-event rate on top of Cesium's own render loop.
 *
 * Isolating them here means only the status bar subscribes to per-frame data. Writes are
 * additionally coalesced to one per animation frame by `scheduleReadout` below.
 */

export interface MouseReadout {
  longitude: number | null;
  latitude: number | null;
  altitude: number | null;
}

interface MapReadoutState {
  mouse: MouseReadout;
  cameraAltitude: number;
  mapScale: number;
  fps: number | null;

  setMouse: (mouse: MouseReadout) => void;
  setCameraView: (cameraAltitude: number, mapScale: number) => void;
  setFps: (fps: number | null) => void;
  reset: () => void;
}

const EMPTY_MOUSE: MouseReadout = { longitude: null, latitude: null, altitude: null };

export const useMapReadoutStore = create<MapReadoutState>(set => ({
  mouse: EMPTY_MOUSE,
  cameraAltitude: 0,
  mapScale: 0,
  fps: null,

  setMouse: mouse => set({ mouse }),
  setCameraView: (cameraAltitude, mapScale) => set({ cameraAltitude, mapScale }),
  setFps: fps => set({ fps }),
  reset: () => set({ mouse: EMPTY_MOUSE, cameraAltitude: 0, mapScale: 0, fps: null }),
}));

/**
 * Coalesces repeated writes into a single update per animation frame.
 *
 * Pointer-move and camera-change events can fire several times between two rendered frames;
 * without this, each one would trigger an independent React update that the browser never
 * gets a chance to paint.
 */
export function createFrameCoalescer<T>(apply: (value: T) => void) {
  let pending: T | null = null;
  let frameHandle: number | null = null;

  const flush = () => {
    frameHandle = null;
    if (pending === null) return;
    const value = pending;
    pending = null;
    apply(value);
  };

  const schedule = (value: T) => {
    pending = value;
    if (frameHandle !== null) return;
    frameHandle = requestAnimationFrame(flush);
  };

  schedule.cancel = () => {
    if (frameHandle !== null) cancelAnimationFrame(frameHandle);
    frameHandle = null;
    pending = null;
  };

  return schedule;
}
