import { Footprints } from 'lucide-react';
import { HelpTip } from '@/components/layout/HelpTip';
import { useWorkstationStore } from '@/store/workstationStore';

/**
 * How much of a mover's history the map draws behind it.
 *
 * Aircraft have always had a trail — the CZML generator gives an airborne entity a `path`. Ground
 * movers deliberately have none, because a CZML path is drawn through the entity's own coordinates
 * and a correctly ground-clamped vehicle would trail a line buried under the hill it is driving
 * over. The side effect was that a convoy had no history at all: you could see where it was and
 * nothing about where it had been.
 *
 * So this is off by default and opt-in by *duration* rather than on/off. "The last twenty minutes"
 * is the question somebody actually has; "all of it" on a six-hour plan is a solid line that hides
 * the map underneath.
 */

/** Offered windows. The last is everything, for a short plan where that is what you want. */
const WINDOWS = [
  { minutes: 0, label: 'Off' },
  { minutes: 5, label: '5 min' },
  { minutes: 20, label: '20 min' },
  { minutes: 60, label: '1 hour' },
  { minutes: 100_000, label: 'All' },
] as const;

export function TrailControl() {
  const breadcrumbMinutes = useWorkstationStore(s => s.breadcrumbMinutes);
  const setBreadcrumbMinutes = useWorkstationStore(s => s.setBreadcrumbMinutes);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Footprints size={14} style={{ color: 'var(--muted)' }}/>
      <span className="text-2xs uppercase tracking-wide" style={{ color: 'var(--muted)' }}>Trails</span>

      <div className="flex flex-wrap gap-1">
        {WINDOWS.map(window => (
          <button
            key={window.minutes}
            className={`tool-button ${breadcrumbMinutes === window.minutes ? 'active' : ''}`}
            style={{ minHeight: 24, paddingInline: 8 }}
            aria-pressed={breadcrumbMinutes === window.minutes}
            onClick={() => setBreadcrumbMinutes(window.minutes)}
          >
            {window.label}
          </button>
        ))}
      </div>

      <HelpTip label="What a trail shows" title="Trails" align="start">
        <p>
          Draws where each mover has already been, up to this far back, following the ground rather
          than cutting through it.
        </p>
        <p>
          Aircraft already leave a trail in the air. This is the ground equivalent, and it has to
          be drawn separately because a line through a vehicle's own coordinates would be buried
          under the terrain it is driving over.
        </p>
        <p>
          Off by default. On a long plan, "All" is a solid line that hides the map underneath —
          which is why the choice is a duration rather than a switch.
        </p>
        <p>Trails follow the force colour, and are redrawn as the clock moves.</p>
      </HelpTip>
    </div>
  );
}
