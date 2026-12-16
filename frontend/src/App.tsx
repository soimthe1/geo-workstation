import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { useMapWebSocket } from '@/hooks/useMapWebSocket';
import { useWorkstationStore } from '@/store/workstationStore';
import { MapViewport } from '@/components/layout/MapViewport';
import { TopToolbar } from '@/components/layout/TopToolbar';
import { LeftToolbar } from '@/components/layout/LeftToolbar';
import { RightPanel } from '@/components/layout/RightPanel';
import { BottomStatusBar } from '@/components/layout/BottomStatusBar';
import { TimelineBar } from '@/components/layout/TimelineBar';
import { MapCompass } from '@/components/layout/MapCompass';
import { MapEditBar } from '@/components/layout/MapEditBar';
import { MapClockChip } from '@/components/layout/MapClockChip';
import { GanttTimeline } from '@/components/scenario/GanttTimeline';
import { Toast } from '@/components/layout/Toast';
import { HelpOverlay } from '@/components/layout/HelpOverlay';
import { AddDataDialog } from '@/components/dialogs/AddDataDialog';
import { CoordinatesDialog } from '@/components/dialogs/CoordinatesDialog';
import { ImageOverlayDialog } from '@/components/dialogs/ImageOverlayDialog';
import { MapSourcesDialog } from '@/components/dialogs/MapSourcesDialog';
import { SketchPad } from '@/components/layout/SketchPad';
import { SearchBox, focusSearchBox } from '@/components/search/SearchBox';
import {
  BookmarksDialog, DrawingDialog, HeatmapDialog, MeasurementDialog,
  OpenWorkspaceDialog, SettingsDialog,
} from '@/components/dialogs/ToolDialogs';

/**
 * Every subscription here is a narrow selector.
 *
 * Calling `useWorkstationStore()` with no argument subscribes to the entire store, so any state
 * change at all re-renders this component and therefore the whole tree.
 */
export default function App() {
  const theme = useWorkstationStore(s => s.theme);
  const rightPanelOpen = useWorkstationStore(s => s.rightPanelOpen);
  const setRightPanelOpen = useWorkstationStore(s => s.setRightPanelOpen);
  const dialogs = useWorkstationStore(s => s.dialogs);

  const { data: models = [] } = useQuery({ queryKey: ['models-root'], queryFn: api.listModels, retry: false });
  useMapWebSocket(models);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  /*
   * Global shortcuts.
   *
   * "?" opens help and is ignored inside a text field, because it is a character someone might be
   * typing. Ctrl+K puts the cursor in the header search box and is deliberately NOT ignored
   * there: it is the one shortcut that should work while typing, since the usual reason to reach
   * for it is to go and find the thing you were about to name.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        focusSearchBox();
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if (event.key === '?') useWorkstationStore.getState().openDialog('help');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    /*
     * The shell is a grid rather than a stack of floating overlays.
     *
     * Everything used to be absolutely positioned over a full-bleed map, which meant each panel
     * carried its own knowledge of the others' sizes — the inspector's height was literally
     * `bottom: timelineVisible ? 80 : 28`. Laying the regions out as grid tracks deletes that
     * whole class of coupling: the map is simply whatever space is left, and the panels are
     * opaque surfaces rather than translucent sheets over the globe.
     *
     * The inspector column is `auto` so it collapses to nothing when closed.
     */
    <main
      className={`app-shell theme-${theme} relative grid h-full w-full overflow-hidden`}
      style={{
        gridTemplateColumns: 'var(--w-rail) minmax(0, 1fr) auto',
        gridTemplateRows: 'var(--h-header) minmax(0, 1fr) var(--h-status)',
      }}
    >
      <TopToolbar/>
      <LeftToolbar/>

      <div className="relative col-start-2 row-start-2 flex min-w-0 flex-col gap-2 p-2">
        <MapViewport/>
        {/*
          The mission timeline sits between the map and the transport bar, which is where the
          reference layouts put it: the tracks belong next to the clock that drives them. Both
          hide themselves when no scenario is loaded, so an empty workspace is all map.
        */}
        {/*
          The scratch sheet covers the map only, never the panels, and only while sketching.
          Inside this cell so that it cannot end up over the inspector or the timeline.
        */}
        <SketchPad/>
        <MapEditBar/>

        <GanttTimeline/>
        <TimelineBar/>

        {/*
          The map's two heads-up corners, each as a single cluster.

          Controls used to position themselves individually over the map, which is how the old
          shell ended up with every panel encoding the others' offsets. A control that belongs on
          the map now joins a cluster and lets the cluster place it.

          LEADING: search, with the mission clock beneath it. Search is on the map rather than in
          the header because that is where every map application an operator has used puts it —
          Google, Cesium, ArcGIS, QGIS — and because this application's own division of labour
          puts document actions in the header and everything acting on the map out here.

          TRAILING is deliberately left almost empty. It is reserved for the navigation stack —
          compass, tilt, rotate, zoom — which is mandatory on a tactical display and is a column
          of controls rather than one button, so it needs the whole corner and some height. That
          cluster is therefore a vertical stack already: the navigation block drops in beneath the
          inspector's reopen button without anything else having to move.

          `start-*` and `end-*` are logical, so both clusters swap sides under Arabic RTL.
        */}
        <div className="absolute start-4 top-4 z-30 flex flex-col items-start gap-2">
          <SearchBox/>
          <MapClockChip/>
        </div>

        <div className="absolute end-4 top-4 z-30 flex flex-col items-end gap-2">
          {!rightPanelOpen && (
            <button
              className="panel shrink-0 rounded border px-2.5 py-1.5 text-xs shadow-lg"
              style={{ borderColor: 'var(--border)', minHeight: 34 }}
              title="Show the inspector panel"
              onClick={() => setRightPanelOpen(true)}
            >
              Open Panel
            </button>
          )}
          {/* The navigation stack this corner was reserved for. It sits under the panel button so
              the button never moves when the inspector opens and closes. */}
          <MapCompass/>
        </div>
      </div>

      <RightPanel/>
      <BottomStatusBar/>
      <Toast/>
      <HelpOverlay/>

      {dialogs.addData && <AddDataDialog/>}
      {dialogs.coordinates && <CoordinatesDialog/>}
      {dialogs.drawing && <DrawingDialog/>}
      {dialogs.measurement && <MeasurementDialog/>}
      {dialogs.bookmarks && <BookmarksDialog/>}
      {dialogs.openWorkspace && <OpenWorkspaceDialog/>}
      {dialogs.settings && <SettingsDialog/>}
      {dialogs.heatmap && <HeatmapDialog/>}
      {dialogs.imageOverlay && <ImageOverlayDialog/>}
      {dialogs.mapSources && <MapSourcesDialog/>}
    </main>
  );
}
