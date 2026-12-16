import { useEffect, useState } from 'react';
import * as Cesium from 'cesium';
import { Clock, Play } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { speedLabel } from '@/cesium/playbackSpeed';
import { useWorkstationStore } from '@/store/workstationStore';

/**
 * Scenario time, over the map.
 *
 * When a plan is playing, the time it is playing *at* is the single most important number on
 * screen, and it belongs where the operator is already looking rather than in a bar at the bottom
 * edge. The transport controls stay where they are; this is a readout, not a second control.
 *
 * It sits on the leading edge rather than the trailing one so it can never land underneath the
 * "Open Panel" affordance, which appears in the opposite corner whenever the inspector is closed.
 *
 * Sampled on Cesium's tick and coalesced to one animation frame, then skipped entirely when the
 * displayed second has not changed — otherwise this re-renders sixty times a second over the
 * scene it is meant to sit quietly on top of.
 */
export function MapClockChip() {
  const timelineVisible = useWorkstationStore(s => s.timelineVisible);
  const scenarioSpeed = useWorkstationStore(s => s.scenarioSpeed);
  const playing = useWorkstationStore(s => s.scenarioPlaying);
  const [clock, setClock] = useState<{ time: string; date: string } | null>(null);

  useEffect(() => {
    const manager = CesiumManager.instance;
    if (!timelineVisible || !manager) { setClock(null); return; }

    const viewerClock = manager.viewer.clock;
    let queued = false;
    let last = '';

    const sample = () => {
      queued = false;
      const iso = Cesium.JulianDate.toIso8601(viewerClock.currentTime, 0);
      if (iso === last) return;
      last = iso;
      setClock({ time: iso.slice(11, 19), date: iso.slice(0, 10) });
    };
    const onTick = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(sample);
    };

    viewerClock.onTick.addEventListener(onTick);
    sample();
    // Braced, not concise: Cesium's `removeEventListener` returns a boolean, and a concise
    // arrow would make this cleanup a `() => boolean`, which React's EffectCallback rejects.
    return () => { viewerClock.onTick.removeEventListener(onTick); };
  }, [timelineVisible]);

  if (!timelineVisible || !clock) return null;

  return (
    <div
      // Positioned by the leading-edge cluster in App, not by itself. It shares that corner
      // with the search box, and two controls each holding their own absolute offsets is how
      // the previous shell ended up with every panel encoding the others' sizes.
      className="map-glass pointer-events-none flex items-center gap-3 rounded-lg px-3 py-2"
      aria-label="Scenario time"
    >
      <Clock size={16} style={{ color: 'var(--muted)' }}/>
      <div>
        <div className="text-2xs uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
          Scenario time
        </div>
        <div className="font-mono text-sm font-semibold leading-tight">{clock.time}Z</div>
        <div className="font-mono text-2xs leading-tight" style={{ color: 'var(--muted)' }}>
          {clock.date}
        </div>
      </div>
      <span
        className="flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs"
        style={{
          background: playing ? 'color-mix(in srgb, var(--success) 22%, transparent)' : 'var(--panel2)',
          color: playing ? 'var(--success)' : 'var(--muted)',
        }}
        title={playing ? 'Playing' : 'Paused'}
      >
        <Play size={10}/>{speedLabel(scenarioSpeed).split(' ')[0]}
      </span>
    </div>
  );
}
