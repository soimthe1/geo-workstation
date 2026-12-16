import { HelpTip } from '@/components/layout/HelpTip';

export interface LegendEntry {
  colour: readonly [number, number, number] | string;
  label: string;
  note?: string;
  /** Optional share of the analysed area, 0–1, shown as a percentage. */
  fraction?: number;
}

interface ToolGuideProps {
  /** The operational question this tool answers, in plain language. Always visible. */
  answers: string;
  /** Numbered, do-this-then-that instructions. */
  steps: string[];
  /** What the colours on the map mean once the tool has run. */
  legend?: LegendEntry[];
  /** Things that will produce a misleading answer if ignored. */
  caveats?: string[];
}

const swatch = (colour: LegendEntry['colour']) =>
  typeof colour === 'string' ? colour : `rgb(${colour[0]},${colour[1]},${colour[2]})`;

/**
 * Per-tool explanation: what it answers, how to run it, how to read the result.
 *
 * The analysis tools are useless to anyone who is not already a GIS or mission-planning
 * specialist unless the panel says what each one is for and how its output should be read, so
 * every tool carries one of these rather than a bare button.
 *
 * All of it now lives in a popover. Eight tools each printing a sentence, a numbered list, a
 * colour key and a list of caveats made a tab that scrolled for pages; the words are unchanged,
 * they are simply asked for. The trigger keeps reading "How to use this" and "Hide guidance"
 * because that is what the browser suite looks for, and because those are the right words.
 */
export function ToolGuide({ answers, steps, legend, caveats }: ToolGuideProps) {
  // Wrapped in a block so the trigger takes a line of its own. Inline, it shared a row with
  // whatever button followed it and the two ran into each other.
  return (
    <div className="mb-1 mt-0.5">
    <HelpTip
      label="Show step-by-step instructions and how to read the result"
      text="How to use this"
      textWhenOpen="Hide guidance"
      title="How to use this"
      align="start"
    >
      <p style={{ color: 'var(--text)' }}>{answers}</p>

      <div className="pt-1 font-semibold" style={{ color: 'var(--text)' }}>Steps</div>
      <ol className="list-decimal space-y-1 ps-4">
        {steps.map(step => <li key={step}>{step}</li>)}
      </ol>

      {legend?.length ? (
        <>
          <div className="pt-1 font-semibold" style={{ color: 'var(--text)' }}>Reading the map</div>
          <ul className="space-y-1">
            {legend.map(entry => (
              <li key={entry.label} className="flex items-start gap-1.5">
                <span
                  className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-sm"
                  style={{ background: swatch(entry.colour) }}
                />
                <span className="min-w-0 flex-1">
                  <b style={{ color: 'var(--text)' }}>{entry.label}</b>
                  {entry.fraction != null && ` — ${(entry.fraction * 100).toFixed(0)}%`}
                  {entry.note && <span> · {entry.note}</span>}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {caveats?.length ? (
        <>
          <div className="pt-1 font-semibold" style={{ color: 'var(--warning)' }}>Watch out for</div>
          <ul className="list-disc space-y-1 ps-4">
            {caveats.map(caveat => <li key={caveat}>{caveat}</li>)}
          </ul>
        </>
      ) : null}
    </HelpTip>
    </div>
  );
}

/**
 * The colour key for a result that is already on the map.
 *
 * Distinct from the guidance above and deliberately *not* behind a popover: this describes what
 * the operator is looking at right now, so hiding it would mean reading a shaded map by memory.
 * Guidance is what you consult once; a legend is what you read while working.
 */
export function Legend({ entries }: { entries: LegendEntry[] }) {
  if (!entries.length) return null;
  return (
    <ul className="mt-1 space-y-1 text-2xs">
      {entries.map(entry => (
        <li key={entry.label} className="flex items-start gap-1.5">
          <span
            className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-sm"
            style={{ background: swatch(entry.colour) }}
          />
          <span className="min-w-0 flex-1">
            <b>{entry.label}</b>
            {entry.fraction != null && (
              <span style={{ color: 'var(--muted)' }}> — {(entry.fraction * 100).toFixed(0)}%</span>
            )}
            {entry.note && <span style={{ color: 'var(--muted)' }}> · {entry.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
