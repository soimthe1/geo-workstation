/**
 * Deciding what to tell the model about the workspace.
 *
 * Kept apart from the gathering itself so it is pure: no Cesium, no fetch, no browser globals.
 * That makes the selection rules directly testable, which matters because they decide whether a
 * request like "move ALPHA to the ridge" can be answered at all.
 */
export interface ContextSymbol {
  id: string;
  /** What the operator typed in the Designation field. Empty if they left it blank. */
  designation: string;
  /** Plain-English reading of the code, so an unnamed symbol is still describable. */
  description: string;
  sidc: string;
  longitude: number;
  latitude: number;
}

/**
 * How much of the workspace is worth describing.
 *
 * Sending everything is fine with a dozen symbols and actively harmful with two hundred: the
 * prompt balloons, and a local model's attention is spread across hundreds of objects the request
 * never mentions. These caps keep the description in proportion; the selection below decides what
 * earns a place.
 */
export const CONTEXT_LIMITS = { symbols: 40, models: 60, places: 150, drawnRoutes: 20 };

/**
 * Chooses which symbols to describe when there are more than fit.
 *
 * Named symbols come first, because a name is the only handle a request can use — "move ALPHA to
 * the ridge" is unanswerable if ALPHA was left out. Beyond that, nearest to what the operator is
 * looking at, because that is what they are most likely to be talking about.
 */
export function prioritiseSymbols(
  symbols: ContextSymbol[],
  view: { longitude: number; latitude: number } | null,
  limit = CONTEXT_LIMITS.symbols,
): ContextSymbol[] {
  const distance = (symbol: ContextSymbol) => {
    if (!view) return 0;
    // Squared degrees is enough to rank by; this is an ordering, not a measurement.
    const dx = symbol.longitude - view.longitude;
    const dy = symbol.latitude - view.latitude;
    return dx * dx + dy * dy;
  };

  return [...symbols]
    .sort((a, b) => {
      const named = Number(Boolean(b.designation)) - Number(Boolean(a.designation));
      if (named) return named;
      return distance(a) - distance(b);
    })
    .slice(0, limit);
}

