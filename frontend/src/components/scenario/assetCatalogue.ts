import type { ScenarioSide } from '@/types/domain';

/**
 * The asset library: the things a planner drops into a scenario.
 *
 * This is a **presentation layer over fields that already exist**. Picking an asset writes
 * `symbol`, `model_url`, `asset_type` and `name` onto the selected mover — nothing more. It adds
 * no schema, no endpoint and no capability; it is a faster, more recognisable way to fill in four
 * fields that were previously typed by hand, one of which is a fifteen-character code.
 *
 * Two deliberate limits:
 *
 * - **Every `model` here is a file already in `frontend/public/models/`.** Nothing is downloaded
 *   and nothing new is committed. An air-gapped install has exactly these nine models, and a
 *   catalogue entry pointing at a file that is not there would fail silently at placement time.
 * - **No speed envelopes, payloads or performance figures.** Those imply a plausibility model
 *   this build does not have, and a number on screen that nothing checks is worse than no number.
 *   The envelope belongs with the roadmap step that actually enforces it.
 *
 * The thumbnail is the MIL-STD-2525 symbol for the asset's own code, drawn by the renderer the
 * application already uses. That is both offline and correct: an asset tile shows the symbol the
 * mover will actually carry on the map, rather than a stock photograph of a similar vehicle.
 */

export type AssetDomain = 'air' | 'land' | 'sea' | 'sensor' | 'other';

export interface AssetTemplate {
  /** Stable id, written to the mover's `asset_type`. */
  id: string;
  name: string;
  /** One line under the name in the tile. */
  role: string;
  domain: AssetDomain;
  /**
   * Function-ID portion of the SIDC (positions 5–10), affiliation-agnostic.
   *
   * The full code is composed at pick time from the mover's side, so the same template gives a
   * blue frame for a friendly asset and a red one for a hostile asset without a second entry.
   */
  functionId: string;
  /** Battle dimension, SIDC position 3. */
  dimension: 'A' | 'G' | 'S' | 'U' | 'F' | 'P';
  /** A glTF file under `public/models/`, or null where no model ships for it. */
  model: string | null;
}

export const ASSET_DOMAINS: Array<{ id: AssetDomain | 'all'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'air', label: 'Air' },
  { id: 'land', label: 'Land' },
  { id: 'sea', label: 'Sea' },
  { id: 'sensor', label: 'Sensors' },
  { id: 'other', label: 'Other' },
];

export const ASSET_TEMPLATES: AssetTemplate[] = [
  // ---- air
  { id: 'fixed-wing', name: 'Fixed Wing', role: 'Fixed-wing aircraft', domain: 'air',
    functionId: 'MF----', dimension: 'A', model: '/models/fixed-wing.glb' },
  { id: 'airliner', name: 'Transport', role: 'Air transport', domain: 'air',
    functionId: 'MFC---', dimension: 'A', model: '/models/CesiumAir.glb' },
  { id: 'helicopter', name: 'Helicopter', role: 'Rotary wing', domain: 'air',
    functionId: 'MH----', dimension: 'A', model: '/models/helicopter.glb' },
  { id: 'uav', name: 'UAV', role: 'Unmanned aircraft', domain: 'air',
    functionId: 'MFQ---', dimension: 'A', model: '/models/fixed-wing.glb' },

  // ---- land
  { id: 'tank', name: 'Tank', role: 'Armour, tracked', domain: 'land',
    functionId: 'EVAT--', dimension: 'G', model: '/models/tank.glb' },
  { id: 'truck', name: 'Truck', role: 'Wheeled utility', domain: 'land',
    functionId: 'EVUL--', dimension: 'G', model: '/models/truck.glb' },
  { id: 'infantry', name: 'Infantry', role: 'Dismounted unit', domain: 'land',
    functionId: 'UCI---', dimension: 'G', model: null },
  { id: 'recce', name: 'Recce', role: 'Reconnaissance unit', domain: 'land',
    functionId: 'UCR---', dimension: 'G', model: '/models/truck.glb' },
  { id: 'artillery', name: 'Artillery', role: 'Indirect fire unit', domain: 'land',
    functionId: 'UCF---', dimension: 'G', model: null },
  { id: 'hq', name: 'Headquarters', role: 'Command post', domain: 'land',
    functionId: 'UH----', dimension: 'G', model: '/models/building.glb' },

  // ---- sea
  { id: 'patrol-boat', name: 'Patrol Boat', role: 'Surface combatant', domain: 'sea',
    functionId: 'CLFF--', dimension: 'S', model: '/models/patrol-ship.glb' },
  { id: 'surface-vessel', name: 'Surface Vessel', role: 'Surface unit', domain: 'sea',
    functionId: 'C-----', dimension: 'S', model: '/models/patrol-ship.glb' },

  // ---- sensors
  { id: 'radar', name: 'Radar', role: 'Sensor site', domain: 'sensor',
    functionId: 'ESR---', dimension: 'G', model: '/models/radar.glb' },
  { id: 'observation-post', name: 'Observation Post', role: 'Static observer', domain: 'sensor',
    functionId: 'IRP---', dimension: 'G', model: null },

  // ---- other
  { id: 'installation', name: 'Installation', role: 'Fixed installation', domain: 'other',
    functionId: 'IB----', dimension: 'G', model: '/models/building.glb' },
  { id: 'marker', name: 'Reference Point', role: 'Point of interest', domain: 'other',
    functionId: 'GPP---', dimension: 'G', model: '/models/Box.glb' },
];

/**
 * SIDC affiliation character for a scenario side.
 *
 * The mission tree's sides and the standard's affiliations are different vocabularies, and the
 * mapping has to live somewhere explicit. `green` has no affiliation of its own in 2525C, so it
 * maps to neutral rather than being invented.
 */
export const SIDE_AFFILIATION: Record<ScenarioSide, string> = {
  blue: 'F',
  red: 'H',
  green: 'N',
  neutral: 'N',
  unknown: 'U',
};

/** The full fifteen-character code for a template on a given side. */
export function assetSidc(template: AssetTemplate, side: ScenarioSide): string {
  const affiliation = SIDE_AFFILIATION[side] ?? 'U';
  // scheme, affiliation, dimension, status(present), function 5-10, then dashes for
  // HQ/echelon/country/order-of-battle — those are the operator's business, not the template's.
  return `S${affiliation}${template.dimension}P${template.functionId}-----`.slice(0, 15);
}

export const assetById = (id: string | null | undefined) =>
  ASSET_TEMPLATES.find(template => template.id === id) ?? null;

export function assetsInDomain(domain: AssetDomain | 'all', query = ''): AssetTemplate[] {
  const needle = query.trim().toLowerCase();
  return ASSET_TEMPLATES.filter(template => {
    if (domain !== 'all' && template.domain !== domain) return false;
    if (!needle) return true;
    return `${template.name} ${template.role} ${template.id}`.toLowerCase().includes(needle);
  });
}
