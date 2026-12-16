import { useState } from 'react';
import { Copy, Crosshair } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { showPlaceMarker } from '@/cesium/PlaceMarker';
import { HelpTip } from '@/components/layout/HelpTip';
import { WhatIsHere } from '@/components/panels/WhatIsHere';
import { useWorkstationStore } from '@/store/workstationStore';
import { parseCoordinate } from '@/utils/coordinateParse';
import { toDms, wgs84ToUtm, wgs84ToWebMercator } from '@/utils/coordinates';
import { toGars, toMgrs } from '@/utils/mgrs';
import { Modal } from './Modal';

/**
 * Convert a position between notations, go to it, and ask what is there.
 *
 * The dialog used to take a longitude and a latitude in two number fields and print four
 * conversions. Two things were missing and both cost the operator real time: there was no way to
 * *paste* a position that was not already decimal degrees — the commonest case, since a grid
 * reference off a map sheet or a pair of degrees and minutes off a log has to be converted before
 * it can be typed in — and having converted it, nothing could say what was actually there.
 */

const FIELD_WIDTH = { width: 116 };

/**
 * The position the dialog is showing, held outside the component.
 *
 * Two reasons, one of which is a defect this codebase has already shipped once. The dialog is
 * *unmounted* while the operator clicks a position on the globe — a modal covering the map cannot
 * be clicked through — so a picked position written into component state would be written into a
 * component that no longer exists and silently discarded. That is exactly why the measurement
 * tool once appeared to do nothing at all.
 *
 * The second reason is a plain courtesy: reopening the dialog returns to the position that was
 * being worked on rather than to Zurich.
 */
let lastPosition = { longitude: 8.5417, latitude: 47.3769, altitude: 10_000 };

/** One conversion row. Every value is selectable and copyable, because that is what they are for. */
function Row({ label, value, note }: { label: string; value: string; note?: string }) {
  const setToast = useWorkstationStore(s => s.setToast);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setToast({ type: 'success', message: `Copied ${label}.` });
    } catch {
      // Clipboard access is refused in some browser configurations and over plain HTTP. The value
      // is on screen and selectable either way, so this is worth saying once, not worth failing.
      setToast({ type: 'info', message: 'Copying is blocked here — select the text instead.' });
    }
  };
  return (
    <div className="flex items-baseline gap-2 py-1">
      <span className="w-28 shrink-0 text-2xs uppercase tracking-wide" style={{ color: 'var(--muted)' }}>
        {label}
      </span>
      <span className="min-w-0 flex-1 break-all font-mono text-xs">{value}</span>
      {note && <span className="badge shrink-0">{note}</span>}
      <button className="rail-button shrink-0" style={{ height: 22, width: 22 }}
        title={`Copy ${label}`} onClick={() => void copy()}>
        <Copy size={12}/>
      </button>
    </div>
  );
}

