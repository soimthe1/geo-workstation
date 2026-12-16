import { useState } from 'react';
import { EyeOff, Layers, Mountain } from 'lucide-react';
import { Legend, ToolGuide, type LegendEntry } from '@/components/layout/ToolGuide';
import type { TerrainWorkspace } from '@/components/panels/useTerrainWorkspace';
import { SLOPE_CLASSES } from '@/cesium/TerrainGrid';
import { useWorkstationStore } from '@/store/workstationStore';
import { AreaOfInterestCard, ObserversCard } from './SharedControls';

interface SlopeSummary { bands: LegendEntry[]; steepest: number; median: number }

/**
 * Ground-truth tools: how hard is this terrain to cross, and what can be seen across it.
 *
 * Slope, dead ground and coverage all read the shared sampled grid, so they answer questions
 * about exactly the same patch of ground and can be compared against each other directly.
 */
export function GroundSection({ ws }: { ws: TerrainWorkspace }) {
  const setToast = useWorkstationStore(s => s.setToast);
  const [slope, setSlope] = useState<SlopeSummary | null>(null);
  const [dead, setDead] = useState<{ hiddenFraction: number } | null>(null);
  const [coverage, setCoverage] = useState<{ bands: LegendEntry[] } | null>(null);

  const runSlope = () => ws.run('Slope shading', async () => {
    const grid = await ws.sampleArea();
    if (!grid) return;
    const bands = await ws.manager!.analysis.showSlope(grid);

    const field = grid.slopeField();
    const sorted = Float32Array.from(field).sort();
    setSlope({
      bands: bands.map(b => ({ colour: b.colour, label: b.label, note: b.hint, fraction: b.fraction })),
      steepest: sorted[sorted.length - 1],
      median: sorted[Math.floor(sorted.length / 2)],
    });
  });

  const needObservers = () => {
    if (ws.observers.length) return true;
    setToast({ type: 'info', message: 'Place at least one observer first — Observers → Add observer.' });
    return false;
  };

  const runDeadGround = () => {
    if (!needObservers()) return;
    ws.run('Dead ground', async () => {
      const grid = await ws.sampleArea();
      if (!grid) return;
      const result = await ws.manager!.analysis.showDeadGround(grid, ws.observers, ws.targetHeight);
      setDead({ hiddenFraction: result.hiddenFraction });
      setCoverage(null);
    });
  };

  const runCoverage = () => {
    if (!needObservers()) return;
    ws.run('Coverage', async () => {
      const grid = await ws.sampleArea();
      if (!grid) return;
      const result = await ws.manager!.analysis.showCoverage(grid, ws.observers, ws.targetHeight);
      setCoverage({
        bands: result.bands.map(b => ({ colour: b.colour, label: b.label, fraction: b.fraction })),
      });
      setDead(null);
    });
  };

  const clearOverlays = () => {
    ws.manager?.analysis.clearOverlays();
    setSlope(null); setDead(null); setCoverage(null);
  };

  return (
    <>
      <AreaOfInterestCard ws={ws}/>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><Mountain size={14}/><b>Slope and trafficability</b></div>
        <ToolGuide
          answers="Where can vehicles actually go? Shades the ground by how steep it is, banded into the classes that decide what can cross it."
          steps={[
            'Set an area of interest above.',
            'Press "Shade slope". The map is painted with a colour per steepness band.',
            'Read the percentages below to see how much of the area falls in each band.',
            'Use it to spot the go and no-go ground before committing to a route.',
          ]}
          legend={SLOPE_CLASSES.map(c => ({
            colour: c.colour,
            label: `${c.label} (${c.max === Infinity ? 'over 35' : `up to ${c.max}`}°)`,
            note: c.hint,
          }))}
          caveats={[
            'Slope is measured across one cell, so it averages out anything narrower than the cell.',
            'Steepness is not the whole story: a gentle salt flat after rain stops vehicles that a 20° rock slope would not.',
          ]}
        />
        <div className="mt-2 flex gap-1">
          <button className="tool-button active flex-1" disabled={!!ws.busy} onClick={runSlope}
            title="Paint the area of interest by steepness">Shade slope</button>
          <button className="tool-button" onClick={clearOverlays} title="Remove all shading from the map">Clear</button>
        </div>
        {slope && (
          <>
            <div className="mt-2 grid grid-cols-2 gap-1">
              <span>Typical <b>{slope.median.toFixed(1)}°</b></span>
              <span>Steepest <b>{slope.steepest.toFixed(1)}°</b></span>
            </div>
            <Legend entries={slope.bands}/>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              {slope.bands[0].fraction! + slope.bands[1].fraction! > 0.8
                ? 'Mostly open going — routing here will be limited by distance, not by terrain.'
                : 'A significant share of this area is difficult or worse. Expect routes to bend around it.'}
            </p>
          </>
        )}
      </section>

      <ObserversCard ws={ws}/>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><EyeOff size={14}/><b>Dead ground</b></div>
        <ToolGuide
          answers="Where can something hide? Shades every piece of ground that not one of your observers can see."
          steps={[
            'Place your observers above, at the heights they will really be.',
            'Set what you are looking for — a 3 m vehicle is seen from further than bare ground.',
            'Press "Find dead ground". The hidden ground is painted red; everything unpainted is watched.',
            'Defensively, red is where an approach can be made unseen — cover it or patrol it.',
            'Offensively, red is your covered approach.',
          ]}
          legend={[
            { colour: [214, 69, 65], label: 'Dead ground', note: 'no observer can see it' },
            { colour: 'transparent', label: 'Unpainted', note: 'seen by at least one observer' },
          ]}
          caveats={[
            'Only terrain blocks the view here. Buildings, trees and crops are not modelled and will create dead ground that this does not show.',
            'Ground beyond the horizon counts as dead ground too, which is correct but can look alarming on a large area.',
          ]}
        />
        <div className="mt-2 flex gap-1">
          <button className="tool-button active flex-1" disabled={!!ws.busy} onClick={runDeadGround}
            title="Shade ground that no observer can see">Find dead ground</button>
          <button className="tool-button" onClick={clearOverlays} title="Remove all shading from the map">Clear</button>
        </div>
        {dead && (
          <div className="mt-2 rounded p-2" style={{ background: 'color-mix(in srgb, var(--danger) 15%, transparent)' }}>
            <b>{(dead.hiddenFraction * 100).toFixed(0)}% of the area is dead ground</b>
            <div className="mt-1" style={{ color: 'var(--muted)' }}>
              Hidden from all {ws.observers.length} observer{ws.observers.length === 1 ? '' : 's'} at their
              current heights. Raise an observer or add another and run it again to see the gap close.
            </div>
          </div>
        )}
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><Layers size={14}/><b>Multi-observer coverage</b></div>
        <ToolGuide
          answers="How well is the area watched? Counts how many observers can see each piece of ground, so single-observer ground and gaps stand out."
          steps={[
            'Place two or more observers above.',
            'Press "Map coverage".',
            'Green ground is seen by three or more, so losing one observer changes nothing.',
            'Yellow ground rests on a single pair of eyes — that is where a casualty or a fault opens a hole.',
            'Red is not covered at all. Move or add an observer and run it again to close it.',
          ]}
          legend={[
            { colour: [214, 69, 65], label: 'Not covered' },
            { colour: [245, 197, 66], label: 'Seen by 1', note: 'single point of failure' },
            { colour: [163, 210, 90], label: 'Seen by 2' },
            { colour: [66, 211, 146], label: 'Seen by 3 or more', note: 'robust' },
          ]}
          caveats={[
            'This counts lines of sight, not detection. Range, optics, weather and darkness are not modelled.',
            'Coverage runs one full sweep per observer, so ten observers take roughly ten times as long as one.',
          ]}
        />
        <div className="mt-2 flex gap-1">
          <button className="tool-button active flex-1" disabled={!!ws.busy} onClick={runCoverage}
            title="Shade the area by how many observers can see each part">Map coverage</button>
          <button className="tool-button" onClick={clearOverlays} title="Remove all shading from the map">Clear</button>
        </div>
        {coverage && (
          <>
            <Legend entries={coverage.bands}/>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              Dead ground and coverage paint the same layer, so running one replaces the other.
              Slope shading sits underneath and stays until cleared.
            </p>
          </>
        )}
      </section>
    </>
  );
}
