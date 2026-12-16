import { useState } from 'react';
import { Eye, EyeOff, Link2, Ruler, Trash2 } from 'lucide-react';
import * as Cesium from 'cesium';
import { CesiumManager } from '@/cesium/CesiumManager';
import { HelpTip } from '@/components/layout/HelpTip';
import { useWorkstationStore, type RangeBearingEnd } from '@/store/workstationStore';
import { formatCoordinate } from '@/utils/coordinates';

/**
 * Creating and managing persistent range-and-bearing lines.
 *
 * Lives inside the measurement dialog because that is where someone looks for "how far is it from
 * here to there" — but it is a different kind of thing from a measurement, and the panel says so.
 * A measurement answers once. A line keeps answering, and when an end is anchored to something
 * that moves, it keeps answering through playback.
 */

/** What an end is called in the list, given what it was attached to. */
function describeEnd(end: RangeBearingEnd, system: string): string {
  if (end.entityId) return end.label;
  return formatCoordinate(end.longitude, end.latitude, system);
}

export function RangeBearingSection() {
  const lines = useWorkstationStore(s => s.rangeBearings);
  const addRangeBearing = useWorkstationStore(s => s.addRangeBearing);
  const updateRangeBearing = useWorkstationStore(s => s.updateRangeBearing);
  const removeRangeBearing = useWorkstationStore(s => s.removeRangeBearing);
  const clearRangeBearings = useWorkstationStore(s => s.clearRangeBearings);
  const coordinateSystem = useWorkstationStore(s => s.coordinateSystem);
  const closeDialog = useWorkstationStore(s => s.closeDialog);
  const openDialog = useWorkstationStore(s => s.openDialog);
  const setToast = useWorkstationStore(s => s.setToast);

  const [busy, setBusy] = useState(false);

  /**
   * Captures both ends and draws the line.
   *
   * The dialog closes while the globe is clicked and reopens afterwards, so nothing here may
   * depend on this component still being mounted when the second click lands. The line is created
   * through the manager and pushed to the store, both of which outlive the dialog.
   */
  const draw = async () => {
    const manager = CesiumManager.instance;
    if (!manager) return;
    setBusy(true);
    closeDialog('measurement');

    const first = await manager.pickFeature('Click the first end — click a mover to anchor to it');
    const second = first
      ? await manager.pickFeature('Click the second end — click a mover to anchor to it')
      : null;

    if (first && second) {
      const from = toEnd(first);
      const to = toEnd(second);
      const entry = manager.rangeBearing.create(from, to);
      useWorkstationStore.getState().addRangeBearing(entry);
      const anchored = [from, to].filter(end => end.entityId).length;
      useWorkstationStore.getState().setToast({
        type: 'success',
        message: anchored
          ? `${entry.name} drawn, ${anchored === 2 ? 'both ends' : 'one end'} anchored — it will follow through playback.`
          : `${entry.name} drawn.`,
      });
    }

    openDialog('measurement');
  };

  return (
    <div className="mt-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="label mb-0">Range &amp; bearing lines</span>
        <HelpTip label="What a range and bearing line is" title="Range &amp; bearing" align="start">
          <p>
            A measurement answers once and leaves a number on the map. A range-and-bearing line is
            a standing relationship between two things — a line of departure and an objective, an
            observation post and the road it watches — that stays on the display and keeps
            answering.
          </p>
          <p>
            Click a <b>mover or a symbol</b> for either end and the line anchors to it, so it
            re-reads on every frame of playback. Click open ground and the end stays where it was
            put.
          </p>
          <p>
            Each line shows distance, true bearing and the height difference between its ends.
            Distance is an ellipsoidal geodesic — the same measure the distance tool uses, so the
            two never disagree.
          </p>
          <p>
            Lines are not features: they are not in the layer tree, not in the undo stack, and not
            saved with the workspace.
          </p>
        </HelpTip>
        <button className="tool-button active ml-auto" disabled={busy} onClick={() => void draw()}>
          <Ruler size={13}/>Draw a line
        </button>
      </div>

      {lines.length === 0 && (
        <p className="text-2xs" style={{ color: 'var(--muted)' }}>
          None yet. Draw one and it stays on the map until you remove it.
        </p>
      )}

      <div className="space-y-1">
        {lines.map(line => {
          const manager = CesiumManager.instance;
          const readout = manager?.rangeBearing.read(line.id);
          const lost = manager
            ? manager.rangeBearing.anchorLost(line.from) || manager.rangeBearing.anchorLost(line.to)
            : false;
          return (
            <div key={line.id} className="card flex items-start gap-2 p-2">
              <div className="min-w-0 flex-1">
                <input
                  className="input font-semibold"
                  style={{ minHeight: 24, paddingInline: 4, background: 'transparent', border: 'none' }}
                  value={line.name}
                  aria-label={`Name of ${line.name}`}
                  onChange={event => {
                    updateRangeBearing(line.id, { name: event.target.value });
                    CesiumManager.instance?.rangeBearing.rename(line.id, event.target.value);
                  }}
                />
                <div className="px-1 font-mono text-xs">{readout?.text ?? line.readout}</div>
                <div className="px-1 text-2xs" style={{ color: 'var(--muted)' }}>
                  {describeEnd(line.from, coordinateSystem)} → {describeEnd(line.to, coordinateSystem)}
                  {readout && ` · back ${readout.backBearing.toFixed(1)}°`}
                </div>
                {/* An anchor that can no longer find what it followed is worth saying out loud.
                    The line falls back to the coordinate it was created at, so without this it
                    would look correct and quietly mean something else. */}
                {lost && (
                  <div className="px-1 text-2xs" style={{ color: 'var(--warning)' }}>
                    An anchored end no longer exists — showing where it was created.
                  </div>
                )}
              </div>
              {(line.from.entityId || line.to.entityId) && (
                <span className="badge shrink-0" title="An end follows something on the map">
                  <Link2 size={10} className="me-1"/>anchored
                </span>
              )}
              <button
                className="rail-button shrink-0" style={{ height: 24, width: 24 }}
                title={line.visible ? 'Hide this line' : 'Show this line'}
                onClick={() => {
                  CesiumManager.instance?.rangeBearing.setVisible(line.id, !line.visible);
                  updateRangeBearing(line.id, { visible: !line.visible });
                }}
              >
                {line.visible ? <Eye size={13}/> : <EyeOff size={13}/>}
              </button>
              <button
                className="rail-button shrink-0" style={{ height: 24, width: 24, color: 'var(--danger)' }}
                title="Remove this line"
                onClick={() => {
                  CesiumManager.instance?.rangeBearing.remove(line.id);
                  removeRangeBearing(line.id);
                }}
              >
                <Trash2 size={13}/>
              </button>
            </div>
          );
        })}
      </div>

      {lines.length > 0 && (
        <button
          className="tool-button mt-2"
          onClick={() => {
            CesiumManager.instance?.rangeBearing.clearAll();
            clearRangeBearings();
            setToast({ type: 'info', message: 'All range and bearing lines removed.' });
          }}
        >
          Remove all
        </button>
      )}
    </div>
  );
}

/**
 * Turns a captured click into an end.
 *
 * An entity is only used as an anchor when it is something the operator would recognise as a
 * thing on the map. Anchoring to a measurement label or to another R&B line's own endpoint would
 * make a line that follows a label, which is never what was meant.
 */
function toEnd(pick: { position: Cesium.Cartesian3; entity?: Cesium.Entity }): RangeBearingEnd {
  const carto = Cesium.Cartographic.fromCartesian(pick.position);
  const longitude = Cesium.Math.toDegrees(carto.longitude);
  const latitude = Cesium.Math.toDegrees(carto.latitude);

  const entity = pick.entity;
  // The `__` prefix marks this application's own overlays — selection rings, measurement labels,
  // graticule lines, other R&B lines. Anchoring to one would make a line that follows a label.
  const anchorable = entity
    && !String(entity.id).startsWith('__')
    && Boolean(entity.position);

  return {
    longitude,
    latitude,
    entityId: anchorable ? String(entity!.id) : null,
    label: anchorable
      ? (entity!.name || String(entity!.id))
      : `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`,
  };
}
