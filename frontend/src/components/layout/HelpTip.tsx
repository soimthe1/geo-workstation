import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CircleHelp, X } from 'lucide-react';

/**
 * Guidance on demand: a question mark that opens a small popover.
 *
 * Every panel in this application used to explain itself in permanent prose — a paragraph under
 * each heading, a numbered list under each title. That was the right instinct (the operator is not
 * a GIS specialist and nothing should be a guess) and the wrong shape: a panel 360px wide filled
 * with explanation pushes the controls off the bottom of the screen, and an explanation you have
 * already read twenty times is noise.
 *
 * So the words are kept — every one of them — and moved behind a control. The panel is dense for
 * the person who knows it, and complete for the person who does not.
 *
 * The popover closes on Escape and on a click elsewhere, because a help bubble that traps you is
 * worse than no help at all.
 */
export function HelpTip({ title, label, children, align = 'end', text, textWhenOpen }: {
  /** Heading inside the popover. */
  title?: string;
  /** Accessible name for the trigger. Say what it explains, not "help". */
  label: string;
  children: ReactNode;
  /** Which edge the popover hangs from. `start` for a control near the trailing edge. */
  align?: 'start' | 'end';
  /** Optional visible label beside the icon, for a trigger that needs to name itself. */
  text?: string;
  /** What that label reads while the popover is open. Defaults to `text`. */
  textWhenOpen?: string;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);

  return (
    <span ref={root} className="relative inline-flex shrink-0">
      <button
        className={text ? 'tool-button' : 'rail-button'}
        style={text ? { minHeight: 22, paddingInline: 6 } : { height: 20, width: 20 }}
        title={label}
        aria-label={text ? undefined : label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(value => !value)}
      >
        <CircleHelp size={13} style={{ color: 'var(--accent)' }}/>
        {text && <span style={{ color: 'var(--accent)' }}>{(open && textWhenOpen) || text}</span>}
      </button>

      {open && (
        <div
          id={id}
          role="dialog"
          aria-label={title ?? label}
          className="panel brand-popover absolute top-6 z-50 w-72 rounded-md border p-2.5"
          style={{
            borderColor: 'var(--border)',
            [align === 'end' ? 'right' : 'left']: 0,
          } as React.CSSProperties}
        >
          <div className="mb-1 flex items-start gap-2">
            {title && <strong className="min-w-0 flex-1 text-xs">{title}</strong>}
            <button
              className="rail-button ms-auto"
              style={{ height: 20, width: 20 }}
              title="Close"
              onClick={() => setOpen(false)}
            >
              <X size={12}/>
            </button>
          </div>
          <div className="space-y-1.5 text-2xs leading-relaxed" style={{ color: 'var(--muted)' }}>
            {children}
          </div>
        </div>
      )}
    </span>
  );
}
