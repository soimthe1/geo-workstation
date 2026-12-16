import { useEffect, useRef, useState } from 'react';
import { Home, Minus, Mountain, Plus } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';

/**
 * The navigation stack in the trailing corner of the map: compass, tilt, zoom, home.
 *
 * **Why this is written rather than installed.** The obvious answer is the `cesium-navigation`
 * plugin on GitHub, and it is the wrong answer here for three separate reasons, any one of which
 * would be enough. This install is air-gapped and takes no new npm dependency — that is the first
 * hard constraint of this project. The plugin is a pre-module-era bundle written against a CesiumJS
 * from around 2016 and unmaintained since; this application is on 1.144. And it ships its own DOM
 * and stylesheet, so it would ignore the token palette, the 13px type floor and the RTL mirroring
 * that every other control here obeys. What it actually does — read `camera.heading`, draw a dial,
 * rotate about the point in the middle of the screen — is the eighty lines below.
 *
 * **What it is for.** On a north-up map a compass is decoration. The moment somebody drags with
 * the right mouse button, or tilts to look at a ridgeline, north is no longer up and there is
 * nothing on screen saying so — and every bearing they then read off the map by eye is wrong.
 * This is the thing that says which way is north, and the thing that puts it back.
 */

export function MapCompass() {
  const [heading, setHeading] = useState(0);
  const [pitch, setPitch] = useState(-45);
  const [ready, setReady] = useState(false);
  const dial = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);

  /**
   * Polled off the render loop rather than from `camera.changed`.
   *
   * `camera.changed` only fires once the camera has moved by a percentage of the view, so a slow
   * deliberate rotation — exactly the case where somebody is watching the compass — moves the map
   * without moving the needle. `postRender` sees every frame; the threshold below is what keeps
   * that from re-rendering React sixty times a second.
   */
  useEffect(() => {
    const manager = CesiumManager.instance;
    if (!manager) return;
    setReady(true);

    const onPostRender = () => {
      const next = manager.camera.orientation();
      setHeading(previous => (Math.abs(next.heading - previous) > 0.4 ? next.heading : previous));
      setPitch(previous => (Math.abs(next.pitch - previous) > 0.4 ? next.pitch : previous));
    };
    manager.viewer.scene.postRender.addEventListener(onPostRender);
    return () => { manager.viewer.scene.postRender.removeEventListener(onPostRender); };
  }, []);

  if (!ready) return null;

  const camera = () => CesiumManager.instance?.camera;

  /** Turns a pointer position on the dial into the heading it points at. */
  const headingAt = (event: React.PointerEvent | PointerEvent) => {
    const box = dial.current?.getBoundingClientRect();
    if (!box) return 0;
    const x = event.clientX - (box.left + box.width / 2);
    const y = event.clientY - (box.top + box.height / 2);
    // Screen y grows downward, and a heading is measured clockwise from north, so the arguments
    // are (x, -y) rather than the usual (y, x).
    return (bearingDegrees(x, -y) + 360) % 360;
  };

  const startDrag = (event: React.PointerEvent) => {
    // A press without a drag is "put me back to north", which is what the dial is for nine times
    // out of ten. The drag only takes over once the pointer actually moves.
    const origin = headingAt(event);
    let moved = false;
    dragging.current = true;
    (event.target as Element).setPointerCapture(event.pointerId);

    const onMove = (move: PointerEvent) => {
      const delta = headingAt(move) - origin;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      // Dragging the dial turns the *map*, so the heading moves opposite to the pointer — the
      // needle stays under the finger, which is how a real bezel behaves.
      camera()?.setOrientation(heading - delta, pitch);
    };
    const onUp = () => {
      dragging.current = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (!moved) camera()?.resetNorth();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Normalised for display: Cesium reports a north-up camera as 359.9999°, which rounds to "360"
  // and reads as a fault rather than as north.
  const shown = Math.round(heading) % 360;
  const north = Math.abs(((heading + 180) % 360) - 180) < 0.5;

  return (
    <div className="flex flex-col items-end gap-1.5">
      {/* --------------------------------------------------------------- the dial */}
      {/* Hidden on a phone-sized window, where 48px of dial costs more map than it is worth. The
          buttons below stay — they are the ones somebody reaches for on a small screen. */}
      <button
        className="map-glass hidden rounded-full sm:block"
        style={{
          borderColor: 'var(--border)', height: 48, width: 48, padding: 0,
          cursor: 'grab', touchAction: 'none',
        }}
        title={north
          ? 'North is up. Drag to turn the map.'
          : `Map is turned ${shown}° — press to face north, or drag to turn it`}
        aria-label={`Compass, heading ${shown} degrees. Press to face north.`}
        onPointerDown={startDrag}
      >
        <svg ref={dial} viewBox="0 0 48 48" width={48} height={48}>
          {/* The dial turns with the map; everything inside it is drawn north-up. */}
          <g transform={`rotate(${-heading} 24 24)`}>
            <circle cx={24} cy={24} r={20} fill="none" stroke="var(--border)" strokeWidth={1}/>
            {/*
              No tick at north — the letter goes there instead. The first attempt put the N on the
              rim above the ring, where it was clipped by the button's own round edge and read as a
              white smudge on the needle. Everything now lives inside the circle.
            */}
            {[45, 90, 135, 180, 225, 270, 315].map(angle => (
              <line
                key={angle}
                x1={24} y1={4} x2={24} y2={angle % 90 === 0 ? 7.5 : 6}
                stroke="var(--muted)" strokeWidth={angle % 90 === 0 ? 1.4 : 1}
                transform={`rotate(${angle} 24 24)`}
              />
            ))}
            {/* The north arrow. Colour alone never carries meaning here — the letter N does the
                saying, and the shape is a second cue for anyone who cannot tell the two apart. */}
            <path d="M24 15.5 L27.5 27 L24 24 L20.5 27 Z" fill="var(--danger)"/>
            <path d="M24 38 L20.5 26.5 L24 29.5 L27.5 26.5 Z" fill="var(--muted)" opacity={0.6}/>
            <text
              x={24} y={13} textAnchor="middle" fontSize={9} fontWeight={700}
              fill="var(--text)" style={{ fontFamily: 'ui-monospace, monospace' }}
            >N</text>
          </g>
        </svg>
      </button>

      {/* --------------------------------------------------------------- tilt and zoom */}
      <div
        role="group" aria-label="Map navigation"
        className="map-glass flex flex-col overflow-hidden rounded-lg"
        style={{ borderColor: 'var(--border)' }}
      >
        <button
          className="icon-button" style={{ borderRadius: 0 }}
          title={`Tilt towards the horizon (now ${Math.round(-pitch)}° down)`}
          aria-label="Tilt towards the horizon"
          onClick={() => camera()?.tiltBy(15)}
        >
          <Mountain size={14}/>
        </button>
        <button
          className="icon-button" style={{ borderRadius: 0 }}
          title="Look straight down"
          aria-label="Look straight down"
          onClick={() => camera()?.tiltBy(-15)}
        >
          {/* A flipped mountain reads as "back to the map view" without needing a second glyph. */}
          <Mountain size={14} style={{ transform: 'scaleY(-1)' }}/>
        </button>
        <div className="divider-x"/>
        <button
          className="icon-button" style={{ borderRadius: 0 }}
          title="Zoom in" aria-label="Zoom in"
          onClick={() => camera()?.zoomIn()}
        >
          <Plus size={14}/>
        </button>
        <button
          className="icon-button" style={{ borderRadius: 0 }}
          title="Zoom out" aria-label="Zoom out"
          onClick={() => camera()?.zoomOut()}
        >
          <Minus size={14}/>
        </button>
        <div className="divider-x"/>
        <button
          className="icon-button" style={{ borderRadius: 0 }}
          title="Back to the whole area of operations"
          aria-label="Home view"
          onClick={() => void camera()?.home()}
        >
          <Home size={14}/>
        </button>
      </div>
    </div>
  );
}

/** `Math.atan2` in degrees, named so the argument order stays explained where it is used. */
function bearingDegrees(x: number, y: number) {
  return (Math.atan2(x, y) * 180) / Math.PI;
}
