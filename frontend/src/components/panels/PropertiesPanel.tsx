import * as Cesium from 'cesium';
import { useEffect, useState } from 'react';
import { Crosshair, Pencil, Trash2, Check } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import { PanelIntro } from '@/components/layout/PanelIntro';
import { WhatIsHere } from '@/components/panels/WhatIsHere';
import { formatCoordinate } from '@/utils/coordinates';

/** Human-readable description of what is selected. */
function describe(entity: Cesium.Entity): string {
  const now = Cesium.JulianDate.now();
  const mode = entity.properties?.drawMode?.getValue(now);
  const kind = entity.properties?.kind?.getValue(now);
  if (kind === 'model') return '3D model';
  if (mode) return String(mode);
  if (entity.polyline) return 'line';
  if (entity.polygon) return 'polygon';
  if (entity.rectangle) return 'rectangle';
  if (entity.ellipse) return 'ellipse';
  if (entity.point) return 'point';
  if (entity.billboard) return 'marker';
  return 'feature';
}

/**
 * Where a feature is, in degrees, or null when it has no single position.
 *
 * A line or a polygon deliberately returns null rather than a centroid: "the coordinates of this
 * polygon" is not a thing, and printing a midpoint as though it were would be worse than printing
 * nothing. Area tools already report the shape's own geometry.
 */
function entityPosition(entity: Cesium.Entity): { longitude: number; latitude: number } | null {
  const value = entity.position?.getValue(Cesium.JulianDate.now());
  if (!value) return null;
  const carto = Cesium.Cartographic.fromCartesian(value);
  if (!carto) return null;
  return {
    longitude: Cesium.Math.toDegrees(carto.longitude),
    latitude: Cesium.Math.toDegrees(carto.latitude),
  };
}

/** Captures one click on the globe and reports where it landed. */
async function identifyGround(
  report: (position: { longitude: number; latitude: number } | null) => void,
) {
  const manager = CesiumManager.instance;
  if (!manager) return;
  const picked = await manager.pickPoint('Click the position you want to identify');
  if (!picked) return;
  const carto = Cesium.Cartographic.fromCartesian(picked);
  report({
    longitude: Cesium.Math.toDegrees(carto.longitude),
    latitude: Cesium.Math.toDegrees(carto.latitude),
  });
}

