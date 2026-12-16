/**
 * Playback speed, defined once so the transport bar and the clock cannot disagree.
 *
 * A multiplier is *scenario seconds per real second*. 1x is real time: a forty-minute move takes
 * forty minutes to watch. Planning scenarios routinely span hours, so the list runs well past the
 * handful of small factors a video player needs — without 60x and above there is no honest value
 * the selector could show for a scenario the generator intends to play at a minute per second.
 *
 * This matters because it was the root of a real defect. The backend suggests 60x in the CZML
 * document packet; Cesium's Viewer copies the tracked data source's clock — multiplier included —
 * into `viewer.clock`. The selector, which only ever held 1x, then disagreed with the clock by a
 * factor of sixty, and picking "2x" made playback thirty times *slower*. The fix is ownership:
 * the application sets the multiplier, the selector always shows what the clock is actually doing,
 * and any speed the scenario suggests has to be representable here.
 */
export const SPEED_OPTIONS = [0.25, 0.5, 1, 2, 5, 10, 30, 60, 120, 300, 600] as const;

/** The default when a scenario suggests nothing: real time. */
export const DEFAULT_SPEED = 1;

/** How much scenario time one second of watching covers, in words. */
export function speedLabel(multiplier: number): string {
  const suffix = multiplier < 1 ? ' (slow motion)'
    : multiplier === 1 ? ' (real time)'
    : multiplier < 60 ? ` (${multiplier} s/s)`
    : multiplier < 3600 ? ` (${round(multiplier / 60)} min/s)`
    : ` (${round(multiplier / 3600)} h/s)`;
  return `${multiplier}x${suffix}`;
}

const round = (value: number) => Number(value.toFixed(2));

/**
 * The nearest offered speed to an arbitrary one.
 *
 * Nearest is measured in ratio rather than difference, because these values are logarithmic: 45
 * is much closer to 60 than to 30 by subtraction, but sits almost exactly between them in the
 * sense that matters to someone watching.
 */
export function nearestSpeed(multiplier: number): number {
  if (!Number.isFinite(multiplier) || multiplier <= 0) return DEFAULT_SPEED;
  let best = SPEED_OPTIONS[0] as number;
  let bestDistance = Infinity;
  for (const option of SPEED_OPTIONS) {
    const distance = Math.abs(Math.log(multiplier / option));
    if (distance < bestDistance) { bestDistance = distance; best = option; }
  }
  return best;
}

/**
 * A speed that plays a scenario of the given length in roughly the target watching time.
 *
 * Used when a scenario carries no suggestion of its own. Snapping to the offered list keeps the
 * selector truthful — it never has to display a value it cannot represent.
 */
export function speedForDuration(scenarioSeconds: number, targetWatchSeconds = 60): number {
  if (!Number.isFinite(scenarioSeconds) || scenarioSeconds <= 0) return DEFAULT_SPEED;
  return nearestSpeed(scenarioSeconds / targetWatchSeconds);
}
