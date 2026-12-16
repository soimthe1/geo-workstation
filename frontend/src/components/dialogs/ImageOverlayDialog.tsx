import { useRef, useState } from 'react';
import { Crosshair, Eye, EyeOff, Image as ImageIcon, Pencil, Trash2, Upload } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { readImageFile, type ImageOverlay } from '@/cesium/ImageOverlayManager';
import { HelpTip } from '@/components/layout/HelpTip';
import { useWorkstationStore } from '@/store/workstationStore';
import { Modal } from './Modal';

/**
 * Putting a picture on the ground.
 *
 * The material this exists for is a scanned map sheet, a screenshot of somebody else's product, or
 * a photograph of a whiteboard — things that arrive on paper or in an email with no
 * georeferencing whatsoever. Asking for corner coordinates first would mean the operator does the
 * hard part; dropping it on the map and dragging it into place means they do not.
 *
 * The image never leaves the machine: it is read as a data URL from a file they choose, which is
 * the only thing that could work in an air-gapped install anyway.
 */

/** Anything a browser will decode. Deliberately not GeoTIFF — nothing here reads its metadata. */
const ACCEPTED = 'image/png,image/jpeg,image/webp,image/gif,image/bmp';

/** Beyond this an image is big enough to be worth a word of warning before it is decoded. */
const LARGE_FILE_BYTES = 12 * 1024 * 1024;

