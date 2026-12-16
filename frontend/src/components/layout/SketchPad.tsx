import { useEffect, useRef, useState } from 'react';
import { Eraser, Highlighter, Undo2, X } from 'lucide-react';
import { HelpTip } from '@/components/layout/HelpTip';
import { useWorkstationStore } from '@/store/workstationStore';

/**
 * A sheet of acetate over the map.
 *
 * Somebody standing at a tablet with a stylus wants to circle a thing, draw an arrow, and wipe it
 * — during a brief, in a conversation, at the speed of talking. That is a different act from
 * *drawing on the map*, which produces a feature with coordinates that is selected, edited, saved,
 * exported and reasoned about. Conflating the two would mean every scribble became data somebody
 * has to clean up later.
 *
 * So this is deliberately, aggressively ephemeral. It is a plain 2D canvas in **screen space**,
 * with no Cesium in it at all:
 *
 *   - nothing here is a feature, a layer, an entity or a drawing
 *   - nothing enters the undo stack, the layer tree, a workspace or an export
 *   - a stroke is pixels on a canvas, not a position on the Earth
 *
 * The screen-space choice is the honest one for a scratch pad, and it has a visible consequence:
 * strokes do not follow the map when you pan. That is the right trade for a sheet of acetate —
 * you draw, you talk, you wipe — and pretending otherwise would need every stroke georeferenced,
 * which is the feature this one exists *not* to be.
 *
 * Stylus pressure varies the stroke width where the device reports it, so it feels like a pen on
 * hardware that has one and like a marker on hardware that does not.
 */

/** Colours offered. Deliberately not the affiliation tokens — a scribble does not mean a side. */
const INKS = [
  { name: 'Yellow', value: '#ffd54a' },
  { name: 'Cyan', value: '#4dd0e1' },
  { name: 'Magenta', value: '#f06292' },
  { name: 'White', value: '#ffffff' },
] as const;

const WIDTHS = [
  { label: 'Fine', value: 2 },
  { label: 'Medium', value: 4 },
  { label: 'Broad', value: 9 },
] as const;

interface Point { x: number; y: number; pressure: number }
interface Stroke { points: Point[]; colour: string; width: number }