export function PropertiesPanel() {
  const id = useWorkstationStore(s => s.selectedFeatureId);
  const toolMode = useWorkstationStore(s => s.toolMode);
  const setToast = useWorkstationStore(s => s.setToast);
  const coordinateSystem = useWorkstationStore(s => s.coordinateSystem);
  const [identified, setIdentified] = useState<{ longitude: number; latitude: number } | null>(null);
  const [, rerender] = useState(0);
  useEffect(() => { rerender(v => v + 1); }, [id]);

  const manager = CesiumManager.instance;
  const entity = id ? manager?.viewer.entities.getById(id) : null;

  if (!id || !entity) {
    return (
      <div className="p-3 text-xs">
        <PanelIntro
          title="Properties"
          summary="Inspect and change whatever is selected on the map."
          steps={[
            'Click a shape, marker or 3D model on the globe to select it.',
            'The selection turns amber so you can see what you are working on.',
            'This panel then lets you rename it, reshape it, move it or delete it.',
          ]}
        />
        <p className="mt-3" style={{ color: 'var(--muted)' }}>Nothing is selected.</p>

        {/*
          Identify used to be able to report only things that were already features, so clicking
          open ground did nothing and the tool looked broken. A position on the map is also a
          thing worth identifying, and with a place index installed it has an answer.
        */}
        <button
          className="tool-button active mt-3"
          title="Click a position on the globe and report its coordinates and what is there"
          onClick={() => void identifyGround(setIdentified)}
        >
          <Crosshair size={13}/>Identify a position
        </button>

        {identified && (
          <div className="card mt-3 p-2.5">
            <div className="font-mono text-xs">
              {formatCoordinate(identified.longitude, identified.latitude, coordinateSystem)}
            </div>
            <div className="mt-0.5 font-mono text-2xs" style={{ color: 'var(--muted)' }}>
              {identified.latitude.toFixed(6)}, {identified.longitude.toFixed(6)}
            </div>
            <WhatIsHere latitude={identified.latitude} longitude={identified.longitude} compact/>
          </div>
        )}
      </div>
    );
  }

  const editing = toolMode === 'edit' && manager?.editor.isEditing(id);
  const placement = entity.properties?.placement?.getValue(Cesium.JulianDate.now()) as
    Record<string, number> | undefined;
  const geometric = Boolean(entity.polyline || entity.polygon || entity.rectangle || entity.ellipse);
  const position = entityPosition(entity);

  const update = (key: string, value: number) => {
    if (!placement) return;
    manager?.models.update(id, { [key]: value });
    rerender(v => v + 1);
  };

  const remove = () => {
    if (manager?.deleteSelected()) setToast({ type: 'info', message: 'Deleted. Ctrl+Z to undo.' });
  };

  return (
    <div className="space-y-3 p-3 text-xs">
      <div className="rounded border p-2" style={{ borderColor: 'var(--accent)', background: 'color-mix(in srgb, var(--accent) 10%, transparent)' }}>
        <div className="flex items-center gap-2">
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: '#ffd54a' }}/>
          <strong className="capitalize">{describe(entity)} selected</strong>
        </div>
        <div className="mt-1 font-mono text-2xs" style={{ color: 'var(--muted)' }}>{id}</div>
      </div>

      {/*
        Where the thing is, in whatever notation the operator works in. A selected symbol used to
        show its id and nothing about its position, so reading a grid off it meant hovering the
        cursor over it and watching the status strip.
      */}
      {position && (
        <div className="card p-2.5">
          <div className="font-mono text-xs">
            {formatCoordinate(position.longitude, position.latitude, coordinateSystem)}
          </div>
          <div className="mt-0.5 font-mono text-2xs" style={{ color: 'var(--muted)' }}>
            {position.latitude.toFixed(6)}, {position.longitude.toFixed(6)}
          </div>
          <WhatIsHere latitude={position.latitude} longitude={position.longitude} compact/>
        </div>
      )}

      <div className="flex flex-wrap gap-1">
        <button className="tool-button" title="Zoom the camera to this feature"
          onClick={() => void manager?.viewer.flyTo(entity)}><Crosshair size={13}/>Zoom to</button>
        {geometric && !editing && (
          <button className="tool-button active" title="Show vertex handles so you can reshape or move it"
            onClick={() => { manager?.editSelected(); rerender(v => v + 1); }}><Pencil size={13}/>Edit shape</button>
        )}
        {editing && (
          <button className="tool-button active" title="Finish editing and keep the changes"
            onClick={() => { manager?.editor.disable(); manager?.setToolMode('navigate'); rerender(v => v + 1); }}>
            <Check size={13}/>Done editing
          </button>
        )}
        <button className="tool-button" style={{ color: 'var(--danger)' }} title="Delete this feature (Delete key)"
          onClick={remove}><Trash2 size={13}/>Delete</button>
      </div>

      {editing && (
        <div className="rounded border p-2" style={{ borderColor: 'var(--border)', background: 'var(--panel2)' }}>
          <strong>While editing</strong>
          <ul className="mt-1 list-disc space-y-0.5 pl-4" style={{ color: 'var(--muted)' }}>
            <li>Drag an <span style={{ color: '#ffa726' }}>orange dot</span> to move that corner.</li>
            <li>Drag the shape itself to move the whole thing.</li>
            <li>Shift+click an edge to add a corner.</li>
            <li>Right-click a dot to remove that corner.</li>
            <li>Press <kbd>Esc</kbd> or "Done editing" when finished.</li>
          </ul>
        </div>
      )}

      <label>
        <span className="label">Name</span>
        <input className="input" value={entity.name || ''}
          onChange={e => { entity.name = e.target.value; rerender(v => v + 1); }}/>
      </label>

      {placement && (
        <div className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
          <strong>Model placement</strong>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {['longitude', 'latitude', 'altitude', 'heading', 'pitch', 'roll', 'scale'].map(key => (
              <label key={key}>
                <span className="label capitalize">
                  {key === 'altitude' ? 'Height above ground (m)' : key}
                </span>
                <input className="input" type="number" step={key === 'scale' ? '.1' : '1'}
                  value={placement[key]} onChange={e => update(key, Number(e.target.value))}/>
              </label>
            ))}
          </div>
          <p className="mt-1" style={{ color: 'var(--muted)' }}>
            Height is measured from the terrain, so 0 sits the model on the ground.
          </p>
        </div>
      )}

      {entity.polygon && (
        <label>
          <span className="label">Fill opacity</span>
          <input type="range" min="0" max="1" step=".05" defaultValue=".28"
            onChange={e => { entity.polygon!.material = new Cesium.ColorMaterialProperty(
              Cesium.Color.CYAN.withAlpha(Number(e.target.value))); }}/>
        </label>
      )}

      {entity.polyline && (
        <label>
          <span className="label">Line width</span>
          <input className="input" type="number" min="1" max="20"
            value={Number(entity.polyline.width?.getValue(Cesium.JulianDate.now()) || 3)}
            onChange={e => { entity.polyline!.width = new Cesium.ConstantProperty(Number(e.target.value)); }}/>
        </label>
      )}
    </div>
  );
}
