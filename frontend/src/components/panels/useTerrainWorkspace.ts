import { useCallback, useState } from 'react';
import * as Cesium from 'cesium';
import { CesiumManager as CesiumManagerRef, type CesiumManager } from '@/cesium/CesiumManager';
import type { Observer, TerrainGrid } from '@/cesium/TerrainGrid';
import { useWorkstationStore } from '@/store/workstationStore';

export interface LatLon { longitude: number; latitude: number }

export const toDegrees = (p: Cesium.Cartesian3): LatLon => {
  const c = Cesium.Cartographic.fromCartesian(p);
  return { longitude: Cesium.Math.toDegrees(c.longitude), latitude: Cesium.Math.toDegrees(c.latitude) };
};

/** Geographic points of the feature currently selected on the map, if it has any. */
export function selectedPositions(): { positions: Cesium.Cartesian3[]; closed: boolean } | null {
  const manager = CesiumManagerRef.instance;
  const id = useWorkstationStore.getState().selectedFeatureId;
  if (!manager || !id) return null;
  const entity = manager.viewer.entities.getById(id);
  const now = Cesium.JulianDate.now();
  const polygon = (entity?.polygon?.hierarchy?.getValue(now) as Cesium.PolygonHierarchy | undefined)?.positions;
  if (polygon?.length) return { positions: polygon, closed: true };
  const line = entity?.polyline?.positions?.getValue(now);
  if (line?.length) return { positions: line, closed: false };
  return null;
}

export interface TerrainWorkspace {
  manager: CesiumManager | null;
  busy: string | null;
  run: (label: string, fn: () => Promise<void>) => void;

  /** Centre of the patch of ground every raster tool works on. */
  centre: LatLon | null;
  radiusKm: number;
  setRadiusKm: (km: number) => void;
  resolution: number;
  setResolution: (n: number) => void;
  /** Ground covered by one grid cell, in metres — the real limit on how fine the answers are. */
  cellSize: number;
  grid: TerrainGrid | null;
  /** True when the radius or detail has changed since the grid on screen was sampled. */
  gridStale: boolean;
  pickCentre: () => void;
  sampleArea: () => Promise<TerrainGrid | null>;

  observers: Observer[];
  observerHeight: number;
  setObserverHeight: (m: number) => void;
  addObserver: () => void;
  setObserverHeightAt: (id: string, height: number) => void;
  removeObserver: (id: string) => void;
  clearObservers: () => void;

  targetHeight: number;
  setTargetHeight: (m: number) => void;
}

/**
 * The sampled grid itself lives outside React.
 *
 * It is a large typed array and is never rendered directly, so putting it in the store would cost
 * a structural comparison on every update for no benefit. Module scope also means it survives the
 * Analysis panel being unmounted, which is the whole point of this state moving out of the
 * component in the first place.
 */
let sampled: { key: string; grid: TerrainGrid } | null = null;

/**
 * State shared by every terrain raster tool: the patch of ground being analysed, and the
 * observers looking at it.
 *
 * Slope, dead ground, coverage and routing all need the same sampled grid, so one terrain fetch
 * serves all four and an observer placed for a coverage check is immediately available to the
 * routing tool. It is backed by the store rather than by component state so that switching to
 * another right-panel tab does not silently discard a set of observation posts.
 */
export function useTerrainWorkspace(manager: CesiumManager | null): TerrainWorkspace {
  const setToast = useWorkstationStore(s => s.setToast);
  const state = useWorkstationStore(s => s.terrainWorkspace);
  const patch = useWorkstationStore(s => s.patchTerrainWorkspace);
  const { centre, radiusKm, resolution, observers, observerHeight, targetHeight } = state;

  const [busy, setBusy] = useState<string | null>(null);
  const [grid, setGrid] = useState<TerrainGrid | null>(sampled?.grid ?? null);

  const gridKeyFor = (c: LatLon, km: number, cells: number) =>
    `${c.longitude.toFixed(5)},${c.latitude.toFixed(5)},${km},${cells}`;

  const run = useCallback((label: string, fn: () => Promise<void>) => {
    setBusy(label);
    void fn()
      .catch(e => setToast({ type: 'error', message: `${label} failed: ${String(e)}` }))
      .finally(() => setBusy(null));
  }, [setToast]);

  const pickCentre = useCallback(() => {
    if (!manager) return;
    run('Setting area of interest', async () => {
      const point = await manager.pickPoint('Click the CENTRE of the area to analyse. Esc to cancel.');
      if (!point) return;
      patch({ centre: toDegrees(point) });
      sampled = null;
      setGrid(null);
    });
  }, [manager, patch, run]);

  const sampleArea = useCallback(async () => {
    if (!manager || !centre) {
      setToast({ type: 'info', message: 'Set an area of interest first — press "Set area" and click the map.' });
      return null;
    }
    const key = gridKeyFor(centre, radiusKm, resolution);
    if (sampled?.key === key) return sampled.grid;

    const fresh = await manager.analysis.sampleGrid(centre, radiusKm * 1000, resolution);
    sampled = { key, grid: fresh };
    setGrid(fresh);
    return fresh;
  }, [manager, centre, radiusKm, resolution, setToast]);

  const addObserver = useCallback(() => {
    if (!manager) return;
    run('Adding observer', async () => {
      const point = await manager.pickPoint('Click where the OBSERVER stands. Esc to cancel.');
      if (!point) return;
      const position = toDegrees(point);
      const previous = useWorkstationStore.getState().terrainWorkspace.observers;
      const next = [...previous, {
        id: `obs-${previous.length + 1}-${Math.round(position.longitude * 1e4)}`,
        label: `OP ${previous.length + 1}`,
        height: observerHeight,
        ...position,
      }];
      manager.analysis.showObservers(next);
      patch({ observers: next });
    });
  }, [manager, observerHeight, patch, run]);

  const replaceObservers = useCallback((next: Observer[]) => {
    manager?.analysis.showObservers(next);
    patch({ observers: next });
  }, [manager, patch]);

  const setObserverHeightAt = useCallback((id: string, height: number) => {
    replaceObservers(useWorkstationStore.getState().terrainWorkspace.observers
      .map(o => (o.id === id ? { ...o, height } : o)));
  }, [replaceObservers]);

  const removeObserver = useCallback((id: string) => {
    replaceObservers(useWorkstationStore.getState().terrainWorkspace.observers
      .filter(o => o.id !== id));
  }, [replaceObservers]);

  const clearObservers = useCallback(() => {
    patch({ observers: [] });
    manager?.analysis.clearObservers();
  }, [manager, patch]);

  return {
    manager, busy, run,
    centre, radiusKm, setRadiusKm: radiusKm => patch({ radiusKm }),
    resolution, setResolution: resolution => patch({ resolution }),
    cellSize: (radiusKm * 2000) / (resolution - 1),
    grid,
    gridStale: Boolean(centre && sampled && sampled.key !== gridKeyFor(centre, radiusKm, resolution)),
    pickCentre, sampleArea,
    observers, observerHeight, setObserverHeight: observerHeight => patch({ observerHeight }),
    addObserver, setObserverHeightAt, removeObserver, clearObservers,
    targetHeight, setTargetHeight: targetHeight => patch({ targetHeight }),
  };
}