export function SketchPad() {
  const sketching = useWorkstationStore(s => s.sketching);
  const setSketching = useWorkstationStore(s => s.setSketching);

  const canvas = useRef<HTMLCanvasElement>(null);
  /**
   * Strokes are held in a ref, not in state.
   *
   * A pointer move fires far faster than React can render, and putting the stroke in state would
   * re-render the whole overlay on every sample. The canvas is drawn imperatively; React only
   * renders the toolbar.
   */
  const strokes = useRef<Stroke[]>([]);
  const current = useRef<Stroke | null>(null);

  const [colour, setColour] = useState<string>(INKS[0].value);
  const [width, setWidth] = useState<number>(WIDTHS[1].value);
  /** Only so the toolbar's Undo can disable itself; the strokes themselves stay in the ref. */
  const [count, setCount] = useState(0);

  // ------------------------------------------------------------------ drawing

  const redraw = () => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;

    context.clearRect(0, 0, element.width, element.height);
    context.lineCap = 'round';
    context.lineJoin = 'round';

    for (const stroke of [...strokes.current, ...(current.current ? [current.current] : [])]) {
      context.strokeStyle = stroke.colour;
      // A dark halo under the ink. Yellow on snowfield imagery and yellow on a dark lake are very
      // different amounts of readable, and a scratch pad that vanishes over pale ground is no use.
      context.shadowColor = 'rgba(0,0,0,0.65)';
      context.shadowBlur = 3;

      for (let i = 1; i < stroke.points.length; i++) {
        const from = stroke.points[i - 1];
        const to = stroke.points[i];
        context.beginPath();
        // Width is set per segment so pressure can vary along one stroke rather than only between
        // strokes, which is what makes a stylus feel like a pen.
        context.lineWidth = stroke.width * (0.35 + to.pressure * 1.3);
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        context.stroke();
      }
    }
    context.shadowBlur = 0;
  };

  /**
   * Matches the backing store to the element's size and the display's pixel ratio.
   *
   * Without the ratio, a stroke on a high-density tablet is drawn at half resolution and looks
   * soft next to everything else on screen.
   */
  const resize = () => {
    const element = canvas.current;
    if (!element) return;
    const ratio = window.devicePixelRatio || 1;
    const bounds = element.getBoundingClientRect();
    element.width = Math.round(bounds.width * ratio);
    element.height = Math.round(bounds.height * ratio);
    const context = element.getContext('2d');
    context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    redraw();
  };

  useEffect(() => {
    if (!sketching) return;
    resize();
    const observer = new ResizeObserver(resize);
    if (canvas.current) observer.observe(canvas.current);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sketching]);

  // Escape leaves sketch mode, matching every other exclusive mode in the application.
  useEffect(() => {
    if (!sketching) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSketching(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sketching, setSketching]);

  if (!sketching) return null;

  const pointFrom = (event: React.PointerEvent): Point => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: event.clientX - bounds.left,
      y: event.clientY - bounds.top,
      // A mouse reports 0 or 0.5 depending on the browser; a stylus reports what it is told. The
      // floor keeps a mouse line at a sensible constant width instead of hairline-thin.
      pressure: event.pressure > 0 && event.pressure !== 0.5 ? event.pressure : 0.5,
    };
  };

  return (
    <>
      <canvas
        ref={canvas}
        className="z-40"
        // `width`/`height` are set explicitly because a canvas is a *replaced* element: with
        // `inset: 0` and no width it is over-constrained, the browser drops `right`/`bottom`, and
        // the pad renders at its intrinsic 300x150 in the corner of the map. Everything still
        // looked right — the toolbar appeared, strokes were captured inside that little box — so
        // the symptom was "drawing on the map does nothing", 300px away from where it worked.
        //
        // `touchAction: none` stops the browser treating a stylus drag as a scroll gesture, which
        // on a tablet otherwise pans the page instead of drawing a line.
        style={{
          position: 'absolute', inset: 0, width: '100%', height: '100%',
          touchAction: 'none', cursor: 'crosshair',
        }}
        aria-label="Sketch layer"
        onPointerDown={event => {
          (event.target as HTMLCanvasElement).setPointerCapture(event.pointerId);
          current.current = { points: [pointFrom(event)], colour, width };
        }}
        onPointerMove={event => {
          if (!current.current) return;
          current.current.points.push(pointFrom(event));
          redraw();
        }}
        onPointerUp={() => {
          if (current.current && current.current.points.length > 1) {
            strokes.current.push(current.current);
            setCount(strokes.current.length);
          }
          current.current = null;
          redraw();
        }}
        onPointerLeave={() => {
          // A stroke abandoned off the edge is still a stroke; dropping it would lose work the
          // operator can see on screen.
          if (current.current && current.current.points.length > 1) {
            strokes.current.push(current.current);
            setCount(strokes.current.length);
          }
          current.current = null;
          redraw();
        }}
      />

      {/* The toolbar sits at the bottom of the map, clear of both heads-up corners. */}
      <div
        className="panel absolute bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2
                   rounded-md border px-2.5 py-1.5 shadow-xl"
        style={{ borderColor: 'var(--border)' }}
      >
        <Highlighter size={14} style={{ color: colour }}/>

        <div className="flex gap-1">
          {INKS.map(ink => (
            <button
              key={ink.value}
              title={ink.name}
              aria-label={ink.name}
              aria-pressed={colour === ink.value}
              className="rounded"
              style={{
                height: 20, width: 20, background: ink.value,
                border: colour === ink.value ? '2px solid var(--text)' : '1px solid var(--border)',
              }}
              onClick={() => setColour(ink.value)}
            />
          ))}
        </div>

        <div className="divider-y my-1"/>

        <div className="flex gap-1">
          {WIDTHS.map(option => (
            <button
              key={option.value}
              className={`tool-button ${width === option.value ? 'active' : ''}`}
              style={{ minHeight: 24, paddingInline: 8 }}
              aria-pressed={width === option.value}
              onClick={() => setWidth(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="divider-y my-1"/>

        <button
          className="tool-button" style={{ minHeight: 24 }}
          disabled={count === 0}
          title="Undo the last stroke"
          onClick={() => { strokes.current.pop(); setCount(strokes.current.length); redraw(); }}
        >
          <Undo2 size={13}/>
        </button>
        <button
          className="tool-button" style={{ minHeight: 24 }}
          disabled={count === 0}
          title="Wipe every stroke"
          onClick={() => { strokes.current = []; setCount(0); redraw(); }}
        >
          <Eraser size={13}/>Clear
        </button>

        <HelpTip label="What the sketch layer is" title="Sketch" align="start">
          <p>
            A sheet of acetate over the map. Draw with a finger, a stylus or the mouse; a stylus
            that reports pressure varies the line width.
          </p>
          <p>
            <b>Nothing here is saved.</b> A stroke is not a feature, not a layer, not in the undo
            stack, and not in any export. Leaving sketch mode keeps what you drew; <b>Clear</b>
            wipes it; closing the application loses it. That is the point — it is for talking over
            a map, not for recording anything.
          </p>
          <p>
            Strokes are drawn on the screen, not on the ground, so they stay put when the map moves
            underneath them.
          </p>
          <p>Press <kbd>Esc</kbd> to put the pen down and go back to using the map.</p>
        </HelpTip>

        <div className="divider-y my-1"/>

        <button
          className="tool-button" style={{ minHeight: 24 }}
          title="Put the pen down (Esc)"
          onClick={() => setSketching(false)}
        >
          <X size={13}/>Done
        </button>
      </div>
    </>
  );
}
