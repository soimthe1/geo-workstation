import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { sourceIdOf } from '@/cesium/mapSources';
import { realizeLayer } from '@/hooks/useWorkspace';
import { useWorkstationStore } from '@/store/workstationStore';
import type { LayerState } from '@/types/domain';

/**
 * Switching a layer on or off, with every rule that goes with it, for every control that does it -
 * the Layers panel and the map's Map / Satellite / Terrain switch. Two copies of these rules would
 * drift, and the symptom of a drifted copy is a globe and a panel that disagree.
 *
 * Saved sources write the change back so it outlives the session (see LayerTree). A failed write
 * never rolls the map back: `onSaveError` is told, and the operator keeps what they see.
 */
export type SaveError = (message: string | null) => void;

export function persistSource(sourceId: string, patch: Parameters<typeof api.updateMapSource>[1], onSaveError?: SaveError) {
  api.updateMapSource(sourceId, patch)
    .then(() => onSaveError?.(null))
    .catch(error => onSaveError?.(`Could not save the layer change: ${(error as Error).message}`));
}

export const isWorldTerrain = (l: LayerState) => l.layer_type === 'terrain' && l.config?.bundled === 'terrain-world';

export async function setLayerVisible(id: string, visible: boolean, onSaveError?: SaveError): Promise<void> {
  const store = useWorkstationStore.getState();
  const current = store.layers;
  const target = current.find(l => l.id === id);

  // Terrain rows are mutually exclusive: the globe has one terrain. Switching one on switches
  // every other terrain row off - in the panel and on the server, not only on the globe.
  if (visible && target?.layer_type === 'terrain') {
    for (const other of current.filter(l => l.id !== id && l.layer_type === 'terrain' && l.visible)) {
      store.updateLayer(other.id, { visible: false });
      CesiumManager.instance?.layers.setVisible(other.id, false);
      const otherSource = sourceIdOf(other);
      if (otherSource) persistSource(otherSource, { visible: false }, onSaveError);
    }
  }
  store.updateLayer(id, { visible });
  const manager = CesiumManager.instance;
  if (manager) {
    if (visible && !manager.layers.has(id)) {
      const layer = useWorkstationStore.getState().layers.find(l => l.id === id);
      if (layer) await realizeLayer({ ...layer, visible: true });
    } else manager.layers.setVisible(id, visible);
  }
  const sourceId = target ? sourceIdOf(target) : null;
  if (sourceId) persistSource(sourceId, { visible }, onSaveError);

  // Buildings sit at their true (ellipsoidal) height, so with no terrain on they are drawn against
  // the bare ellipsoid: buried on a coast where the geoid dips below it, and floating hundreds of
  // metres up in the Alps, where Bern's streets are ~590 m above it. Turning them on therefore
  // brings the best terrain with them.
  if (visible && target?.layer_type === '3dtiles' && !current.some(l => l.layer_type === 'terrain' && l.visible)) {
    const terrain = current.filter(l => l.layer_type === 'terrain')
      .sort((a, b) => (b.config?.priority ?? 0) - (a.config?.priority ?? 0) || a.sort_order - b.sort_order)[0];
    if (terrain) await setLayerVisible(terrain.id, true, onSaveError);
  }

  // Switching a regional terrain off falls back to the world terrain, not to the smooth
  // ellipsoid: the ellipsoid is not the ground (in the Alps it is hundreds of metres below it), so
  // imported buildings, which sit at their true height, were left hanging over a flat globe or
  // buried beneath it. Switching the world row itself off is an explicit choice and is left alone.
  const world = current.find(isWorldTerrain);
  if (!visible && target?.layer_type === 'terrain' && !isWorldTerrain(target) && world && !world.visible) {
    await setLayerVisible(world.id, true, onSaveError);
  }
}
