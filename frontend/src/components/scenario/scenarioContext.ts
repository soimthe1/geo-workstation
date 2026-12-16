import * as Cesium from 'cesium';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import {
  CONTEXT_LIMITS, prioritiseSymbols, type ContextSymbol,
} from './contextSelection';

export { CONTEXT_LIMITS, prioritiseSymbols } from './contextSelection';
export type { ContextSymbol } from './contextSelection';

/**
 * What the workspace can tell the model about itself.
 *
 * The scenario parser used to be sent an empty context object, which meant the model was told
 * that fields like `model_id` existed but never what values were legal — so it left them null and
 * invented coordinates for every place name. It could not act on "move A to the port" because
 * nothing had ever mentioned that A exists.
 *
 * Everything here is a fact the application already holds. None of it is inferred.
 */
export interface ScenarioContext {
  /** Tactical symbols already on the map, with the names the operator calls them by. */
  symbols: ContextSymbol[];
  /** Set when symbols were left out, so the operator can be told rather than left guessing. */
  omitted: { symbols: number; models: number; drawnRoutes: number };
  /** 3D models this workspace can place, so "a helicopter" can resolve to a real asset. */
  models: Array<{ id: string; name: string; category: string; tags: string[] }>;
  /**
   * Named places with known coordinates.
   *
   * Two sources, both of them facts the workstation already holds: the static gazetteer file,
   * and every place the operator has looked up through the geocoder this session. The second
   * one matters more than it sounds — a name somebody has just searched for is overwhelmingly
   * the name they are about to use in a prompt.
   *
   * This is not the only way a name reaches a coordinate any more. The backend resolves names
   * in a plan against the place index before compiling it, and records what it matched. This
   * list is what lets the model refer to a place *by name in the first place*, rather than
   * inventing one and hoping.
   */
  places: Array<{ name: string; longitude: number; latitude: number }>;
  /** Where the operator is looking, so "here" and "nearby" mean something. */
  view: { longitude: number; latitude: number; altitude: number } | null;
  /** Today's date, so "08:00" lands on the right day rather than in 2024. */
  today: string;
  /** Lines drawn on the map, which can be used as ready-made routes. */
  drawnRoutes: Array<{ id: string; name: string; points: number }>;
}

/** Places the operator has taught the workspace. Populated from `public/gazetteer.json`. */
async function loadPlaces(): Promise<ScenarioContext['places']> {
  try {
    const response = await fetch('/gazetteer.json', { cache: 'no-cache' });
    if (!response.ok) return [];
    const parsed = await response.json();
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(p => p && typeof p.name === 'string'
        && Number.isFinite(p.longitude) && Number.isFinite(p.latitude))
      .map(p => ({ name: String(p.name), longitude: Number(p.longitude), latitude: Number(p.latitude) }));
  } catch {
    return [];
  }
}

/** Gathers everything worth telling the model before it drafts a scenario. */
export async function buildScenarioContext(): Promise<ScenarioContext> {
  const manager = CesiumManager.instance;
  const now = Cesium.JulianDate.now();

  const allSymbols: ContextSymbol[] = (manager?.symbols.list() ?? []).map(symbol => ({
    id: symbol.id,
    designation: symbol.designation,
    description: symbol.description,
    sidc: symbol.sidc,
    longitude: Number(symbol.longitude.toFixed(6)),
    latitude: Number(symbol.latitude.toFixed(6)),
  }));

  // Fetched every time rather than cached, so a model uploaded a minute ago is already available
  // to the next request without a reload.
  const allModels = (await api.listModels().catch(() => []))
    .map(asset => ({
      id: asset.id,
      name: asset.name,
      category: asset.category,
      tags: asset.tags ?? [],
    }));
  const models = allModels.slice(0, CONTEXT_LIMITS.models);

  const drawnRoutes: ScenarioContext['drawnRoutes'] = [];
  for (const entity of manager?.viewer.entities.values ?? []) {
    if (entity.properties?.kind?.getValue(now) !== 'drawing') continue;
    const positions = entity.polyline?.positions?.getValue(now) as Cesium.Cartesian3[] | undefined;
    if (!positions || positions.length < 2) continue;
    drawnRoutes.push({
      id: String(entity.id),
      name: entity.name || 'Drawn line',
      points: positions.length,
    });
  }

  const camera = manager?.camera.getState();
  const view = camera
    ? {
      longitude: Number(camera.longitude.toFixed(5)),
      latitude: Number(camera.latitude.toFixed(5)),
      altitude: Math.round(camera.altitude),
    }
    : null;

  const symbols = prioritiseSymbols(allSymbols, view);

  return {
    symbols,
    models,
    places: mergePlaces(
      // Recently searched first: a cap that has to drop something should drop the file entry for
      // a place nobody has mentioned before the one they looked up a minute ago.
      useWorkstationStore.getState().recentPlaces.map(place => ({
        name: place.name, longitude: place.longitude, latitude: place.latitude,
      })),
      await loadPlaces(),
    ).slice(0, CONTEXT_LIMITS.places),
    view,
    today: new Date().toISOString().slice(0, 10),
    drawnRoutes: drawnRoutes.slice(0, CONTEXT_LIMITS.drawnRoutes),
    omitted: {
      symbols: Math.max(0, allSymbols.length - symbols.length),
      models: Math.max(0, allModels.length - models.length),
      drawnRoutes: Math.max(0, drawnRoutes.length - CONTEXT_LIMITS.drawnRoutes),
    },
  };
}


/** Combines place lists, keeping the first mention of each name. */
function mergePlaces(...lists: ScenarioContext['places'][]): ScenarioContext['places'] {
  const seen = new Set<string>();
  const merged: ScenarioContext['places'] = [];
  for (const list of lists) {
    for (const place of list) {
      const key = place.name.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(place);
    }
  }
  return merged;
}
