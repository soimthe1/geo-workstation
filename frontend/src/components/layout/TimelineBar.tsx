import { Pause, Play, RotateCcw, SkipBack, SkipForward } from 'lucide-react';
import { useEffect, useState } from 'react';
import * as Cesium from 'cesium';
import { CesiumManager } from '@/cesium/CesiumManager';
import { SPEED_OPTIONS, speedLabel } from '@/cesium/playbackSpeed';
import { useWorkstationStore } from '@/store/workstationStore';

interface ClockReadout {
  iso: string;
  progress: number;
}

const EMPTY_READOUT: ClockReadout = { iso: '', progress: 0 };

/**
 * Cesium's clock ticks once per rendered frame. Sampling it into React state on every tick
 * would re-render this bar ~60 times a second, so we coalesce to at most one update per
 * animation frame and skip the update entirely when the displayed second has not changed.
 */
function useClockReadout(enabled: boolean): ClockReadout {
  const [readout, setReadout] = useState<ClockReadout>(EMPTY_READOUT);

  useEffect(() => {
    const manager = CesiumManager.instance;
    if (!enabled || !manager) return;

    const clock = manager.viewer.clock;
    let frameRequested = false;
    let lastIso = '';

    const sample = () => {
      frameRequested = false;
      const iso = Cesium.JulianDate.toIso8601(clock.currentTime, 0);
      if (iso === lastIso) return;
      lastIso = iso;

      const start = Cesium.JulianDate.toDate(clock.startTime).getTime();
      const stop = Cesium.JulianDate.toDate(clock.stopTime).getTime();
      const now = Cesium.JulianDate.toDate(clock.currentTime).getTime();
      const progress = stop > start ? Math.max(0, Math.min(100, ((now - start) / (stop - start)) * 100)) : 0;

      setReadout({ iso, progress });
    };

    const onTick = () => {
      if (frameRequested) return;
      frameRequested = true;
      requestAnimationFrame(sample);
    };

    clock.onTick.addEventListener(onTick);
    sample();

    return () => {
      clock.onTick.removeEventListener(onTick);
    };
  }, [enabled]);

  return readout;
}

export function TimelineBar() {
  const timelineVisible = useWorkstationStore(s => s.timelineVisible);
  const scenarioSpeed = useWorkstationStore(s => s.scenarioSpeed);
  const setScenarioSpeed = useWorkstationStore(s => s.setScenarioSpeed);
  const setScenarioPlaying = useWorkstationStore(s => s.setScenarioPlaying);
  const { iso, progress } = useClockReadout(timelineVisible);

  if (!timelineVisible) return null;

  const scenario = () => CesiumManager.instance?.scenario;
  const play = () => { scenario()?.play(); setScenarioPlaying(true); };
  const pause = () => { scenario()?.pause(); setScenarioPlaying(false); };

  return (
    <div
      className="panel flex shrink-0 items-center gap-1 rounded border px-3"
      style={{ height: 'var(--h-timeline)', borderColor: 'var(--border)' }}
    >
      <button className="rail-button" title="Restart" onClick={() => scenario()?.restart()}><RotateCcw size={15}/></button>
      <button className="rail-button" title="Back 1 minute" onClick={() => scenario()?.step(-60)}><SkipBack size={15}/></button>
      {/* Play is the primary transport control and is weighted accordingly. */}
      <button
        className="rail-button"
        title="Play"
        onClick={play}
        style={{ background: 'color-mix(in srgb, var(--accent) 22%, transparent)', color: 'var(--accent)' }}
      >
        <Play size={16}/>
      </button>
      <button className="rail-button" title="Pause" onClick={pause}><Pause size={15}/></button>
      <button className="rail-button" title="Forward 1 minute" onClick={() => scenario()?.step(60)}><SkipForward size={15}/></button>

      <div className="divider-y mx-2 my-3"/>

      <select
        className="input shrink-0"
        style={{ width: 168 }}
        value={scenarioSpeed}
        title="Playback speed"
        onChange={event => {
          const multiplier = Number(event.target.value);
          setScenarioSpeed(multiplier);
          scenario()?.setSpeed(multiplier);
        }}
      >
        {SPEED_OPTIONS.map(value => (
          <option key={value} value={value}>{speedLabel(value)}</option>
        ))}
      </select>

      <div
        className="mx-3 h-1.5 flex-1 overflow-hidden rounded-full"
        style={{ background: 'var(--panel2)' }}
        role="progressbar"
        aria-valuenow={Math.round(progress)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Scenario progress"
      >
        <div className="h-full rounded-full" style={{ width: `${progress}%`, background: 'var(--accent)' }}/>
      </div>

      <span className="shrink-0 font-mono text-xs" style={{ color: iso ? 'var(--text)' : 'var(--muted)' }}>
        {iso || 'No temporal clock loaded'}
      </span>
    </div>
  );
}
