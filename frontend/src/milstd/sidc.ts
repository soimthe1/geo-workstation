/**
 * MIL-STD-2525C symbol identification codes.
 *
 * A SIDC is fifteen characters. Every position has a fixed meaning, and the whole point of the
 * cascading panel is that a user picks meanings rather than typing letters:
 *
 * ```
 *  1        coding scheme          S = warfighting, G = tactical graphics, ...
 *  2        standard identity      F = friend, H = hostile, N = neutral, U = unknown, ...
 *  3        battle dimension       G = ground, A = air, S = sea surface, U = subsurface, ...
 *  4        status                 P = present, A = anticipated/planned
 *  5-10     function id            the six characters that say what the thing actually is
 *  11       HQ / task force / feint-dummy indicator
 *  12       echelon or mobility
 *  13-14    country code (ISO 3166 alpha-3 truncated to two, or '--')
 *  15       order of battle
 * ```
 *
 * Unused positions are dashes, never spaces, and the string is always exactly fifteen characters.
 */

export interface SidcOption {
  code: string;
  label: string;
  /** Longer explanation shown under the dropdown, for people who are not symbology specialists. */
  hint?: string;
}

export const CODING_SCHEMES: SidcOption[] = [
  { code: 'S', label: 'Warfighting', hint: 'Units, equipment and installations — the usual choice' },
  { code: 'G', label: 'Tactical graphics', hint: 'Control measures: boundaries, phase lines, objectives' },
  { code: 'W', label: 'Weather (METOC)', hint: 'Meteorological and oceanographic symbols' },
  { code: 'I', label: 'Signals intelligence', hint: 'Emitters and intercepts' },
  { code: 'O', label: 'Stability operations', hint: 'Operations other than war' },
  { code: 'E', label: 'Emergency management', hint: 'Incidents, infrastructure, natural events' },
];

export const AFFILIATIONS: SidcOption[] = [
  { code: 'F', label: 'Friend', hint: 'Blue rectangle frame' },
  { code: 'H', label: 'Hostile', hint: 'Red diamond frame' },
  { code: 'N', label: 'Neutral', hint: 'Green square frame' },
  { code: 'U', label: 'Unknown', hint: 'Yellow cloverleaf frame' },
  { code: 'A', label: 'Assumed friend', hint: 'Believed friendly but not confirmed' },
  { code: 'S', label: 'Suspect', hint: 'Believed hostile but not confirmed' },
  { code: 'P', label: 'Pending', hint: 'Evaluation not yet started' },
  { code: 'G', label: 'Exercise pending' },
  { code: 'W', label: 'Exercise unknown' },
  { code: 'D', label: 'Exercise friend' },
  { code: 'L', label: 'Exercise neutral' },
  { code: 'M', label: 'Exercise assumed friend' },
  { code: 'J', label: 'Joker', hint: 'Friend acting as hostile during an exercise' },
  { code: 'K', label: 'Faker', hint: 'Friend simulating a hostile' },
  { code: 'O', label: 'None specified' },
];

export const BATTLE_DIMENSIONS: SidcOption[] = [
  { code: 'G', label: 'Ground', hint: 'Land units, equipment and installations' },
  { code: 'A', label: 'Air', hint: 'Aircraft and missiles in flight' },
  { code: 'S', label: 'Sea surface', hint: 'Surface vessels' },
  { code: 'U', label: 'Subsurface', hint: 'Submarines and underwater objects' },
  { code: 'F', label: 'Special operations', hint: 'SOF, regardless of the medium they operate in' },
  { code: 'P', label: 'Space' },
  { code: 'X', label: 'Other' },
  { code: 'Z', label: 'Unknown dimension' },
];

export const STATUSES: SidcOption[] = [
  { code: 'P', label: 'Present', hint: 'It is there now — solid frame' },
  { code: 'A', label: 'Anticipated / planned', hint: 'Expected or intended — dashed frame' },
];

/** Position 11. Note this is the headquarters/task-force flag, not the size. */
export const HQ_TASK_FORCE: SidcOption[] = [
  { code: '-', label: 'None' },
  { code: 'A', label: 'Headquarters', hint: 'Adds the staff flag on the left of the frame' },
  { code: 'B', label: 'Task force headquarters' },
  { code: 'C', label: 'Feint / dummy headquarters' },
  { code: 'D', label: 'Feint / dummy task force headquarters' },
  { code: 'E', label: 'Task force', hint: 'Adds the bracket above the frame' },
  { code: 'F', label: 'Feint / dummy', hint: 'Adds the dashed inverted V above the frame' },
  { code: 'G', label: 'Feint / dummy task force' },
];

