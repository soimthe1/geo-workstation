import { X } from 'lucide-react';
import { useWorkstationStore } from '@/store/workstationStore';

interface Section {
  heading: string;
  rows: Array<[string, string]>;
}

const SECTIONS: Section[] = [
  {
    // First, because it is the one thing every session starts with and the one feature that was
    // previously reachable only from a button most people never found.
    heading: 'Finding things',
    rows: [
      ['Search box, top right', 'Places, layers, bookmarks and coordinates — all in one box'],
      ['Ctrl+K', 'Jump to the search box from anywhere, even while typing'],
      ['↑ ↓ then Enter', 'Move through the results and go to the highlighted one'],
      ['Type a name', 'Searches the installation\u2019s own place index; nothing leaves the network'],
      ['Paste a coordinate', 'Decimal, degrees/minutes, MGRS, GARS or UTM — offered first'],
      ['"Read as …"', 'Says how your text was understood, so a wrong reading is visible'],
      ['Identify a position', 'Properties tab, nothing selected — click the ground to name it'],
    ],
  },
  {
    heading: 'Moving around the map',
    rows: [
      ['Left drag', 'Pan the globe'],
      ['Right drag / scroll', 'Zoom in and out'],
      ['Middle drag / Ctrl+drag', 'Tilt and rotate'],
      ['Home button', 'Return to the starting view'],
    ],
  },
  {
    heading: 'Drawing',
    rows: [
      ['Draw button, then a shape', 'Start drawing'],
      ['Click', 'Add a corner'],
      ['Right-click or double-click', 'Finish a line or polygon'],
      ['Two clicks', 'Finish a rectangle, circle or ellipse'],
      ['Esc', 'Cancel the shape you are drawing'],
    ],
  },
  {
    heading: 'Selecting and changing shapes',
    rows: [
      ['Click a shape', 'Select it — it turns amber'],
      ['Click empty space', 'Clear the selection'],
      ['Properties → Edit shape', 'Show the orange corner handles'],
      ['Drag an orange dot', 'Move that corner'],
      ['Drag the shape body', 'Move the whole shape'],
      ['Shift+click an edge', 'Add a corner'],
      ['Right-click a dot', 'Remove that corner'],
      ['Delete', 'Delete the selected shape'],
      ['Ctrl+Z / Ctrl+Y', 'Undo / redo — covers draw, move, reshape and delete'],
    ],
  },
  {
    heading: 'Measuring',
    rows: [
      ['Measure → Distance', 'Draw a line; the geodesic length is reported'],
      ['Measure → Area', 'Draw a polygon; its area is reported'],
      ['Measure → Bearing', 'Draw a line; the initial bearing is reported'],
      ['Measure → Draw a line', 'A range/bearing line that stays on the map and keeps reading'],
      ['Click a mover for an end', 'The line anchors to it and follows it through playback'],
    ],
  },
  {
    heading: 'Coordinates and grids',
    rows: [
      ['Coordinates button', 'Convert between decimal, DMS, MGRS, GARS, UTM and Web Mercator'],
      ['Paste a position', 'Any of those notations; it says which one it read'],
      ['Grid button on the rail', 'Off → latitude/longitude grid → MGRS grid → off'],
      ['Settings → Coordinate display', 'Sets what the status bar and search show'],
      ['"What is here"', 'Asks the place index what is at a position'],
    ],
  },
  {
    heading: 'Tactical symbology',
    rows: [
      ['Symbology tab', 'Build any MIL-STD-2525C symbol by choosing what it is, level by level'],
      ['Cascading dropdowns', 'Each one fixes one more character of the 15-character code'],
      ['Manual function id', 'Type a code directly when the dropdowns do not offer it'],
      ['Place on map', 'Click a position to drop the symbol; it stays clamped to the ground'],
      ['Ready-made symbols', 'Click a preset to load it into the builder, then adjust it'],
      ['Artwork package', 'Install milstd2525-symbols.zip for the real icons — see docs/SYMBOLOGY.md'],
    ],
  },
  {
    heading: 'Analysing the ground',
    rows: [
      ['Analysis → Terrain', 'One line or one point: elevation profile, line of sight, viewshed'],
      ['Analysis → Ground', 'A whole area: slope and trafficability, dead ground, observer coverage'],
      ['Analysis → Routes', 'Best way across the ground, and where that way can be seen'],
      ['Area of interest', 'Set once on the Ground or Routes tab; every area tool reuses it'],
      ['Observers', 'Placed once; shared by dead ground, coverage and route exposure'],
      ['"How to use this"', 'Every tool carries its own steps, colour key and warnings'],
      ['Terrain tools need elevation', 'Without a Cesium ion token the globe is smooth and nothing blocks a view'],
    ],
  },
];

/** Keyboard and mouse reference. Nothing in the app previously explained any of this. */
export function HelpOverlay() {
  const open = useWorkstationStore(s => s.dialogs.help);
  const closeDialog = useWorkstationStore(s => s.closeDialog);
  if (!open) return null;

  return (
    <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/50 p-6"
      onClick={() => closeDialog('help')}>
      <div className="panel max-h-full w-[820px] overflow-auto rounded-lg border shadow-2xl"
        style={{ borderColor: 'var(--border)' }} onClick={e => e.stopPropagation()}>
        <header className="flex items-center border-b px-4 py-3" style={{ borderColor: 'var(--border)' }}>
          <div>
            <h2 className="text-sm font-semibold">How to use the workstation</h2>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>Press ? at any time to reopen this.</p>
          </div>
          <button className="ml-auto p-1" onClick={() => closeDialog('help')} title="Close"><X size={16}/></button>
        </header>

        <div className="grid grid-cols-2 gap-4 p-4 text-xs">
          {SECTIONS.map(section => (
            <section key={section.heading}>
              <h3 className="mb-1 font-semibold" style={{ color: 'var(--accent)' }}>{section.heading}</h3>
              <table className="w-full">
                <tbody>
                  {section.rows.map(([action, meaning]) => (
                    <tr key={action} className="border-t" style={{ borderColor: 'var(--border)' }}>
                      <td className="w-1/2 py-1 pr-2 font-mono text-2xs">{action}</td>
                      <td className="py-1" style={{ color: 'var(--muted)' }}>{meaning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>

        <footer className="border-t px-4 py-3 text-xs" style={{ borderColor: 'var(--border)', color: 'var(--muted)' }}>
          The status bar at the bottom always shows the active tool and what it expects you to do next.
        </footer>
      </div>
    </div>
  );
}