export function ImageOverlayDialog() {
  const closeDialog = useWorkstationStore(s => s.closeDialog);
  const setToast = useWorkstationStore(s => s.setToast);
  const setActivePanel = useWorkstationStore(s => s.setActivePanel);

  const picker = useRef<HTMLInputElement>(null);
  const [overlays, setOverlays] = useState<ImageOverlay[]>(
    () => CesiumManager.instance?.overlays.list() ?? [],
  );
  const [busy, setBusy] = useState(false);

  const refresh = () => setOverlays(CesiumManager.instance?.overlays.list() ?? []);

  const importFile = async (file: File) => {
    const manager = CesiumManager.instance;
    if (!manager) return;

    if (file.size > LARGE_FILE_BYTES) {
      setToast({
        type: 'info',
        message: `${file.name} is ${(file.size / 1024 / 1024).toFixed(0)} MB — it may take a moment.`,
      });
    }

    setBusy(true);
    try {
      const dataUrl = await readImageFile(file);
      const overlay = manager.overlays.add(file.name.replace(/\.[^.]+$/, ''), dataUrl);
      if (!overlay) {
        // `computeViewRectangle` returns nothing when the camera is looking at space, and placing
        // the image at a guessed extent would put it somewhere nobody asked for.
        setToast({ type: 'error', message: 'Zoom in to the ground first, then import the image.' });
        return;
      }
      refresh();
      setToast({
        type: 'success',
        message: `${overlay.name} placed. Click it on the map to select it, then "Edit shape".`,
      });
    } catch (error) {
      setToast({ type: 'error', message: String(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Image overlays" onClose={() => closeDialog('imageOverlay')} width="w-[600px]">
      <div className="flex items-center gap-2">
        <button
          className="tool-button active"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <Upload size={13}/>{busy ? 'Reading…' : 'Import an image'}
        </button>
        <input
          ref={picker}
          type="file"
          accept={ACCEPTED}
          className="hidden"
          onChange={event => {
            const file = event.target.files?.[0];
            // Cleared so choosing the same file twice in a row still fires a change.
            event.target.value = '';
            if (file) void importFile(file);
          }}
        />

        <HelpTip label="How image overlays work" title="Image overlays" align="end">
          <p>
            Drapes a picture on the terrain — a scanned map sheet, a screenshot, a photo of a
            whiteboard. It lands over the middle of your current view. <b>Click it on the map</b>
            to select it and use <b>Properties → Edit shape</b> to drag its corners onto the right
            ground — or press the pencil below, which does both.
          </p>
          <p>
            While the corner handles are up, a bar at the bottom of the map says so and has a
            <b> Done</b> button. <kbd>Esc</kbd> does the same. Until you finish, clicks on the map
            belong to the editor rather than to selection.
          </p>
          <p>
            <b>Rotation</b> turns the picture inside its extent, for a sheet that is not north-up.
            The extent itself stays north-aligned: a true four-corner warp needs a projective
            transform this build does not have, and an image that looked placed but was wrong by an
            amount you could not see would be worse than one that is obviously a rectangle.
          </p>
          <p>
            <b>Opacity</b> lets you see the real map through it, which is how you check the
            alignment.
          </p>
          <p>
            The file never leaves this machine. Nothing here reads GeoTIFF georeferencing — if you
            have a properly referenced raster, serve it as WMS or XYZ and use <b>Add Data</b>
            instead, which will place it exactly.
          </p>
        </HelpTip>
      </div>

      {overlays.length === 0 && (
        <p className="mt-3 text-xs" style={{ color: 'var(--muted)' }}>
          No overlays yet. Import an image and it will appear over the middle of your view.
        </p>
      )}

      <div className="mt-3 space-y-2">
        {overlays.map(overlay => (
          <div key={overlay.id} className="card p-2.5">
            <div className="flex items-center gap-2">
              <ImageIcon size={14} style={{ color: 'var(--accent)' }}/>
              <b className="min-w-0 flex-1 truncate text-xs">{overlay.name}</b>

              <button
                className="rail-button shrink-0" style={{ height: 24, width: 24 }}
                title="Zoom to this overlay"
                onClick={() => CesiumManager.instance?.overlays.zoomTo(overlay.id)}
              >
                <Crosshair size={13}/>
              </button>
              <button
                className="rail-button shrink-0" style={{ height: 24, width: 24 }}
                title="Show the corner handles so you can drag it into place"
                onClick={() => {
                  const manager = CesiumManager.instance;
                  const entity = manager?.overlays.entity(overlay.id);
                  if (!manager || !entity) return;
                  // Closed, because the handles are on the map and a modal covers it.
                  closeDialog('imageOverlay');
                  manager.selection.select(entity);
                  manager.editor.enable(entity);
                  // The inspector is switched to Properties on purpose. Editing from a dialog that
                  // then closes itself used to leave the operator with orange dots on the map and
                  // every explanation of them out of sight, including the button that stops.
                  setActivePanel('properties');
                  setToast({
                    type: 'info',
                    message: 'Drag the orange corners to place the image. Press Done, or Esc, when you are finished.',
                  });
                }}
              >
                <Pencil size={13}/>
              </button>
              <button
                className="rail-button shrink-0" style={{ height: 24, width: 24 }}
                title={overlay.visible ? 'Hide this overlay' : 'Show this overlay'}
                onClick={() => {
                  CesiumManager.instance?.overlays.setVisible(overlay.id, !overlay.visible);
                  refresh();
                }}
              >
                {overlay.visible ? <Eye size={13}/> : <EyeOff size={13}/>}
              </button>
              <button
                className="rail-button shrink-0"
                style={{ height: 24, width: 24, color: 'var(--danger)' }}
                title="Remove this overlay"
                onClick={() => { CesiumManager.instance?.overlays.remove(overlay.id); refresh(); }}
              >
                <Trash2 size={13}/>
              </button>
            </div>

            <div className="mt-2 grid grid-cols-2 gap-3">
              <label>
                <span className="label">Opacity {Math.round(overlay.opacity * 100)}%</span>
                <input
                  type="range" min="0.05" max="1" step="0.05"
                  defaultValue={overlay.opacity}
                  onChange={event => {
                    CesiumManager.instance?.overlays.setOpacity(overlay.id, Number(event.target.value));
                    refresh();
                  }}
                />
              </label>
              <label>
                <span className="label">
                  Rotation {Math.round((overlay.rotation * 180) / Math.PI)}°
                </span>
                <input
                  type="range" min="0" max="360" step="1"
                  defaultValue={(overlay.rotation * 180) / Math.PI}
                  onChange={event => {
                    CesiumManager.instance?.overlays.setRotation(
                      overlay.id, (Number(event.target.value) * Math.PI) / 180,
                    );
                    refresh();
                  }}
                />
              </label>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
