import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import * as Cesium from 'cesium';
import { ChevronDown, ChevronUp, GanttChartSquare } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import {
  buildGanttModel, playheadFraction, resizeTask, shiftTaskStart,
  type GanttBar, type GanttModel, type GanttTrack,
} from './ganttModel';
import { HelpTip } from '@/components/layout/HelpTip';
import { SIDE_COLOUR } from './EntityList';
import type { ScenarioSide } from '@/types/domain';

/**
 * The mission timeline: one track per mover, one bar per task.
 *
 * Every bar is derived from the compiled waypoints — each one carries `metadata.task`, the index
 * of the action that produced it. Nothing here is authored; the timeline is a picture of the plan
 * the compiler produced.
 *
 * **Dragging therefore edits the action, not the picture.** Moving a bar's body changes when the
 * action starts, which between actions means the *delay* before it — expressed as a `hold`,
 * because that is the word the task language already has. Dragging a bar's trailing edge changes
 * how long the action takes: `minutes` for a timed action, and speed for a move, since a move's
 * duration is distance ÷ speed and the drag cannot move where the leg ends.
 *
 * That indirection is the whole safety property. Writing a compiled waypoint would be undone by
 * the next compile — the bar would spring back and the feature would look broken — so a gesture is
 * only ever translated into a field the compiler already reads. `ganttModel.ts` holds that
 * translation as pure functions, with tests.
 */

/** A drag in progress. Held in a ref while moving so the pointer stream does not re-render. */
interface DragState {
  entityId: string;
  taskIndex: number;
  mode: 'move' | 'resize';
  startX: number;
  /** Minutes per pixel for the lane being dragged in. */
  minutesPerPixel: number;
  /** The bar's compiled duration, in minutes, for a resize. */
  durationMinutes: number;
}

/** Bar colour follows the mover's affiliation, so a track reads as blue or red at a glance. */
const barColour = (side: string) => SIDE_COLOUR[(side as ScenarioSide) ?? 'blue'] ?? 'var(--accent)';

/** Alternating shade within a track, so consecutive legs are distinguishable when they abut. */
const barShade = (index: number) => (index % 2 === 0 ? 0.85 : 0.55);

const hhmm = (date: Date) => date.toISOString().slice(11, 16);

/** The bar being dragged, and by how much, so the ghost can be drawn where the pointer is. */
interface DragPreview {
  entityId: string;
  taskIndex: number;
  mode: 'move' | 'resize';
  deltaMinutes: number;
}