export function CoordinatesDialog() {
  const closeDialog = useWorkstationStore(s => s.closeDialog);
  const openDialog = useWorkstationStore(s => s.openDialog);

  const [longitude, setLongitudeState] = useState(lastPosition.longitude);
  const [latitude, setLatitudeState] = useState(lastPosition.latitude);
  const [altitude, setAltitudeState] = useState(lastPosition.altitude);

  // Every setter mirrors into the module-level record, so whatever is on screen survives the
  // dialog being closed — deliberately, or by the map-pick flow below.
  const setLongitude = (value: number) => { lastPosition.longitude = value; setLongitudeState(value); };
  const setLatitude = (value: number) => { lastPosition.latitude = value; setLatitudeState(value); };
  const setAltitude = (value: number) => { lastPosition.altitude = value; setAltitudeState(value); };

  const [pasted, setPasted] = useState('');
  const parsed = parseCoordinate(pasted);


  const mercator = wgs84ToWebMercator(longitude, latitude);
  const utm = wgs84ToUtm(longitude, latitude);
  const mgrs = toMgrs(longitude, latitude);
  const gars = toGars(longitude, latitude);


  const apply = (next: { longitude: number; latitude: number }) => {
    setLongitude(Number(next.longitude.toFixed(7)));
    setLatitude(Number(next.latitude.toFixed(7)));
  };

  const flyTo = () => {
    CesiumManager.instance?.camera.flyTo(longitude, latitude, altitude);
    const manager = CesiumManager.instance;
    if (manager) {
      showPlaceMarker(manager.viewer, {
        id: 'typed-coordinate', name: `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
        display_name: '', context: '', latitude, longitude, label: 'Coordinate',
        importance: 0, cross_script: false,
      });
    }
  };

  /** Fills the fields from wherever the camera is looking, which is usually what is meant. */
  const fromCamera = () => {
    const state = CesiumManager.instance?.camera.getState();
    if (!state) return;
    setLongitude(Number(state.longitude.toFixed(7)));
    setLatitude(Number(state.latitude.toFixed(7)));
    setAltitude(Math.round(state.altitude));
  };

  /**
   * Reads a position off the globe.
   *
   * The dialog is closed while the click is captured and reopened afterwards, because a modal
   * covering the map cannot be clicked through. This is the same shape the measurement dialog
   * uses, and for the same reason it stores its result outside its own component state: this one
   * is unmounted in between, so the position is applied after it comes back.
   */
  const pickOnMap = async () => {
    const manager = CesiumManager.instance;
    if (!manager) return;
    closeDialog('coordinates');
    const position = await manager.pickPoint('Click the position you want the coordinates of');
    if (position) {
      const carto = manager.viewer.scene.globe.ellipsoid.cartesianToCartographic(position);
      // Written to the module-level record, not to state: this component is unmounted right now.
      lastPosition.longitude = Number(((carto.longitude * 180) / Math.PI).toFixed(7));
      lastPosition.latitude = Number(((carto.latitude * 180) / Math.PI).toFixed(7));
    }
    openDialog('coordinates');
  };


  return (
    <Modal title="Coordinate tools" onClose={() => closeDialog('coordinates')} width="w-[620px]">
      {/* ------------------------------------------------------------ paste anything */}
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="label">Paste a position in any notation</span>
          <input
            className="input"
            value={pasted}
            onChange={event => setPasted(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && parsed) { apply(parsed); setPasted(''); } }}
            placeholder="46.9480, 7.4474   ·   32T LT 81849 00555   ·   46 56 53 N 7 26 51 E"
          />
        </label>
        <button className="tool-button active" disabled={!parsed}
          title={parsed ? `Read as ${parsed.format}` : 'Not a position yet'}
          onClick={() => { if (parsed) { apply(parsed); setPasted(''); } }}>
          Use
        </button>
        <HelpTip label="What notations are accepted" title="Pasting a position">
          <p>Five notations are recognised, and the line underneath says which one matched — so a
            wrong reading is visible before you act on it.</p>
          <p><b>Decimal</b> <code>46.9480, 7.4474</code> — latitude first. A first value that cannot
            be a latitude is taken as the longitude instead.</p>
          <p><b>Degrees and minutes</b> <code>46 56 53 N, 7 26 51 E</code>. Hemisphere letters
            decide which axis is which, so the order does not matter when they are present.</p>
          <p><b>MGRS</b> <code>32T LT 81849 00555</code>, with or without spaces. A reference names
            a square, and a short one is read to the middle of it.</p>
          <p><b>GARS</b> <code>375MK23</code> · <b>UTM</b> <code>32T 381849E 5200555N</code></p>
        </HelpTip>
      </div>
      {pasted.trim() && (
        <p className="mt-1 text-2xs" style={{ color: parsed ? 'var(--success)' : 'var(--muted)' }}>
          {parsed
            ? `Read as ${parsed.format} — ${parsed.latitude.toFixed(6)}, ${parsed.longitude.toFixed(6)}`
            : 'Not recognised as a position yet.'}
        </p>
      )}

      <div className="divider-x my-3"/>

      {/* ------------------------------------------------------------ the position */}
      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className="label">Latitude</span>
          <input className="input" style={FIELD_WIDTH} type="number" step="0.000001"
            value={latitude} onChange={event => setLatitude(Number(event.target.value))}/>
        </label>
        <label>
          <span className="label">Longitude</span>
          <input className="input" style={FIELD_WIDTH} type="number" step="0.000001"
            value={longitude} onChange={event => setLongitude(Number(event.target.value))}/>
        </label>
        <label>
          <span className="label">Altitude m</span>
          <input className="input" style={FIELD_WIDTH} type="number"
            value={altitude} onChange={event => setAltitude(Number(event.target.value))}/>
        </label>
        <button className="tool-button active" onClick={flyTo}>Fly to</button>
        <button className="tool-button" title="Fill these fields from where the camera is looking"
          onClick={fromCamera}>From view</button>
        <button className="tool-button" title="Click a position on the globe to read it"
          onClick={() => void pickOnMap()}>
          <Crosshair size={13}/>Pick on map
        </button>
      </div>

      {/* ------------------------------------------------------------ conversions */}
      <div className="card mt-3 p-3">
        <Row label="Decimal" value={`${latitude.toFixed(6)}, ${longitude.toFixed(6)}`} note="lat, lon"/>
        <Row label="DMS" value={`${toDms(latitude, 'lat')}  ${toDms(longitude, 'lon')}`}/>
        <Row label="MGRS" value={mgrs ?? 'outside the grid'} note={mgrs ? '1 m' : undefined}/>
        <Row label="GARS" value={gars ?? '—'} note={gars ? '5 min cell' : undefined}/>
        <Row label="UTM" value={`${utm.epsg}  E ${utm.easting.toFixed(2)}  N ${utm.northing.toFixed(2)}`}/>
        <Row label="Web Mercator" value={`${mercator[0].toFixed(2)}, ${mercator[1].toFixed(2)}`}/>
      </div>

      {/* ------------------------------------------------------------ what is here
          Shared with the Properties panel, so both report an absent or unreachable index the
          same way. It renders nothing at all where no index is installed. */}
      <div className="mt-3">
        <span className="label">What is here</span>
        <WhatIsHere latitude={latitude} longitude={longitude} compact/>
      </div>

    </Modal>
  );
}
