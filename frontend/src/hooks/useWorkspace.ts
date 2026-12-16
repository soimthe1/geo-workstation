import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { extrasOf } from '@/cesium/mapSources';
import type { LayerState, WorkspaceDetail } from '@/types/domain';
import { useWorkstationStore } from '@/store/workstationStore';
import { brand } from '@/brand';

export async function realizeLayer(layer: LayerState) {
  const manager = CesiumManager.instance;
  if (!manager || !layer.visible) return;
  const cfg = layer.config || {};
  if (['osm', 'xyz', 'tms', 'wms', 'wmts', 'arcgis'].includes(layer.layer_type)) {
    await manager.layers.addImagery(layer.id, {
      id: layer.id, name: layer.name, type: layer.layer_type as any, url: cfg.url,
      layers: cfg.layers, style: cfg.style, tileMatrixSetID: cfg.tileMatrixSetID, format: cfg.format, parameters: cfg.parameters,
    }, layer.opacity);
  } else if (layer.layer_type === 'geojson') {
    await manager.layers.addGeoJSON(layer.id, cfg.data || cfg.url, { clampToGround: cfg.clampToGround !== false, cluster: Boolean(cfg.cluster) });
  } else if (layer.layer_type === 'wfs') {
    await manager.layers.addWfs(layer.id, cfg.url, cfg.typeName);
  } else if (layer.layer_type === 'kml') {
    // The file importer stores an object URL under `config.data`; remote layers use `config.url`.
    // Reading only `cfg.url` here meant every imported KML/KMZ resolved to undefined and threw.
    await manager.layers.addKml(layer.id, cfg.data || cfg.url);
  } else if (layer.layer_type === 'czml') {
    await manager.layers.addCzml(layer.id, cfg.data || cfg.url);
  } else if (layer.layer_type === '3dtiles') {
    await manager.layers.add3DTiles(layer.id, cfg.url, extrasOf(layer));
  } else if (layer.layer_type === 'terrain') {
    await manager.layers.addTerrain(layer.id, cfg.url, extrasOf(layer));
  } else if (layer.layer_type === 'heatmap') {
    const data = cfg.data || await fetch(cfg.url).then(r => r.json());
    const points = (data.features || []).filter((f: any) => f.geometry?.type === 'Point').map((f: any) => ({
      longitude: f.geometry.coordinates[0], latitude: f.geometry.coordinates[1], weight: Number(f.properties?.[cfg.weightField || 'weight'] ?? 1),
    }));
    await manager.heatmap.render(layer.id, points, cfg.radius || 28, layer.opacity);
  }
}

export async function loadWorkspace(workspace: WorkspaceDetail) {
  const manager = CesiumManager.instance;
  const store = useWorkstationStore.getState();
  store.loadWorkspace(workspace);
  if (!manager) return;
  manager.layers.clearOperational();
  manager.viewer.entities.removeAll();
  manager.camera.restore(workspace.camera);
  for (const layer of workspace.layers || []) {
    try { await realizeLayer(layer); }
    catch (error) { store.setToast({ type: 'error', message: `${layer.name}: ${String(error)}` }); }
  }
  try {
    const [features, models] = await Promise.all([api.listFeatures(workspace.id), api.listModels()]);
    manager.persistence.restore(features, models, manager.models, manager.symbols);
  } catch (error) {
    store.setToast({ type: 'error', message: `Saved drawing/model restore failed: ${String(error)}` });
  }
}

/**
 * Restores a workspace from an exported JSON file rather than from the server.
 *
 * Export writes the same content that Save stores — camera, settings, overlays, layers,
 * bookmarks, every drawing, placed model and tactical symbol, and the current scenario — so a
 * file round-trips back to the same map without a database in between. That matters for an
 * air-gapped workflow: a workspace can be carried between machines as one file.
 */
export async function importWorkspaceFile(payload: any) {
  const store = useWorkstationStore.getState();
  const manager = CesiumManager.instance;
  if (!manager) return;

  manager.layers.clearOperational();
  manager.viewer.entities.removeAll();
  manager.symbols.clear();

  store.newWorkspace();
  store.setWorkspaceIdentity(null, payload.name || 'Imported workspace');
  if (payload.camera) manager.camera.restore(payload.camera);
  if (payload.overlays) store.setOverlays(payload.overlays);
  if (payload.bookmarks) store.setBookmarks(payload.bookmarks);
  if (payload.settings?.theme) store.setTheme(payload.settings.theme);
  if (payload.settings?.coordinateSystem) store.setCoordinateSystem(payload.settings.coordinateSystem);

  for (const layer of payload.layers || []) {
    try { await realizeLayer(layer); }
    catch (error) { store.setToast({ type: 'error', message: `${layer.name}: ${String(error)}` }); }
  }

  if (payload.features?.length) {
    const models = await api.listModels().catch(() => []);
    manager.persistence.restore(payload.features, models, manager.models, manager.symbols);
  }
  if (payload.scenario) {
    // Storing the scenario is not enough to see it: the animation the globe plays is CZML, which
    // is generated from the plan rather than carried in the file. Importing used to stop at the
    // store, so a workspace with a scenario in it imported to an empty map.
    try {
      const built = await api.validateScenario(payload.scenario);
      store.setScenario(built.scenario, built.czml);
      await manager.scenario.load(built.czml);
      store.setTimelineVisible(true);
    } catch (error) {
      store.setScenario(payload.scenario);
      store.setToast({
        type: 'error',
        message: `Scenario "${payload.scenario.name}" was imported but could not be animated: ${String(error)}`,
      });
    }
  }

  store.setToast({
    type: 'success',
    message: `Imported ${payload.name || 'workspace'}: `
      + `${payload.layers?.length ?? 0} layers, ${payload.features?.length ?? 0} features.`,
  });
}

export function workspacePayload(nameOverride?: string) {
  const store = useWorkstationStore.getState();
  const manager = CesiumManager.instance;
  return {
    name: nameOverride || store.workspaceName,
    description: `Workspace saved from ${brand.name}`,
    camera: manager?.camera.getState() || { longitude: 8.2, latitude: 46.8, altitude: 850000, heading: 0, pitch: -70, roll: 0, scene_mode: '3D' },
    settings: {
      theme: store.theme,
      coordinateSystem: store.coordinateSystem,
      timelineVisible: store.timelineVisible,
      panel: store.activePanel,
    },
    overlays: store.overlays,
    layers: store.layers,
    bookmarks: store.bookmarks,
    // Exporting used to stop here, which meant the downloaded file quietly omitted every drawing,
    // placed model and tactical symbol — everything the operator had actually put on the map.
    // Saving to the server stored them through a separate call, so save and export disagreed
    // about what a workspace is. They now carry the same content.
    features: manager?.persistence.serializeUserEntities() ?? [],
    scenario: store.currentScenario,
  };
}

export async function saveWorkspace(asNew = false, nameOverride?: string) {
  const store = useWorkstationStore.getState();
  const payload = workspacePayload(nameOverride);
  const result = !asNew && store.workspaceId
    ? await api.updateWorkspace(store.workspaceId, payload)
    : await api.createWorkspace(payload);
  store.setWorkspaceIdentity(result.id, result.name);
  if (CesiumManager.instance) {
    await api.snapshotFeatures(result.id, CesiumManager.instance.persistence.serializeUserEntities());
  }
  return result;
}
