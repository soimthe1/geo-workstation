import { useEffect, useRef } from 'react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { BUNDLED_FIX, loadSavedSources } from '@/cesium/mapSources';
import { useWorkstationStore } from '@/store/workstationStore';

/**
 * The globe, as an inset surface in the shell grid.
 *
 * The map used to be a full-bleed layer with every panel floating on top of it. It is now a real
 * grid cell between the rail and the inspector, which is what lets the panels be opaque and docked
 * instead of translucent overlays.
 *
 * That change makes the container resize independently of the window — opening the inspector or
 * the timeline changes the canvas size while the window stays still. Cesium only listens for
 * *window* resize events, so without the observer below the canvas keeps its old dimensions and
 * the scene renders stretched until something else triggers a reflow.
 */
/** Resolves when the globe's tile queue first drains, or after 45 s - a dead server must not leave
 *  the indicator up forever. */
function firstViewLoaded(): Promise<void> {
  const globe = CesiumManager.instance?.viewer.scene.globe;
  if (!globe || globe.tilesLoaded) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { remove(); window.clearTimeout(timer); resolve(); };
    const remove = globe.tileLoadProgressEvent.addEventListener((queued: number) => { if (queued === 0) done(); });
    const timer = window.setTimeout(done, 45_000);
  });
}

export function MapViewport() {
  const ref = useRef<HTMLDivElement>(null);
  const setToast = useWorkstationStore(s => s.setToast);
  const graticule = useWorkstationStore(s => s.graticule);
  const breadcrumbMinutes = useWorkstationStore(s => s.breadcrumbMinutes);
  const currentScenario = useWorkstationStore(s => s.currentScenario);

  useEffect(() => {
    let cancelled = false;
    const container = ref.current;
    if (!container) return;

    CesiumManager.create(container)
      .then(async () => {
        /*
         * The installation's own map sources, loaded before any workspace.
         *
         * Here rather than inside `CesiumManager` because this is the one place that knows the
         * viewer has finished being built — and because the manager has no business knowing the
         * application has a backend.
         */
        if (cancelled) return;
        const { failed } = await loadSavedSources();
        // "Loading base maps" stays up until the first view's tiles are in, because connecting to a
        // source is quick and the tiles are what the operator is actually waiting for. Start-up
        // only: after this the map streams silently, as every map does.
        await firstViewLoaded();
        useWorkstationStore.getState().setBaseMapsLoading(false);
        const missing = useWorkstationStore.getState().bundledMissing;
        if (missing.length && !cancelled) {
          setToast({
            type: 'error',
            message: `Bundled data missing: ${missing.join(', ')}. Build it with ${BUNDLED_FIX} - see Layers.`,
          });
        } else if (failed.length && !cancelled) {
          // One message naming all of them. A toast per dead server buries the useful one.
          setToast({
            type: 'error',
            message: `Could not load ${failed.join(', ')}. They are listed in Layers, switched off.`,
          });
        }
      })
      .catch(error => {
        useWorkstationStore.getState().setBaseMapsLoading(false);
        if (!cancelled) setToast({ type: 'error', message: `Cesium failed to initialize: ${String(error)}` });
      });

    const observer = new ResizeObserver(() => {
      // `resize()` is cheap and idempotent; it early-returns when the canvas already matches.
      CesiumManager.instance?.viewer.resize();
    });
    observer.observe(container);

    return () => { cancelled = true; observer.disconnect(); };
  }, [setToast]);

  /*
   * The grid is driven from the store rather than from the button that toggles it, so that it
   * re-applies if the viewer is ever rebuilt and so the rail button stays a pure state change.
   * `setMode` returns immediately when the mode has not changed, so this costs nothing on the
   * renders it does not concern.
   */
  useEffect(() => {
    CesiumManager.instance?.graticule.setMode(graticule);
  }, [graticule]);

  /*
   * Trails are driven from here for the same reason: the manager owns the clock subscription and
   * the entities, and the store owns the operator's choice. Keeping the wiring in one place means
   * loading a different plan cannot leave the previous plan's history drawn on the map.
   */
  useEffect(() => {
    CesiumManager.instance?.tracks.setScenario(currentScenario);
  }, [currentScenario]);

  useEffect(() => {
    CesiumManager.instance?.tracks.setMinutes(breadcrumbMinutes);
  }, [breadcrumbMinutes]);

  return (
    <div className="map-surface relative min-h-0 flex-1 border" style={{ borderColor: 'var(--border)' }}>
      <div ref={ref} className="map-ltr absolute inset-0" aria-label="3D geospatial map"/>
    </div>
  );
}