/** Position 12 for units. Equipment uses the same position for mobility instead. */
export const ECHELONS: SidcOption[] = [
  { code: '-', label: 'None' },
  { code: 'A', label: 'Team / crew', hint: 'Ø' },
  { code: 'B', label: 'Squad', hint: '•' },
  { code: 'C', label: 'Section', hint: '••' },
  { code: 'D', label: 'Platoon / detachment', hint: '•••' },
  { code: 'E', label: 'Company / battery / troop', hint: '|' },
  { code: 'F', label: 'Battalion / squadron', hint: '||' },
  { code: 'G', label: 'Regiment / group', hint: '|||' },
  { code: 'H', label: 'Brigade', hint: 'X' },
  { code: 'I', label: 'Division', hint: 'XX' },
  { code: 'J', label: 'Corps / MEF', hint: 'XXX' },
  { code: 'K', label: 'Army', hint: 'XXXX' },
  { code: 'L', label: 'Army group / front', hint: 'XXXXX' },
  { code: 'M', label: 'Region', hint: 'XXXXXX' },
  { code: 'N', label: 'Command', hint: '++' },
];

/** Position 12 for equipment. Drawn as wheels, tracks, skis and so on under the frame. */
export const MOBILITY: SidcOption[] = [
  { code: '-', label: 'None' },
  { code: 'MO', label: 'Wheeled, limited cross-country' },
  { code: 'MP', label: 'Wheeled, cross-country' },
  { code: 'MQ', label: 'Tracked' },
  { code: 'MR', label: 'Half-track / wheeled and tracked' },
  { code: 'MS', label: 'Towed' },
  { code: 'MT', label: 'Rail' },
  { code: 'MU', label: 'Over-snow' },
  { code: 'MV', label: 'Sled' },
  { code: 'MW', label: 'Pack animals' },
  { code: 'MX', label: 'Barge' },
  { code: 'MY', label: 'Amphibious' },
];

export const ORDER_OF_BATTLE: SidcOption[] = [
  { code: '-', label: 'None' },
  { code: 'A', label: 'Air' },
  { code: 'E', label: 'Electronic' },
  { code: 'C', label: 'Civilian' },
  { code: 'G', label: 'Ground' },
  { code: 'N', label: 'Maritime' },
  { code: 'S', label: 'Strategic force related' },
];

export interface Sidc {
  scheme: string;
  affiliation: string;
  dimension: string;
  status: string;
  /** Six characters. Dashes pad anything shorter. */
  functionId: string;
  hqTaskForce: string;
  /** One character for units (echelon), two for equipment mobility. */
  modifier: string;
  country: string;
  orderOfBattle: string;
}

export const DEFAULT_SIDC: Sidc = {
  scheme: 'S', affiliation: 'F', dimension: 'G', status: 'P',
  functionId: '------', hqTaskForce: '-', modifier: '-', country: '--', orderOfBattle: '-',
};

const pad = (value: string, length: number) =>
  (value + '-'.repeat(length)).slice(0, length).toUpperCase();

/** Builds the fifteen-character code. Always returns exactly fifteen characters. */
export function composeSidc(sidc: Sidc): string {
  // Positions 11 and 12 are one field in the standard: either an HQ/TF flag plus an echelon, or a
  // two-character mobility code that occupies both. Mobility therefore wins if one is set.
  const modifier = sidc.modifier.length === 2
    ? sidc.modifier
    : pad(sidc.hqTaskForce, 1) + pad(sidc.modifier, 1);

  return (
    pad(sidc.scheme, 1)
    + pad(sidc.affiliation, 1)
    + pad(sidc.dimension, 1)
    + pad(sidc.status, 1)
    + pad(sidc.functionId, 6)
    + pad(modifier, 2)
    + pad(sidc.country, 2)
    + pad(sidc.orderOfBattle, 1)
  );
}

/** Reads a fifteen-character code back into its parts. Shorter codes are padded with dashes. */
export function parseSidc(code: string): Sidc {
  const c = pad(code, 15);
  const modifier = c.slice(10, 12);
  const isMobility = modifier.startsWith('M') && modifier !== 'M-';
  return {
    scheme: c[0],
    affiliation: c[1],
    dimension: c[2],
    status: c[3],
    functionId: c.slice(4, 10),
    hqTaskForce: isMobility ? '-' : modifier[0],
    modifier: isMobility ? modifier : modifier[1],
    country: c.slice(12, 14),
    orderOfBattle: c[14],
  };
}

