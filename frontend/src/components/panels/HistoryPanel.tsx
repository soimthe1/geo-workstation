import { useEffect, useState } from 'react';
import { Redo2, RotateCcw, Undo2 } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import { PanelIntro } from '@/components/layout/PanelIntro';

/**
 * Live view of the edit history.
 *
 * This panel used to be static prose plus a button that reported a scenario count. It now shows
 * the actual undo stack, which is the thing a user wants when they ask "what did I just do?".
 */
export function HistoryPanel() {
  const currentScenario = useWorkstationStore(s => s.currentScenario);
  const setToast = useWorkstationStore(s => s.setToast);
  const [, rerender] = useState(0);

  // The history lives outside React, so subscribe to it explicitly.
  useEffect(() => {
    const manager = CesiumManager.instance;
    if (!manager) return;
    const unsubscribe = manager.history.subscribe(() => rerender(v => v + 1));
    return () => { unsubscribe(); };
  }, []);

  const manager = CesiumManager.instance;
  const entries = manager?.history.entries ?? [];
  const canUndo = manager?.history.canUndo ?? false;
  const canRedo = manager?.history.canRedo ?? false;

  return (
    <div className="space-y-3 p-3 text-xs">
      <PanelIntro
        title="History"
        summary="Every change you have made to the map, newest first."
        steps={[
          'Drawing, moving, reshaping and deleting are all recorded here.',
          'Undo with the button below or Ctrl+Z; redo with Ctrl+Y.',
          'History covers map edits. Saved scenarios are versioned separately on the server.',
        ]}
      />

      <div className="flex gap-1">
        <button className="tool-button" disabled={!canUndo}
          title={manager?.history.nextUndoLabel ? `Undo: ${manager.history.nextUndoLabel}` : 'Nothing to undo'}
          onClick={() => { const label = manager?.undo(); if (label) setToast({ type: 'info', message: `Undo: ${label}` }); }}>
          <Undo2 size={13}/>Undo
        </button>
        <button className="tool-button" disabled={!canRedo}
          title={manager?.history.nextRedoLabel ? `Redo: ${manager.history.nextRedoLabel}` : 'Nothing to redo'}
          onClick={() => { const label = manager?.redo(); if (label) setToast({ type: 'info', message: `Redo: ${label}` }); }}>
          <Redo2 size={13}/>Redo
        </button>
      </div>

      <div>
        <div className="label">Map edits</div>
        {entries.length === 0 ? (
          <p style={{ color: 'var(--muted)' }}>Nothing yet. Draw something on the map.</p>
        ) : (
          <ol className="space-y-1">
            {entries.map((label, index) => (
              <li key={`${label}-${index}`}
                className="flex items-center gap-2 rounded border px-2 py-1"
                style={{ borderColor: 'var(--border)', opacity: index === 0 ? 1 : 0.7 }}>
                <span className="badge">{entries.length - index}</span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {index === 0 && <span className="text-2xs" style={{ color: 'var(--accent)' }}>latest</span>}
              </li>
            ))}
          </ol>
        )}
      </div>

      {currentScenario && (
        <div className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
          <div className="font-semibold">{currentScenario.name}</div>
          <div style={{ color: 'var(--muted)' }}>
            {new Date(currentScenario.start_time).toLocaleString()} → {new Date(currentScenario.end_time).toLocaleString()}
          </div>
          <button className="tool-button mt-1" title="Rewind the timeline to the start"
            onClick={() => CesiumManager.instance?.scenario.restart()}>
            <RotateCcw size={13}/>Replay from start
          </button>
        </div>
      )}
    </div>
  );
}
