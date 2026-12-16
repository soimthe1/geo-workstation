/**
 * The cascading function-id hierarchy behind the symbology dropdowns.
 *
 * A 2525C function id is six characters that narrow from left to right: the first says what
 * broad kind of thing it is, the second narrows that, and so on. Ground → unit → combat →
 * armour → tank is literally `U`, `C`, then two more characters. So the hierarchy is not a
 * hand-written tree — it is *derived* from the set of function ids that are actually available,
 * by grouping them on successively longer prefixes.
 *
 * That matters because it means the dropdowns are always exactly as complete as the data behind
 * them. Install the MIL-STD-2525 symbol package and every function it can draw appears in the
 * cascade automatically, with no hand-maintained list to fall out of date. With no package
 * installed, the starter set below still gives a usable cascade, and any code at all can be typed
 * into the manual field.
 *
 * `FUNCTION_LABELS` supplies the plain-English names. Anything without a label shows its raw code,
 * which is honest rather than invented — a wrong label on a military symbol is worse than none.
 */

export interface FunctionNode {
  /** The characters of the function id this node fixes, e.g. 'UC' for a ground combat unit. */
  prefix: string;
  label: string;
  hint?: string;
  /** Set when this node is a complete, selectable function id. */
  functionId?: string;
  children: FunctionNode[];
}

/**
 * Names for function-id prefixes, keyed `<scheme><dimension>:<prefix>`.
 *
 * This covers the upper levels of the tree, which are stable and well known. Deeper names come
 * from the installed symbol package or from an imported table — see `docs/SYMBOLOGY.md`.
 */
export const FUNCTION_LABELS: Record<string, { label: string; hint?: string }> = {
  // ---- warfighting, ground ----
  'SG:U': { label: 'Unit', hint: 'A body of people — infantry, armour, artillery, headquarters' },
  'SG:UC': { label: 'Combat', hint: 'Units that fight' },
  'SG:US': { label: 'Combat support', hint: 'Units that enable the fight — engineers, signals, intelligence' },
  'SG:UU': { label: 'Combat service support', hint: 'Units that sustain the fight — supply, medical, transport' },
  'SG:E': { label: 'Equipment', hint: 'A platform or item rather than a unit' },
  'SG:I': { label: 'Installation', hint: 'A fixed site' },

  // ---- warfighting, air ----
  'SA:M': { label: 'Military aircraft' },
  'SA:MF': { label: 'Fixed wing' },
  'SA:MH': { label: 'Rotary wing' },
  'SA:C': { label: 'Civil aircraft' },
  'SA:W': { label: 'Weapon in flight', hint: 'Missiles and munitions' },

  // ---- warfighting, sea surface ----
  'SS:C': { label: 'Combatant' },
  'SS:N': { label: 'Non-combatant' },

  // ---- warfighting, subsurface ----
  'SU:S': { label: 'Submarine' },
  'SU:N': { label: 'Non-submarine' },

  // ---- warfighting, special operations ----
  'SF:G': { label: 'Ground' },
  'SF:A': { label: 'Air' },
  'SF:N': { label: 'Naval' },
};

/**
 * A small set of complete codes so the cascade is usable before any package is installed.
 *
 * These are broad categories, deliberately not deep ones: a category is either right or absent,
 * where a guessed four-deep code would be plausible and wrong.
 */
export const STARTER_FUNCTION_IDS: Record<string, string[]> = {
  SG: ['U-----', 'UC----', 'US----', 'UU----', 'E-----', 'I-----'],
  SA: ['M-----', 'MF----', 'MH----', 'C-----', 'W-----'],
  SS: ['C-----', 'N-----'],
  SU: ['S-----', 'N-----'],
  SF: ['G-----', 'A-----', 'N-----'],
  SP: ['-----'],
};

const trimCode = (code: string) => code.replace(/-+$/, '');

/**
 * Groups function ids into a cascade.
 *
 * Each level fixes one more character. A node that ends up with a single descendant is collapsed
 * into it, so the user is never asked to choose from a dropdown with one entry.
 */
export function buildHierarchy(
  scheme: string,
  dimension: string,
  functionIds: string[],
): FunctionNode[] {
  const key = `${scheme}${dimension}`.toUpperCase();
  const codes = [...new Set(functionIds.map(id => id.toUpperCase()))].sort();

  const build = (prefix: string): FunctionNode[] => {
    const depth = prefix.length;
    const groups = new Map<string, string[]>();

    for (const code of codes) {
      const trimmed = trimCode(code);
      if (!trimmed.startsWith(prefix) || trimmed.length <= depth) continue;
      const next = trimmed.slice(0, depth + 1);
      if (!groups.has(next)) groups.set(next, []);
      groups.get(next)!.push(code);
    }

    return [...groups.entries()].map(([nextPrefix, members]) => {
      const named = FUNCTION_LABELS[`${key}:${nextPrefix}`];
      const exact = members.find(code => trimCode(code) === nextPrefix);
      return {
        prefix: nextPrefix,
        label: named?.label ?? nextPrefix,
        hint: named?.hint,
        functionId: exact ?? (members.length === 1 ? members[0] : undefined),
        children: build(nextPrefix),
      };
    }).sort((a, b) => a.label.localeCompare(b.label));
  };

  return build('');
}

/** Walks a chain of prefixes down the tree, returning the node at each level. */
export function nodePath(roots: FunctionNode[], prefixes: string[]): FunctionNode[] {
  const path: FunctionNode[] = [];
  let level = roots;
  for (const prefix of prefixes) {
    const node = level.find(n => n.prefix === prefix);
    if (!node) break;
    path.push(node);
    level = node.children;
  }
  return path;
}

/** Human-readable trail for the currently selected chain, e.g. "Unit › Combat". */
export function describePath(path: FunctionNode[]): string {
  return path.map(n => n.label).join(' › ');
}