export interface SidcProblem { position: string; message: string }

/**
 * Checks a code against the parts of the standard that are fixed.
 *
 * This deliberately does not reject an unrecognised function id: the built-in hierarchy is a
 * curated subset, and refusing anything outside it would stop exactly the codes a specialist
 * needs from being entered by hand.
 */
export function validateSidc(code: string): SidcProblem[] {
  const problems: SidcProblem[] = [];
  if (code.length !== 15) {
    problems.push({ position: 'length', message: `A SIDC is 15 characters; this is ${code.length}.` });
    return problems;
  }
  const known = (options: SidcOption[], character: string) => options.some(o => o.code === character);

  if (!known(CODING_SCHEMES, code[0])) problems.push({ position: '1', message: `Unknown coding scheme "${code[0]}".` });
  if (!known(AFFILIATIONS, code[1])) problems.push({ position: '2', message: `Unknown affiliation "${code[1]}".` });
  if (code[0] === 'S' && !known(BATTLE_DIMENSIONS, code[2])) {
    problems.push({ position: '3', message: `Unknown battle dimension "${code[2]}".` });
  }
  if (!'APCDXF'.includes(code[3])) problems.push({ position: '4', message: `Unknown status "${code[3]}".` });
  if (/[^A-Z0-9-]/.test(code)) problems.push({ position: 'all', message: 'A SIDC uses capitals, digits and dashes only.' });
  if (code.includes(' ')) problems.push({ position: 'all', message: 'Unused positions are dashes, not spaces.' });
  return problems;
}

// ---------------------------------------------------------------- affiliation grouping

/** Which of the four frame families an affiliation draws as. */
export type FrameFamily = 'friend' | 'hostile' | 'neutral' | 'unknown';

const FRAME_FAMILY: Record<string, FrameFamily> = {
  F: 'friend', A: 'friend', D: 'friend', M: 'friend', K: 'friend',
  H: 'hostile', S: 'hostile', J: 'hostile',
  N: 'neutral', L: 'neutral',
  U: 'unknown', P: 'unknown', G: 'unknown', W: 'unknown', O: 'unknown',
};

export function frameFamily(affiliation: string): FrameFamily {
  return FRAME_FAMILY[affiliation.toUpperCase()] ?? 'unknown';
}

/**
 * Which of the three frame outlines a battle dimension draws as.
 *
 * Air and space use a frame open at the bottom, subsurface one open at the top, and everything
 * else the closed frame.
 */
export type FrameShape = 'closed' | 'above' | 'below';

export function frameShape(dimension: string): FrameShape {
  const d = dimension.toUpperCase();
  if (d === 'A' || d === 'P') return 'above';
  if (d === 'U') return 'below';
  return 'closed';
}

export interface AffiliationColours { fill: string; stroke: string }

/** Standard fills, with a darker matching outline so the symbol reads on light and dark maps. */
export const AFFILIATION_COLOURS: Record<FrameFamily, AffiliationColours> = {
  friend: { fill: '#80e0ff', stroke: '#00567d' },
  hostile: { fill: '#ff8080', stroke: '#8c0000' },
  neutral: { fill: '#aaffaa', stroke: '#006b00' },
  unknown: { fill: '#ffff80', stroke: '#8c8c00' },
};

export function colourFor(affiliation: string): AffiliationColours {
  return AFFILIATION_COLOURS[frameFamily(affiliation)];
}

/** A one-line plain-English reading of a code, for the panel and for tooltips. */
export function describeSidc(sidc: Sidc, functionLabel?: string): string {
  const find = (options: SidcOption[], code: string) =>
    options.find(o => o.code === code)?.label ?? code;

  const parts = [
    find(AFFILIATIONS, sidc.affiliation),
    find(BATTLE_DIMENSIONS, sidc.dimension).toLowerCase(),
    functionLabel?.toLowerCase(),
  ].filter(Boolean);

  const echelon = ECHELONS.find(e => e.code === sidc.modifier && sidc.modifier !== '-');
  if (echelon) parts.push(`(${echelon.label.toLowerCase()})`);
  const mobility = MOBILITY.find(m => m.code === sidc.modifier && sidc.modifier.length === 2);
  if (mobility) parts.push(`(${mobility.label.toLowerCase()})`);
  const hq = HQ_TASK_FORCE.find(h => h.code === sidc.hqTaskForce && sidc.hqTaskForce !== '-');
  if (hq) parts.push(`— ${hq.label.toLowerCase()}`);
  if (sidc.status === 'A') parts.push('— planned');

  return parts.join(' ');
}
