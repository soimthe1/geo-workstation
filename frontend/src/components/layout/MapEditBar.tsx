import { Check, Pencil } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';

/**
 * Says, on the map, that an edit session is open — and how to close it.
 *
 * Editing used to announce itself in two places, both of which an operator can be looking away
 * from: a line in the status strip at the bottom of the window, truncated at 320px, and a "Done
 * editing" button in the Properties panel. Neither is visible when the edit was started from a
 * dialog that closed itself, which is exactly how an image overlay is placed. The result was
 * somebody dragging orange dots around with no idea how to stop, and no amount of clicking the map
 * helped, because in edit mode clicks belong to the editor.
 *
 * It sits at the bottom of the map, the same place the sketch pad puts its toolbar, because that
 * is where this application says "you are in a mode".
 */
export function MapEditBar() {
  const toolMode = useWorkstationStore(s => s.toolMode);
  const setActivePanel = useWorkstationStore(s => s.setActivePanel);
  if (toolMode !== 'edit') return null;

  const manager = CesiumManager.instance;
  const entity = manager?.editor.editing;
  if (!entity) return null;

  const name = entity.name || 'shape';

  return (
    <div
      className="panel absolute bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-2
                 rounded-md border px-2.5 py-1.5 shadow-xl"
      style={{ borderColor: 'var(--accent)' }}
    >
      <Pencil size={13} style={{ color: 'var(--accent)' }}/>
      <span className="text-2xs">
        Editing <b className="max-w-[200px] truncate align-bottom inline-block">{name}</b>
        {' '}— drag the orange corners
      </span>

      <div className="divider-y my-1"/>

      <button
        className="tool-button"
        style={{ minHeight: 24 }}
        title="Show the full list of editing gestures"
        onClick={() => setActivePanel('properties')}
      >
        Help
      </button>
      <button
        className="tool-button active"
        style={{ minHeight: 24 }}
        title="Finish editing and keep the changes (Esc)"
        onClick={() => {
          // Deselecting as well as ending the session: leaving the shape highlighted after the
          // handles have gone reads as "still editing", and for an image overlay the highlight is
          // a tint over the picture the operator was trying to look at.
          manager?.editor.disable();
          manager?.selection.select(null);
          manager?.setToolMode('navigate');
        }}
      >
        <Check size={13}/>Done
      </button>
    </div>
  );
}
