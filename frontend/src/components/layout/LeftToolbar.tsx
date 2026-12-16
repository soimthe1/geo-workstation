import * as Cesium from 'cesium';
import { useEffect, useState } from 'react';
import {
  BarChart3, BookmarkPlus, Box, Boxes, ClipboardList, Compass, Database, Grid3x3, Hand,
  Highlighter, History, Home, Image, Layers3, MapPin, MousePointer2, PanelLeftClose, PanelLeftOpen,
  Pencil, Ruler, ScanSearch, Shapes, Waypoints, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
// `ActivePanel` is declared by the store alongside the panels it names, not by the domain
// types — importing it from there resolved to nothing and was failing the type check.
import type { ActivePanel, GraticuleMode } from '@/store/workstationStore';
import type { ToolMode } from '@/types/domain';

/**
 * The context rail: what you do to the map, and which panel you do it in.
 *
 * The design package puts a 48–56px tool rail on the leading edge and a single task panel beside
 * it. This is that rail. It gathers three groups that were previously split between a floating
 * column of unlabelled icons and a sideways-scrolling header:
 *
 *   navigate — camera and pointer mode
 *   create   — the tools that add something to the map
 *   panels   — the workspace panels
 *
 * Active state is carried by a bar on the leading edge as well as by colour, because the guide is
 * explicit that state must never depend on colour alone. Every button has a tooltip: the rail is
 * compact, and the operators of this application are not GIS specialists, so nothing here is expected
 * to be recognised from its glyph.
 */

const RAIL_KEY = 'geoworkstation.rail';

interface RailButton {
  title: string;
  /** The word under the icon's meaning. The tooltip says more; this is what is read at a glance. */
  label: string;
  icon: LucideIcon;
  action: () => void;
  /** Lights up while this canvas mode is active. */
  mode?: ToolMode;
  /** Lights up while this panel is the one on screen. */
  panel?: ActivePanel;
  /** Lights up while this state is set, for a button that is a toggle rather than a mode. */
  on?: boolean;
}

export function LeftToolbar() {
  const toolMode = useWorkstationStore(s => s.toolMode);
  const activePanel = useWorkstationStore(s => s.activePanel);
  const rightPanelOpen = useWorkstationStore(s => s.rightPanelOpen);
  const setActivePanel = useWorkstationStore(s => s.setActivePanel);
  const openDialog = useWorkstationStore(s => s.openDialog);
  const graticule = useWorkstationStore(s => s.graticule);
  const setGraticule = useWorkstationStore(s => s.setGraticule);
  const sketching = useWorkstationStore(s => s.sketching);
  const setSketching = useWorkstationStore(s => s.setSketching);

  /*
   * Labels or icons only. A class on <html> rather than component state, because the rail's width
   * is the grid's first track (--w-rail) and the grid lives in App; the map's ResizeObserver then
   * resizes the globe. Remembered per browser - an operator who wants the map space wants it
   * every time.
   */
  const [railCollapsed, setRailCollapsedState] = useState(() => {
    try { return localStorage.getItem(RAIL_KEY) === 'collapsed'; } catch { return false; }
  });
  useEffect(() => { document.documentElement.classList.toggle('rail-collapsed', railCollapsed); }, [railCollapsed]);
  const setRailCollapsed = (collapsed: boolean) => {
    setRailCollapsedState(collapsed);
    try { localStorage.setItem(RAIL_KEY, collapsed ? 'collapsed' : 'expanded'); } catch { /* storage unavailable */ }
  };

  const manager = () => CesiumManager.instance;
  const setMode = (mode: ToolMode) => manager()?.setToolMode(mode);

  const navigate: RailButton[] = [
    { title: 'Home view', label: 'Home view', icon: Home, action: () => manager()?.camera.home() },
    { title: 'Zoom in', label: 'Zoom in', icon: ZoomIn, action: () => manager()?.camera.zoomIn() },
    { title: 'Zoom out', label: 'Zoom out', icon: ZoomOut, action: () => manager()?.camera.zoomOut() },
    {
      title: 'Switch between 2D and 3D',
      label: '2D / 3D',
      icon: Box,
      action: () => manager()?.camera.setSceneMode(
        manager()?.viewer.scene.mode === Cesium.SceneMode.SCENE2D ? '3D' : '2D',
      ),
    },
    { title: 'Pan and rotate the globe', label: 'Pan', icon: Hand, action: () => setMode('navigate'), mode: 'navigate' },
    { title: 'Select a feature by clicking it', label: 'Select', icon: MousePointer2, action: () => setMode('select'), mode: 'select' },
    {
      title: 'Identify — click anything to see its details',
      label: 'Identify',
      icon: ScanSearch,
      action: () => { setMode('identify'); setActivePanel('properties'); },
      mode: 'identify',
    },
  ];

  const create: RailButton[] = [
    { title: 'Draw points, lines, polygons, rectangles, circles and ellipses', label: 'Draw', icon: Pencil, action: () => openDialog('drawing'), mode: 'draw' },
    { title: 'Measure distance, area or bearing on the globe', label: 'Measure', icon: Ruler, action: () => openDialog('measurement'), mode: 'measure' },
    { title: 'Coordinates — convert between decimal, DMS, MGRS, GARS and UTM, paste a position in any of them, and look up what is at one', label: 'Coordinates', icon: Compass, action: () => openDialog('coordinates') },
    {
      label: 'Grid',
      /*
       * One button cycling three states rather than three buttons, because the rail is already
       * nineteen icons long and the states are mutually exclusive. The tooltip names what the
       * next press does, so the cycle does not have to be discovered by pressing it.
       */
      title: graticule === 'off'
        ? 'Show a latitude and longitude grid over the map'
        : graticule === 'latlon'
          ? 'Latitude/longitude grid is on — switch to an MGRS grid'
          : 'MGRS grid is on — turn the grid off',
      icon: Grid3x3,
      on: graticule !== 'off',
      action: () => setGraticule(
        (graticule === 'off' ? 'latlon' : graticule === 'latlon' ? 'mgrs' : 'off') as GraticuleMode,
      ),
    },
    { title: 'Save the current camera view and return to it later', label: 'Bookmarks', icon: BookmarkPlus, action: () => openDialog('bookmarks') },
    { title: 'Turn a point layer into a density heatmap', label: 'Heatmap', icon: MapPin, action: () => openDialog('heatmap') },
    { title: 'Image overlay — drape a scanned map or a photograph on the terrain and drag it into place', label: 'Image overlay', icon: Image, action: () => openDialog('imageOverlay') },
    {
      label: 'Sketch',
      // A scratch sheet, not a drawing tool. Nothing drawn on it is a feature, enters the
      // undo stack, or is saved anywhere — which is why it is a toggle rather than a mode.
      title: sketching ? 'Put the pen down (Esc)' : 'Sketch — scribble over the map with a stylus or the mouse. Nothing is saved.',
      icon: Highlighter,
      on: sketching,
      action: () => setSketching(!sketching),
    },
  ];

  const panels: RailButton[] = [
    { title: 'Layers — turn layers on and off, reorder, change opacity', label: 'Layers', icon: Layers3, action: () => setActivePanel('layers'), panel: 'layers' },
    { title: 'Analysis — terrain profile, line of sight, viewshed, slope, dead ground, routing', label: 'Analysis', icon: BarChart3, action: () => setActivePanel('analysis'), panel: 'analysis' },
    { title: 'Scenario Studio — build a time-animated movement plan and play it back', label: 'Scenario', icon: Waypoints, action: () => setActivePanel('scenario'), panel: 'scenario' },
    { title: 'Symbology — build any MIL-STD-2525C tactical symbol and place it', label: 'Symbology', icon: Shapes, action: () => setActivePanel('symbology'), panel: 'symbology' },
    { title: '3D models — browse the catalogue and place models on the globe', label: '3D models', icon: Boxes, action: () => setActivePanel('models'), panel: 'models' },
    { title: 'Properties — inspect, rename, reshape or delete the selected feature', label: 'Properties', icon: ClipboardList, action: () => setActivePanel('properties'), panel: 'properties' },
    { title: 'History — everything drawn, moved, reshaped or deleted, with undo', label: 'History', icon: History, action: () => setActivePanel('history'), panel: 'history' },
    { title: 'Map sources — the WMS, WMTS, tile and terrain servers this workstation always has. Saved on the server and loaded at startup.', label: 'Map sources', icon: Database, action: () => openDialog('mapSources') },
  ];

  const render = (button: RailButton) => {
    const active = button.on
      || (button.mode !== undefined && button.mode === toolMode)
      || (button.panel !== undefined && button.panel === activePanel && rightPanelOpen);
    return (
      <button
        key={button.title}
        className="rail-button rail-item"
        title={button.title}
        aria-label={button.title}
        aria-pressed={active}
        onClick={button.action}
      >
        <button.icon size={17}/>
        <span className="rail-label">{button.label}</span>
      </button>
    );
  };

  // Panels first, as in the wireframe: they are where the operator spends the session. Tools and
  // camera controls follow; the camera group last because the map's own compass stack repeats it.
  return (
    <nav
      aria-label="Tools and panels"
      className="surface scrollbar-thin row-start-2 flex flex-col gap-0.5 overflow-y-auto border-e px-2 py-2"
      style={{ width: 'var(--w-rail)', borderColor: 'var(--border)' }}
    >
      <button
        className="rail-button rail-item rail-toggle"
        title={railCollapsed ? 'Show labels' : 'Icons only'}
        aria-label={railCollapsed ? 'Expand the tool rail' : 'Collapse the tool rail'}
        aria-expanded={!railCollapsed}
        onClick={() => setRailCollapsed(!railCollapsed)}
      >
        {railCollapsed ? <PanelLeftOpen size={17}/> : <PanelLeftClose size={17}/>}
        <span className="rail-label">Collapse</span>
      </button>
      <div className="divider-x mx-1 my-1"/>
      {panels.map(render)}
      <div className="divider-x mx-1 my-1.5"/>
      {create.map(render)}
      <div className="divider-x mx-1 my-1.5"/>
      {navigate.map(render)}
    </nav>
  );
}
