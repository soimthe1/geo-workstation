import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppWindow, ChevronDown, CircleHelp, Download, FilePlus2, FolderOpen, Import, LayoutGrid, Moon, Save, Settings, Sun, Upload,
} from 'lucide-react';
import { Cartesian2, Math as CesiumMath } from 'cesium';
import { fillAppUrl, runtimeConfig, type CompanionApp, type LinkView } from '@/config/runtime';
import { CesiumManager } from '@/cesium/CesiumManager';
import { useWorkstationStore } from '@/store/workstationStore';
import { saveWorkspace, workspacePayload } from '@/hooks/useWorkspace';
import { downloadJson } from '@/utils/download';
import { BrandMark } from '@/components/layout/BrandMark';
import { brand } from '@/brand';

/**
 * The application header: identity, the workspace being edited, and workspace-level actions.
 *
 * The redesign splits navigation in two. This bar carries actions on the *document* — create,
 * open, save, import, export. Everything that acts on the map moved out: tools and panels to the
 * left rail, and search onto the canvas itself, where every other map application puts it.
 * Before, all of it lived here in one eighteen-button row that scrolled sideways, grouped
 * nothing, and repeated four of the rail's own buttons.
 */

const itemClass = 'tool-button shrink-0';

/**
 * The ground at the centre of the map, for a companion app's launch link. The camera's own
 * position is not it: on a tilted view the camera can be kilometres behind what is on screen.
 */
function currentView(): LinkView | null {
  const viewer = CesiumManager.instance?.viewer;
  if (!viewer) return null;
  const camera = viewer.camera;
  const canvas = viewer.scene.canvas;
  const centre = camera.pickEllipsoid(new Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
  const at = centre ? viewer.scene.globe.ellipsoid.cartesianToCartographic(centre) : camera.positionCartographic;
  // The region on screen, for an app that works on an area (a sand-table app builds its terrain from it).
  // Undefined when sky shows in a corner: an extent clipped at the horizon would be a lie.
  const rect = camera.computeViewRectangle();
  const region = rect && {
    west: CesiumMath.toDegrees(rect.west), south: CesiumMath.toDegrees(rect.south),
    east: CesiumMath.toDegrees(rect.east), north: CesiumMath.toDegrees(rect.north),
    // The larger side, in km, at the centre latitude: what "size" means to a square sand table.
    sizeKm: Math.max(rect.width * Math.cos(at.latitude), rect.height) * 6371.0088,
  };
  return {
    lat: CesiumMath.toDegrees(at.latitude), lon: CesiumMath.toDegrees(at.longitude),
    height: camera.positionCartographic.height, heading: CesiumMath.toDegrees(camera.heading),
    ...region,
  };
}

function AppIcon({ app }: { app: CompanionApp }) {
  // Height fixed, width free: a mark that is not square (e.g. 40x24) must not be squashed.
  if (app.icon) return <img src={app.icon} alt="" style={{ height: 18, width: 'auto', maxWidth: 30 }}/>;
  return <AppWindow size={16}/>;
}

/**
 * Companion applications (configured in ui.apps) in one menu. They are separate applications - their
 * own codebase, their own container, no shared state and no iframe. Each entry opens its app in a
 * new tab with the current view and on-screen region filled into its link; that is the whole
 * contract. One menu rather than a button per app, because every app added widened the header.
 */
function AppsMenu() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const apps = runtimeConfig.apps;
  if (!apps.length) return null;
  const launch = (app: CompanionApp) => {
    setOpen(false);
    window.open(fillAppUrl(app.url, currentView()), '_blank', 'noopener,noreferrer');
  };
  return (
    // Inline position: .tool-button is declared after the utilities, so a `relative` class loses.
    <div ref={box} style={{ position: 'relative' }}>
      <button className={itemClass} aria-haspopup="menu" aria-expanded={open}
        title="Open a companion application at this view, in a new tab" onClick={() => setOpen(o => !o)}>
        <LayoutGrid size={15}/>Apps<ChevronDown size={13}/>
      </button>
      {open && (
        <div role="menu" className="panel-raised brand-popover rounded-md border"
          style={{ position: 'absolute', insetInlineEnd: 0, top: 'calc(100% + 4px)', zIndex: 60, width: 300, padding: 4 }}>
          {apps.map(app => (
            <button key={app.name} role="menuitem" className="w-full rounded px-2 py-2 text-start hover:bg-[var(--panel)]"
              style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }} onClick={() => launch(app)}>
              <span style={{ marginTop: 2, flexShrink: 0 }}><AppIcon app={app}/></span>
              <span>
                <span className="block text-sm font-semibold">{app.name}</span>
                <span className="block text-2xs text-[var(--muted)]">{app.title}</span>
              </span>
            </button>
          ))}
          <div className="px-2 pb-1 pt-2 text-2xs text-[var(--muted)]">Opens in a new tab at the centre and region you are looking at.</div>
        </div>
      )}
    </div>
  );
}

