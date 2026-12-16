import { useEffect, useMemo, useState } from 'react';
import {
  Copy, MapPin, Move, PackageCheck, PackageX, Pencil, Search, Shapes, Trash2, Crosshair,
} from 'lucide-react';
import { CesiumManager } from '@/cesium/CesiumManager';
import type { PlacedSymbol } from '@/cesium/SymbolManager';
import { SymbolPackage } from '@/milstd/SymbolPackage';
import { SymbolThumb } from '@/milstd/SymbolThumb';
import {
  AFFILIATIONS, BATTLE_DIMENSIONS, CODING_SCHEMES, DEFAULT_SIDC, ECHELONS, HQ_TASK_FORCE,
  MOBILITY, ORDER_OF_BATTLE, STATUSES, composeSidc, describeSidc, parseSidc, validateSidc,
  type Sidc, type SidcOption,
} from '@/milstd/sidc';
import { STARTER_FUNCTION_IDS, buildHierarchy, describePath, nodePath } from '@/milstd/hierarchy';
import { PanelIntro } from '@/components/layout/PanelIntro';
import { ToolGuide } from '@/components/layout/ToolGuide';
import { toDegrees } from '@/components/panels/useTerrainWorkspace';
import { SYMBOL_SIZES, useWorkstationStore } from '@/store/workstationStore';

/** How many search hits to draw at once. Composing artwork is a canvas operation per symbol. */
const LIMIT = 60;

/** A labelled dropdown over a list of coded options. */
function CodeSelect({ label, hint, options, value, onChange }: {
  label: string;
  hint?: string;
  options: SidcOption[];
  value: string;
  onChange: (code: string) => void;
}) {
  const selected = options.find(o => o.code === value);
  return (
    <label className="block">
      <span className="label">{label}</span>
      <select className="input w-full" value={value} onChange={e => onChange(e.target.value)}>
        {options.map(option => (
          <option key={option.code} value={option.code}>{option.label}</option>
        ))}
      </select>
      {(selected?.hint || hint) && (
        <span style={{ color: 'var(--muted)' }}>{selected?.hint ?? hint}</span>
      )}
    </label>
  );
}

/**
 * MIL-STD-2525C symbol builder.
 *
 * The dropdowns cascade the way the standard itself is organised: the coding scheme, then who it
 * is, then what medium it operates in, then a chain of function dropdowns that narrows from the
 * broadest category down to the exact thing. Every choice rewrites one position of the fifteen-
 * character code, which is shown live so the result can be checked or pasted elsewhere.
 */