export function GanttTimeline() {
  const currentScenario = useWorkstationStore(s => s.currentScenario);
  const timelineVisible = useWorkstationStore(s => s.timelineVisible);
  const setActivePanel = useWorkstationStore(s => s.setActivePanel);
  const requestScenarioEdit = useWorkstationStore(s => s.requestScenarioEdit);
  const setToast = useWorkstationStore(s => s.setToast);

  const [open, setOpen] = useState(true);
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [preview, setPreview] = useState<DragPreview | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const model = useMemo(() => buildGanttModel(currentScenario), [currentScenario]);

  /*
   * The playhead is sampled from Cesium's clock, coalesced to one animation frame. Subscribing a
   * React component to `onTick` directly would re-render this whole timeline sixty times a second.
   */
  useEffect(() => {
    const manager = CesiumManager.instance;
    if (!open || !model || !manager) return;

    const clock = manager.viewer.clock;
    let queued = false;
    const sample = () => {
      queued = false;
      setPlayhead(playheadFraction(model, Cesium.JulianDate.toDate(clock.currentTime)));
    };
    const onTick = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(sample);
    };

    clock.onTick.addEventListener(onTick);
    sample();
    // Braced, not concise: Cesium's `removeEventListener` returns a boolean, and a concise
    // arrow would make this cleanup a `() => boolean`, which React's EffectCallback rejects.
    return () => { clock.onTick.removeEventListener(onTick); };
  }, [open, model]);

  /** Starts a drag, capturing the pointer so it keeps tracking outside the bar. */
  const beginDrag = (
    event: ReactPointerEvent<HTMLElement>,
    track: GanttTrack,
    bar: GanttBar,
    mode: 'move' | 'resize',
    activeModel: GanttModel,
  ) => {
    // Only bars that came from an action can be retimed. A hand-authored route has no task to
    // change, so dragging it would have nowhere to write the result.
    if (bar.taskIndex < 0) return;

    const lane = (event.currentTarget as HTMLElement).closest('[data-lane]') as HTMLElement | null;
    if (!lane) return;
    const laneWidth = lane.getBoundingClientRect().width;
    if (!(laneWidth > 0)) return;

    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);

    dragRef.current = {
      entityId: track.entityId,
      taskIndex: bar.taskIndex,
      mode,
      startX: event.clientX,
      minutesPerPixel: (activeModel.spanMs / 60_000) / laneWidth,
      durationMinutes: (bar.endTime.getTime() - bar.startTime.getTime()) / 60_000,
    };
    setPreview({ entityId: track.entityId, taskIndex: bar.taskIndex, mode, deltaMinutes: 0 });
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const deltaMinutes = Math.round((event.clientX - drag.startX) * drag.minutesPerPixel);
    // Re-rendered only when the whole-minute value changes: a pointer stream is sixty events a
    // second and every one of them would otherwise redraw every track.
    setPreview(current => (current && current.deltaMinutes === deltaMinutes
      ? current
      : { entityId: drag.entityId, taskIndex: drag.taskIndex, mode: drag.mode, deltaMinutes }));
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setPreview(null);
    if (!drag) return;
    (event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);

    const deltaMinutes = Math.round((event.clientX - drag.startX) * drag.minutesPerPixel);
    if (deltaMinutes === 0) return;

    const entity = currentScenario?.entities.find(e => e.id === drag.entityId);
    const tasks = entity?.tasks ?? [];
    if (!tasks.length) return;

    const result = drag.mode === 'move'
      ? shiftTaskStart(tasks, drag.taskIndex, deltaMinutes,
          new Date(currentScenario!.start_time))
      : resizeTask(tasks, drag.taskIndex, drag.durationMinutes,
          drag.durationMinutes + deltaMinutes);

    if (result.noop) {
      // Said out loud rather than swallowed: a gesture that changes nothing and explains nothing
      // is indistinguishable from a broken control.
      if (result.summary) setToast({ type: 'info', message: result.summary });
      return;
    }
    requestScenarioEdit(drag.entityId, result.tasks, result.summary);
  };

  if (!timelineVisible || !model) return null;

  const previewShift = (track: GanttTrack, bar: GanttBar) => {
    if (!preview || preview.entityId !== track.entityId || preview.taskIndex !== bar.taskIndex) {
      return null;
    }
    const fraction = (preview.deltaMinutes * 60_000) / model.spanMs;
    return preview.mode === 'move'
      ? { left: bar.start + fraction, width: bar.end - bar.start }
      : { left: bar.start, width: Math.max(0.004, bar.end - bar.start + fraction) };
  };

  return (
    <section
      className="panel shrink-0 rounded-md border"
      style={{ borderColor: 'var(--border)' }}
      aria-label="Mission timeline"
    >
      <header className="flex items-center gap-2 border-b px-3 py-1" style={{ borderColor: 'var(--border)' }}>
        <GanttChartSquare size={14} style={{ color: 'var(--accent)' }}/>
        <strong className="text-xs">Mission timeline</strong>
        <span className="badge">{model.tracks.length} {model.tracks.length === 1 ? 'mover' : 'movers'}</span>
        <span className="text-2xs" style={{ color: 'var(--muted)' }}>
          {hhmm(model.startTime)} – {hhmm(model.endTime)} UTC
        </span>
        <HelpTip label="How the mission timeline works" title="Mission timeline">
          <p>One row per mover, one bar per action. The diamonds are the compiled waypoints.</p>
          <p>
            <b>Drag a bar sideways</b> to change when its action starts. Between actions that
            becomes a wait, which appears in the action list as a Hold.
          </p>
          <p>
            <b>Drag a bar's right edge</b> to change how long it takes. A timed action changes its
            minutes; a move changes its speed, because dragging cannot move where the leg ends.
          </p>
          <p>
            The plan recompiles on release, so the bars redraw from the new answer rather than from
            where you dropped them.
          </p>
        </HelpTip>
        <button
          className="rail-button ml-auto"
          style={{ height: 24, width: 24 }}
          title={open ? 'Collapse the mission timeline' : 'Expand the mission timeline'}
          onClick={() => setOpen(value => !value)}
        >
          {open ? <ChevronDown size={14}/> : <ChevronUp size={14}/>}
        </button>
      </header>

      {open && (
        <div className="px-3 py-1.5">
          {/* Time axis. Labels are round numbers chosen from the span, not a fixed count. */}
          <div
            className="relative ms-[104px] h-4 border-b"
            style={{ borderColor: 'var(--border-soft)' }}
            aria-label="Timeline axis"
          >
            {model.ticks.map(tick => (
              <span
                key={tick.label + tick.at}
                className="absolute top-0 -translate-x-1/2 font-mono text-2xs"
                style={{ left: `${tick.at * 100}%`, color: 'var(--muted)' }}
              >
                {tick.label}
              </span>
            ))}
          </div>

          {/*
            The rows and the playhead share one positioned container whose left inset matches the
            label column exactly. Rendering the playhead outside it meant its percentage was taken
            against a different width from the bars', so the line drifted away from the bar edges
            as the panel resized.
          */}
          <div className="scrollbar-thin relative max-h-[132px] overflow-y-auto">
            {model.tracks.map(track => (
              <div key={track.entityId} className="flex items-stretch">
                <button
                  className="flex w-[104px] shrink-0 items-center gap-1.5 truncate pe-2 text-left"
                  title={`Select ${track.name}`}
                  onClick={() => setActivePanel('scenario')}
                >
                  <span className="h-3 w-1 shrink-0 rounded-full" style={{ background: barColour(track.side) }}/>
                  <span className="truncate text-2xs">{track.name}</span>
                </button>

                <div
                  data-lane
                  className="relative h-6 flex-1 border-b"
                  style={{ borderColor: 'var(--border-soft)', background: 'var(--panel2)' }}
                >
                  {model.ticks.map(tick => (
                    <span
                      key={`grid-${tick.at}`}
                      className="absolute inset-y-0 w-px"
                      style={{ left: `${tick.at * 100}%`, background: 'var(--border-soft)' }}
                    />
                  ))}

                  {track.bars.map(bar => {
                    const colour = barColour(track.side);
                    const ghost = previewShift(track, bar);
                    const left = ghost ? ghost.left : bar.start;
                    const width = ghost ? ghost.width : Math.max(bar.end - bar.start, 0.004);
                    const draggable = bar.taskIndex >= 0;

                    return (
                      <div
                        key={`${track.entityId}-${bar.taskIndex}`}
                        role="button"
                        tabIndex={0}
                        aria-label={`${track.name} action ${bar.taskIndex + 1}: ${bar.label}`}
                        className="group absolute top-1 flex h-[18px] items-center overflow-visible rounded-sm"
                        style={{
                          left: `${left * 100}%`,
                          width: `${width * 100}%`,
                          background: `color-mix(in srgb, ${colour} ${barShade(bar.taskIndex + 1) * 100}%, transparent)`,
                          border: `1px solid ${colour}`,
                          cursor: draggable ? 'grab' : 'default',
                          opacity: ghost ? 0.8 : 1,
                        }}
                        title={draggable
                          ? `${bar.label}\n${hhmm(bar.startTime)} – ${hhmm(bar.endTime)}\nDrag to move · drag the right edge to change how long it takes`
                          : `${bar.label}\n${hhmm(bar.startTime)} – ${hhmm(bar.endTime)}`}
                        onPointerDown={event => beginDrag(event, track, bar, 'move', model)}
                        onPointerMove={onPointerMove}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        onClick={() => setActivePanel('scenario')}
                      >
                        <span className="truncate px-1.5 text-2xs font-medium" style={{ color: '#08131d' }}>
                          {bar.taskIndex >= 0 ? `${bar.taskIndex + 1}. ` : ''}{bar.label}
                        </span>

                        {/*
                          The resize grip. Its own pointer handler stops the body's move drag from
                          starting, so the two gestures never fight over the same pointer.
                        */}
                        {draggable && (
                          <span
                            role="slider"
                            aria-label={`Change how long action ${bar.taskIndex + 1} of ${track.name} takes`}
                            aria-valuenow={Math.round(
                              (bar.endTime.getTime() - bar.startTime.getTime()) / 60_000)}
                            tabIndex={-1}
                            className="absolute inset-y-0 end-0 w-2 cursor-ew-resize rounded-e-sm opacity-0 transition-opacity group-hover:opacity-100"
                            style={{ background: colour }}
                            title={`Drag to change how long "${bar.label}" takes`}
                            onPointerDown={event => beginDrag(event, track, bar, 'resize', model)}
                            onPointerMove={onPointerMove}
                            onPointerUp={endDrag}
                            onPointerCancel={endDrag}
                          />
                        )}
                      </div>
                    );
                  })}

                  {/* A diamond per waypoint: where the mover actually is at a known time. */}
                  {track.bars.flatMap(bar => bar.marks.map(mark => (
                    <span
                      key={`${track.entityId}-${bar.taskIndex}-${mark}`}
                      className="pointer-events-none absolute top-[13px] h-1.5 w-1.5 -translate-x-1/2 rotate-45"
                      style={{ left: `${mark * 100}%`, background: 'var(--text)', opacity: 0.75 }}
                    />
                  )))}
                </div>
              </div>
            ))}

            {/* Playhead across every track, on the same axis as the bars. */}
            {playhead !== null && (
              <div className="pointer-events-none absolute inset-y-0 end-0 start-[104px]">
                <span
                  className="absolute inset-y-0 -translate-x-1/2"
                  style={{ left: `${playhead * 100}%`, width: 2, background: 'var(--accent)' }}
                />
              </div>
            )}
          </div>

          {preview && (
            <p className="pt-1 text-2xs" style={{ color: 'var(--accent)' }}>
              {preview.mode === 'move' ? 'Starts' : 'Lasts'}{' '}
              {preview.deltaMinutes >= 0 ? '+' : ''}{preview.deltaMinutes} min
            </p>
          )}
        </div>
      )}
    </section>
  );
}