// Narrow selectors only: this toolbar is always mounted, so a whole-store subscription would
// re-render it on every unrelated state change.
export function TopToolbar() {
  const { t } = useTranslation();
  const workspaceName = useWorkstationStore(s => s.workspaceName);
  const theme = useWorkstationStore(s => s.theme);
  const setTheme = useWorkstationStore(s => s.setTheme);
  const setToast = useWorkstationStore(s => s.setToast);
  const newWorkspace = useWorkstationStore(s => s.newWorkspace);
  const openDialog = useWorkstationStore(s => s.openDialog);

  const action = (dialog: string) => openDialog(dialog);
  const save = async () => {
    try { await saveWorkspace(false); setToast({ type: 'success', message: 'Workspace saved.' }); }
    catch (error) { setToast({ type: 'error', message: `Save failed: ${String(error)}` }); }
  };
  const saveAs = async () => {
    const name = window.prompt('Workspace name', `${workspaceName} Copy`);
    if (!name) return;
    try { await saveWorkspace(true, name); setToast({ type: 'success', message: `Saved as ${name}.` }); }
    catch (error) { setToast({ type: 'error', message: `Save As failed: ${String(error)}` }); }
  };

  return (
    <header
      className="surface brand-header col-span-full flex items-center gap-2 border-b px-3"
      style={{ height: 'var(--h-header)', borderColor: 'var(--border)' }}
    >
      {/* The logo lock-up: icon, then the Arabic name over the letter-spaced Latin one (or the name
          alone when the brand has none), the title-bar divider and the tagline. The workspace being
          edited stays under the tagline. */}
      <div className="flex min-w-0 shrink-0 items-center gap-2.5 pr-2">
        <span className="brand-icon" title={`${brand.name} — ${brand.tagline ?? ''}`}><BrandMark size={34}/></span>
        {brand.name_ar
          ? <div className="flex flex-col items-start leading-none" lang="ar">
              <span className="brand-name-ar">{brand.name_ar}</span>
              <span className="brand-name-en" lang="en">{brand.name.toUpperCase()}</span>
            </div>
          : <span className="brand-name-ar whitespace-nowrap" lang="en">{brand.name}</span>}
        <div className="divider-y mx-1 hidden self-stretch lg:block" style={{ marginBlock: 10 }}/>
        <div className="hidden min-w-0 lg:block">
          <div className="truncate text-2xs leading-tight" style={{ color: 'var(--muted)' }}>{t('tagline')}</div>
          <div className="truncate text-xs font-semibold leading-tight" title="Workspace">{workspaceName}</div>
        </div>
      </div>

      <div className="divider-y my-3"/>

      <nav
        aria-label="Workspace actions"
        className="scrollbar-thin flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap"
      >
        <button className={itemClass} title="Start an empty workspace (does not delete saved ones)"
          onClick={() => { newWorkspace(); setToast({ type: 'info', message: 'New workspace created in memory.' }); }}>
          <FilePlus2 size={15}/>{t('newWorkspace')}
        </button>
        <button className={itemClass} title="Load a saved workspace, or the ready-made demo"
          onClick={() => action('openWorkspace')}><FolderOpen size={15}/>{t('openWorkspace')}</button>
        <button className={itemClass} title="Save layers, bookmarks, drawings and placed models to the database"
          onClick={save}><Save size={15}/>{t('save')}</button>
        <button className={itemClass} title="Save a copy under a new name"
          onClick={saveAs}><Save size={15}/>{t('saveAs')}</button>

        <div className="divider-y mx-1.5 my-2"/>

        <button className={itemClass} title="Connect a service or import a file into this workspace"
          onClick={() => action('addData')}><Import size={15}/>{t('import')}</button>
        <button className={itemClass} title="Download this workspace as a JSON file"
          onClick={() => downloadJson(`${workspaceName.replace(/\s+/g, '-').toLowerCase()}.workspace.json`, workspacePayload())}>
          <Download size={15}/>{t('export')}
        </button>

      </nav>

      <div className="flex shrink-0 items-center gap-1">
        {/* The header's one primary action, outside the scrolling menu so it is never scrolled away. */}
        <button className="btn-primary me-1" title="Connect WMS, WMTS, WFS, XYZ/TMS, ArcGIS, 3D Tiles or upload a file"
          onClick={() => action('addData')}><Upload size={15}/>{t('addData')}</button>
        {/* Shown only when ui.apps holds a valid http(s) address: a menu that
            opens nothing reads as a broken feature rather than an uninstalled one. */}
        <AppsMenu/>
        <button className="icon-button" title="Theme, language and coordinate display format"
          onClick={() => action('settings')}><Settings size={16}/></button>
        <button className="icon-button" title="How to use the workstation (press ?)"
          onClick={() => openDialog('help')}><CircleHelp size={16}/></button>
        <button className="icon-button" title="Toggle light / dark theme"
          onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          {theme === 'dark' ? <Sun size={16}/> : <Moon size={16}/>}
        </button>
      </div>
    </header>
  );
}