export function SymbologyPanel() {
  const setToast = useWorkstationStore(s => s.setToast);
  const symbology = useWorkstationStore(s => s.symbology);
  const patch = useWorkstationStore(s => s.patchSymbology);

  const manager = CesiumManager.instance;
  // Derived from the globe rather than held here, so the list still reflects reality after a
  // panel switch, a Delete keypress or an undo — all of which happen outside this component.
  const [revision, setRevision] = useState(0);
  const placed: PlacedSymbol[] = manager ? manager.symbols.list() : [];
  const refresh = () => setRevision(v => v + 1);
  void revision;
  const [packageState, setPackageState] = useState<'checking' | 'installed' | 'absent'>('checking');
  const [manualFunction, setManualFunction] = useState('');
  const [search, setSearch] = useState('');
  /** The placed symbol being edited, if any. */
  const [editingId, setEditingId] = useState<string | null>(null);

  const sidc = symbology.sidc;
  const setSidc = (patchValue: Partial<Sidc>) => patch({ sidc: { ...sidc, ...patchValue } });

  useEffect(() => {
    void SymbolPackage.load().then(pkg => {
      setPackageState(pkg ? 'installed' : 'absent');
      if (pkg) void manager?.symbols.refreshAll();
    });
  }, [manager]);

  // Function ids come from the installed artwork package when there is one, so the cascade is
  // exactly as complete as the data behind it, and from the starter set when there is not.
  const functionIds = useMemo(() => {
    const key = `${sidc.scheme}${sidc.dimension}`.toUpperCase();
    const fromPackage = SymbolPackage.loaded?.functionIds(sidc.scheme, sidc.dimension) ?? [];
    return fromPackage.length ? fromPackage : (STARTER_FUNCTION_IDS[key] ?? []);
  }, [sidc.scheme, sidc.dimension, packageState]);

  const roots = useMemo(
    () => buildHierarchy(sidc.scheme, sidc.dimension, functionIds),
    [sidc.scheme, sidc.dimension, functionIds],
  );

  const path = nodePath(roots, symbology.functionPath);
  const code = composeSidc(sidc);
  const problems = validateSidc(code);
  const functionLabel = path.at(-1)?.label ?? '';
  const isEquipment = sidc.dimension === 'G' && sidc.functionId.startsWith('E');

  /** Chooses a node at one level of the cascade, discarding anything below it. */
  const chooseAt = (level: number, prefix: string) => {
    const nextPath = prefix
      ? [...symbology.functionPath.slice(0, level), prefix]
      : symbology.functionPath.slice(0, level);
    const node = nodePath(roots, nextPath).at(-1);
    patch({ functionPath: nextPath });
    setSidc({ functionId: node?.functionId ?? (nextPath.at(-1) ?? '') });
  };

  /** Levels to render: one dropdown per level that has options. */
  const levels: Array<{ options: typeof roots; value: string }> = [];
  let cursor = roots;
  for (let i = 0; cursor.length; i++) {
    levels.push({ options: cursor, value: symbology.functionPath[i] ?? '' });
    const chosen = cursor.find(n => n.prefix === symbology.functionPath[i]);
    if (!chosen) break;
    cursor = chosen.children;
  }

  const matches = useMemo(() => {
    const needle = search.trim().toUpperCase();
    if (!needle) return [];
    return functionIds.filter(id => id.includes(needle)).slice(0, LIMIT);
  }, [search, functionIds]);


  const placeOnMap = async () => {
    if (!manager) return;
    const point = await manager.pickPoint('Click where the symbol goes. Esc to cancel.');
    if (!point) return;
    const record = await manager.symbols.place(code, toDegrees(point), symbology.designation);
    manager.selection.selectById(record.id);
    refresh();
    setToast({ type: 'success', message: `Placed ${record.description}. Drag is not supported; use Move.` });
  };

  /**
   * Loads a placed symbol back into the builder so it can be changed.
   *
   * Editing beats deleting and re-dropping: the position is kept exactly, the designation is kept,
   * and the symbol keeps its id so anything referring to it still does.
   */
  const startEditing = (item: PlacedSymbol) => {
    patch({ sidc: parseSidc(item.sidc), functionPath: [], designation: item.designation });
    setManualFunction('');
    setEditingId(item.id);
    manager?.selection.selectById(item.id);
    setToast({ type: 'info', message: `Editing ${item.designation || item.sidc}. Adjust it, then press Apply.` });
  };

  const applyEdit = async () => {
    if (!editingId || !manager) return;
    await manager.symbols.edit(editingId, code, symbology.designation);
    refresh();
    setEditingId(null);
    setToast({ type: 'success', message: 'Symbol updated in place.' });
  };

  /** Moves an already-placed symbol by picking a new position on the globe. */
  const moveSymbol = async (id: string) => {
    if (!manager) return;
    manager.selection.selectById(id);
    const point = await manager.pickPoint('Click the new position for this symbol. Esc to cancel.');
    if (!point) return;
    manager.symbols.move(id, toDegrees(point));
    refresh();
    setToast({ type: 'success', message: 'Symbol moved.' });
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setToast({ type: 'success', message: `Copied ${code}` });
    } catch {
      setToast({ type: 'info', message: `Select and copy: ${code}` });
    }
  };

  return (
    <div className="space-y-3 p-3 text-xs">
      <PanelIntro
        title="Tactical symbology (MIL-STD-2525C)"
        summary="Build any symbol by choosing what it is, one level at a time."
        steps={[
          'Work down the dropdowns: scheme, then affiliation, then the medium it operates in, then what it actually is.',
          'Each choice rewrites one part of the 15-character code shown at the bottom. Nothing is hidden from you.',
          'Set the size (echelon) and any headquarters or task-force role — these draw as marks above and beside the frame.',
          'Press "Place on map" and click a position, or copy the code to use it elsewhere.',
          'Symbols placed here can be attached to scenario entities so they animate along a route.',
        ]}
      />

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><Shapes size={14}/><b>What is it?</b></div>
        <ToolGuide
          answers="The four fixed parts of every code: which catalogue the symbol comes from, whose side it is on, what medium it operates in, and whether it is there now or only planned."
          steps={[
            'Coding scheme is almost always Warfighting — units, equipment and installations.',
            'Affiliation decides the frame shape and colour: friend is a blue rectangle, hostile a red diamond, neutral a green square, unknown a yellow cloverleaf.',
            'Battle dimension decides whether the frame is closed, open at the bottom (air) or open at the top (subsurface).',
            'Status "planned" draws the frame dashed instead of solid.',
          ]}
          legend={[
            { colour: '#80e0ff', label: 'Friend', note: 'rectangle' },
            { colour: '#ff8080', label: 'Hostile', note: 'diamond' },
            { colour: '#aaffaa', label: 'Neutral', note: 'square' },
            { colour: '#ffff80', label: 'Unknown', note: 'cloverleaf' },
          ]}
        />
        <div className="mt-2 space-y-2">
          <CodeSelect label="Coding scheme" options={CODING_SCHEMES} value={sidc.scheme}
            onChange={scheme => { patch({ functionPath: [] }); setSidc({ scheme, functionId: '------' }); }}/>
          <CodeSelect label="Affiliation" options={AFFILIATIONS} value={sidc.affiliation}
            onChange={affiliation => setSidc({ affiliation })}/>
          <CodeSelect label="Battle dimension" options={BATTLE_DIMENSIONS} value={sidc.dimension}
            onChange={dimension => { patch({ functionPath: [] }); setSidc({ dimension, functionId: '------' }); }}/>
          <CodeSelect label="Status" options={STATUSES} value={sidc.status}
            onChange={status => setSidc({ status })}/>
        </div>
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><Crosshair size={14}/><b>Narrow it down</b></div>
        <ToolGuide
          answers="The six characters that say what the thing actually is. Each dropdown fixes one more character, so the list gets shorter and more specific as you go."
          steps={[
            'Start at the top dropdown and work down. A new dropdown appears whenever the choice you made has anything under it.',
            'Stop wherever you like — a broad category is a valid symbol on its own.',
            'Choose "—" at any level to go back up to that level.',
            'If you already know the six-character function id, type it into the manual field and skip the dropdowns entirely.',
          ]}
          caveats={[
            'Entries shown as a raw code rather than a name have no trusted plain-English label in this build. The code is still correct; only the name is missing.',
            'With no symbol package installed the cascade only offers broad categories. Install the package, or type the code by hand.',
          ]}
        />

        {levels.length === 0 && (
          <p className="mt-2" style={{ color: 'var(--muted)' }}>
            No function list for this scheme and dimension. Use the manual field below.
          </p>
        )}

        <div className="mt-2 space-y-2">
          {levels.map((level, index) => (
            <label key={index} className="block">
              <span className="label">{index === 0 ? 'Category' : `Level ${index + 1}`}</span>
              <select className="input w-full" value={level.value}
                onChange={e => chooseAt(index, e.target.value)}>
                <option value="">—</option>
                {level.options.map(node => (
                  <option key={node.prefix} value={node.prefix}>{node.label}</option>
                ))}
              </select>
              {level.options.find(n => n.prefix === level.value)?.hint && (
                <span style={{ color: 'var(--muted)' }}>
                  {level.options.find(n => n.prefix === level.value)!.hint}
                </span>
              )}
            </label>
          ))}
        </div>

        {path.length > 0 && (
          <p className="mt-2" style={{ color: 'var(--muted)' }}>Chosen: <b>{describePath(path)}</b></p>
        )}

        <label className="mt-2 block">
          <span className="label">Or type the function id (6 characters)</span>
          <div className="flex gap-1">
            <input className="input font-mono uppercase" maxLength={6} placeholder="UCI---"
              value={manualFunction} onChange={e => setManualFunction(e.target.value.toUpperCase())}/>
            <button className="tool-button" disabled={!manualFunction}
              title="Use this function id instead of the dropdown selection"
              onClick={() => { patch({ functionPath: [] }); setSidc({ functionId: manualFunction }); }}>
              Apply
            </button>
          </div>
          <span style={{ color: 'var(--muted)' }}>
            Anything the dropdowns do not offer can be entered here, so no symbol is out of reach.
          </span>
        </label>
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><b>Size and role</b></div>
        <ToolGuide
          answers="How big the formation is, and whether it is a headquarters, a task force or a deception. These draw as marks above and beside the frame rather than changing the icon."
          steps={[
            'Echelon is the size: dots for team through platoon, bars for company through regiment, crosses for brigade and above.',
            'Headquarters adds a staff line running down from the bottom-left of the frame.',
            'Task force adds a bracket over the frame; feint or dummy adds a dashed inverted V.',
            'For equipment rather than a unit, the same position carries mobility instead — wheels, tracks, towed and so on.',
          ]}
        />
        <div className="mt-2 space-y-2">
          <CodeSelect label="Headquarters / task force / feint" options={HQ_TASK_FORCE}
            value={sidc.hqTaskForce} onChange={hqTaskForce => setSidc({ hqTaskForce })}/>
          <CodeSelect
            label={isEquipment ? 'Mobility' : 'Echelon (size)'}
            options={isEquipment ? MOBILITY : ECHELONS}
            value={sidc.modifier}
            onChange={modifier => setSidc({ modifier })}/>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              <span className="label">Country (2 letters)</span>
              <input className="input font-mono uppercase" maxLength={2} value={sidc.country}
                onChange={e => setSidc({ country: e.target.value.toUpperCase() || '--' })}/>
            </label>
            <CodeSelect label="Order of battle" options={ORDER_OF_BATTLE}
              value={sidc.orderOfBattle} onChange={orderOfBattle => setSidc({ orderOfBattle })}/>
          </div>
          <label className="block">
            <span className="label">Size on the map</span>
            <select className="input w-full" value={symbology.symbolSize}
              onChange={e => {
                patch({ symbolSize: Number(e.target.value) });
                manager?.symbols.applySize();
                void manager?.scenario.refreshSymbols();
              }}>
              {SYMBOL_SIZES.map(option => (
                <option key={option.pixels} value={option.pixels}>
                  {option.label} ({option.pixels} px)
                </option>
              ))}
            </select>
            <span style={{ color: 'var(--muted)' }}>
              A fixed size on screen. Symbols mark a position, so they do not grow or shrink as you
              zoom — the same convention every tactical display uses.
            </span>
          </label>

          <label className="block">
            <span className="label">Designation (free text drawn beside the symbol)</span>
            <input className="input" placeholder="2 PARA" value={symbology.designation}
              onChange={e => patch({ designation: e.target.value })}/>
          </label>
        </div>
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><b>Result</b></div>
        <div className="mt-2 flex items-center gap-3">
          <span style={{ background: 'var(--panel2)', borderRadius: 4, padding: 4 }}>
            <SymbolThumb code={code} size={96} title={describeSidc(sidc, functionLabel)}/>
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-mono text-sm font-bold tracking-wider" data-testid="sidc">{code}</div>
            <div className="mt-1" style={{ color: 'var(--muted)' }}>
              {describeSidc(sidc, functionLabel) || 'Nothing chosen yet'}
            </div>
          </div>
        </div>

        {problems.length > 0 && (
          <ul className="mt-2 list-disc pl-4" style={{ color: 'var(--danger)' }}>
            {problems.map(p => <li key={p.position + p.message}>{p.message}</li>)}
          </ul>
        )}

        {editingId && (
          <p className="mt-2 rounded p-1" style={{ background: 'color-mix(in srgb, var(--accent) 20%, transparent)' }}>
            Editing a symbol already on the map. Apply keeps its position and its name.
          </p>
        )}

        <div className="mt-2 flex gap-1">
          {editingId ? (
            <>
              <button className="tool-button active flex-1" onClick={() => void applyEdit()}>
                Apply changes
              </button>
              <button className="tool-button" onClick={() => setEditingId(null)}>Cancel</button>
            </>
          ) : (
            <button className="tool-button active flex-1" onClick={() => void placeOnMap()}
              title="Click a position on the globe to drop this symbol">
              <MapPin size={12} className="mr-1 inline"/>Place on map
            </button>
          )}
          <button className="tool-button" onClick={() => void copyCode()} title="Copy the 15-character code">
            <Copy size={12}/>
          </button>
          <button className="tool-button" title="Start again from a plain friendly ground symbol"
            onClick={() => { patch({ sidc: DEFAULT_SIDC, functionPath: [], designation: '' }); setManualFunction(''); }}>
            Reset
          </button>
        </div>
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><Search size={14}/><b>Find a symbol</b></div>
        <ToolGuide
          answers="Search the installed artwork by code and pick the symbol you recognise, instead of working down the dropdowns."
          steps={[
            'Type part of a function id — "uca" for armour, "ucd" for air defence, "ucf" for artillery.',
            'The grid shows every matching symbol drawn with the current affiliation and status.',
            'Click one to load it into the builder.',
          ]}
          caveats={[
            'The symbol package ships artwork and codes but no plain-English names, so this searches codes rather than words. The picture is what you recognise it by.',
            'Change the affiliation above and the whole grid redraws in that colour and frame.',
          ]}
        />
        <input className="input mt-2" placeholder="Search function ids, e.g. uca"
          value={search} onChange={e => setSearch(e.target.value.toUpperCase())}/>
        {search.trim() && (
          <>
            <div className="mt-2 grid max-h-64 grid-cols-5 gap-1 overflow-auto">
              {matches.map(functionId => (
                <button key={functionId} className="rounded border p-1" title={functionId}
                  style={{ borderColor: sidc.functionId === functionId ? 'var(--accent)' : 'var(--border)' }}
                  onClick={() => { patch({ functionPath: [] }); setSidc({ functionId }); }}>
                  <SymbolThumb code={composeSidc({ ...sidc, functionId })}/>
                  <div className="truncate font-mono text-[8px]" style={{ color: 'var(--muted)' }}>
                    {functionId}
                  </div>
                </button>
              ))}
            </div>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              {matches.length === 0
                ? 'Nothing matches. Try fewer characters, or a different battle dimension above.'
                : `${matches.length}${matches.length === LIMIT ? '+' : ''} of ${functionIds.length} symbols in this scheme and dimension.`}
            </p>
          </>
        )}
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><b>Ready-made symbols</b></div>
        <p className="mt-1" style={{ color: 'var(--muted)' }}>
          Click one to load it into the builder, then adjust and place it.
        </p>
        <div className="mt-2 grid grid-cols-4 gap-1">
          {COMMON_SYMBOLS.map(preset => (
            <button key={preset.code} className="rounded border p-1" title={preset.label}
              style={{ borderColor: 'var(--border)' }}
              onClick={() => { patch({ sidc: parseSidc(preset.code), functionPath: [] }); setManualFunction(''); }}>
              <SymbolThumb code={preset.code} size={40} title={preset.label}/>
              <div className="truncate text-[9px]" style={{ color: 'var(--muted)' }}>{preset.short}</div>
            </button>
          ))}
        </div>
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2"><b>On the map ({placed.length})</b></div>
        <p className="mt-1" style={{ color: 'var(--muted)' }}>
          Click a symbol on the globe to select it — a ring appears around it and the status bar
          names it. Press Delete to remove it, or use Move below to reposition it.
        </p>
        {placed.length === 0 ? (
          <p className="mt-1" style={{ color: 'var(--muted)' }}>Nothing placed yet.</p>
        ) : (
          <ul className="mt-2 space-y-1">
            {placed.map(item => (
              <li key={item.id} className="rounded border p-1" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-center gap-2">
                  <SymbolThumb code={item.sidc} size={26} title={item.description}/>
                  <button className="min-w-0 flex-1 truncate text-left"
                    title="Select this symbol and fly to it"
                    onClick={() => { manager?.selection.selectById(item.id); manager?.symbols.flyTo(item.id); }}>
                    <span className="font-mono">{item.sidc}</span>
                    <span className="block truncate" style={{ color: 'var(--muted)' }}>
                      {item.designation || item.description}
                    </span>
                  </button>
                  <button title="Delete this symbol" aria-label="Delete symbol" onClick={() => {
                    manager?.symbols.remove(item.id);
                    refresh();
                  }}>
                    <Trash2 size={12} style={{ color: 'var(--danger)' }}/>
                  </button>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <button className="tool-button" onClick={() => startEditing(item)}
                    aria-label="Edit symbol"
                    title="Load this symbol into the builder to change its code or name">
                    <Pencil size={11} className="mr-1 inline"/>Edit
                  </button>
                  <button className="tool-button" onClick={() => void moveSymbol(item.id)}
                    aria-label="Move symbol"
                    title="Pick a new position for this symbol on the globe">
                    <Move size={11} className="mr-1 inline"/>Move
                  </button>
                  <span className="truncate font-mono" style={{ color: 'var(--muted)' }}>
                    {item.latitude.toFixed(5)}, {item.longitude.toFixed(5)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded border p-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-2">
          {packageState === 'installed' ? <PackageCheck size={14}/> : <PackageX size={14}/>}
          <b>Symbol artwork</b>
        </div>
        {packageState === 'installed' ? (
          <p className="mt-1" style={{ color: 'var(--muted)' }}>
            Installed: {SymbolPackage.loaded?.iconCount.toLocaleString()} function icons.
            The cascade offers every one of them, and symbols are drawn with the real artwork.
          </p>
        ) : (
          <>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              No artwork package installed, so symbols are drawn with the built-in frame renderer
              and a lettered stand-in where the function icon would be. The frame, colour, status,
              echelon and headquarters marks are all correct; only the inner icon is a placeholder.
            </p>
            <p className="mt-1" style={{ color: 'var(--muted)' }}>
              To install: put <code>milstd2525-symbols.zip</code> in the repository root and run
              <code> .\dev.ps1 symbology</code>. Everything stays offline — nothing is downloaded.
            </p>
          </>
        )}
      </section>
    </div>
  );
}

/**
 * A small palette of complete codes covering the frame and echelon combinations most often
 * needed, so the panel is useful before any artwork package is installed.
 */
const COMMON_SYMBOLS: Array<{ code: string; label: string; short: string; glyph?: string }> = [
  { code: 'SFGPUCI--------', label: 'Friendly ground unit', short: 'Fr unit', glyph: 'U' },
  { code: 'SHGPUCI--------', label: 'Hostile ground unit', short: 'Hos unit', glyph: 'U' },
  { code: 'SNGPUCI--------', label: 'Neutral ground unit', short: 'Neu unit', glyph: 'U' },
  { code: 'SUGPUCI--------', label: 'Unknown ground unit', short: 'Unk unit', glyph: 'U' },
  { code: 'SFGPUCI----F---', label: 'Friendly battalion', short: 'Fr bn', glyph: 'U' },
  { code: 'SFGPUCI---AF---', label: 'Friendly battalion headquarters', short: 'Fr bn HQ', glyph: 'U' },
  { code: 'SFGAUCI----F---', label: 'Planned friendly battalion', short: 'Planned bn', glyph: 'U' },
  { code: 'SHGPUCI----I---', label: 'Hostile division', short: 'Hos div', glyph: 'U' },
  { code: 'SFAPM----------', label: 'Friendly aircraft', short: 'Fr air', glyph: 'A' },
  { code: 'SHAPM----------', label: 'Hostile aircraft', short: 'Hos air', glyph: 'A' },
  { code: 'SFSPC----------', label: 'Friendly warship', short: 'Fr ship', glyph: 'S' },
  { code: 'SHSPC----------', label: 'Hostile warship', short: 'Hos ship', glyph: 'S' },
  { code: 'SFUPS----------', label: 'Friendly submarine', short: 'Fr sub', glyph: 'SS' },
  { code: 'SHUPS----------', label: 'Hostile submarine', short: 'Hos sub', glyph: 'SS' },
  { code: 'SFGPE----------', label: 'Friendly equipment', short: 'Fr equip', glyph: 'E' },
  { code: 'SFGPI----------', label: 'Friendly installation', short: 'Fr instal', glyph: 'I' },
];
