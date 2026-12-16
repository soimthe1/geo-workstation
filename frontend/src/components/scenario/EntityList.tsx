import { useState } from 'react';
import {
  AlertTriangle, ChevronDown, ChevronRight, Copy, Flag, Info, Plus, Trash2,
} from 'lucide-react';
import type { ScenarioDiagnostic, ScenarioEntity, ScenarioSide } from '@/types/domain';
import { SymbolThumb } from '@/milstd/SymbolThumb';
import { assetById } from './assetCatalogue';
import { diagnosticsFor, isPlannable, worstSeverity } from './tasks';

/**
 * The mission tree: every mover in the scenario, organised the way a plan is.
 *
 * This exists because the panel used to edit `entities[0]` and nothing else. The schema, the CZML
 * generator and the parser all handled any number of movers; ask for two vehicles and both
 * animated — but only the first could be seen or edited, and there was no sign the second was
 * there at all. Every control that used to act on "the entity" now acts on the one selected here.
 *
 * Drawn as a collapsible tree — side, then group, then mover — because that is the shape a plan
 * already has in the schema (`side`, `group`) and the shape a planner reads it in. Affiliation is
 * carried by a coloured rule and a label, never by colour alone.
 */

const SIDE_COLOUR: Record<ScenarioSide, string> = {
  blue: 'var(--friendly)',
  red: 'var(--hostile)',
  green: 'var(--success)',
  neutral: 'var(--success)',
  unknown: 'var(--warning)',
};

const SIDE_LABEL: Record<ScenarioSide, string> = {
  blue: 'Blue force',
  red: 'Red force',
  green: 'Green force',
  neutral: 'Neutral',
  unknown: 'Unknown',
};

const SIDE_ORDER: ScenarioSide[] = ['blue', 'red', 'green', 'neutral', 'unknown'];

interface Props {
  entities: ScenarioEntity[];
  selectedId: string;
  diagnostics: ScenarioDiagnostic[];
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDuplicate: (id: string) => void;
  onRemove: (id: string) => void;
}

/** The worst-severity marker for a row, with the message on hover. */
function SeverityMark({ notes }: { notes: ScenarioDiagnostic[] }) {
  const worst = worstSeverity(notes);
  if (!worst) return null;
  // Wrapped rather than titled directly: lucide spreads unknown props onto the <svg>, and a
  // `title` *attribute* on an SVG draws no tooltip — SVG needs a <title> child element — so the
  // message was never actually reaching the operator.
  if (worst === 'info') {
    return (
      <span className="shrink-0" title={notes[0]?.message}>
        <Info size={12} style={{ color: 'var(--muted)' }}/>
      </span>
    );
  }
  return (
    <span className="shrink-0" title={notes[0]?.message}>
      <AlertTriangle
        size={12}
        style={{ color: worst === 'error' ? 'var(--danger)' : 'var(--warning)' }}
      />
    </span>
  );
}

export function EntityList({ entities, selectedId, diagnostics,
                             onSelect, onAdd, onDuplicate, onRemove }: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const toggle = (key: string) => setCollapsed(state => ({ ...state, [key]: !state[key] }));

  const bySide = SIDE_ORDER
    .map(side => ({ side, members: entities.filter(e => (e.side ?? 'blue') === side) }))
    .filter(bucket => bucket.members.length > 0);

  return (
    <section className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
      <header className="flex items-center gap-2 border-b px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
        <Flag size={14} style={{ color: 'var(--accent)' }}/>
        <strong>Movers</strong>
        <span className="badge">{entities.length}</span>
        <button className="tool-button ml-auto" onClick={onAdd} title="Add another mover">
          <Plus size={13}/>Add
        </button>
      </header>

      <div className="scrollbar-thin max-h-64 overflow-y-auto p-1">
        {bySide.map(({ side, members }) => {
          const sideKey = `side:${side}`;
          const sideOpen = !collapsed[sideKey];
          const groups = [...new Set(members.map(m => m.group || ''))];

          return (
            <div key={side} className="mb-1">
              <button
                className="flex w-full items-center gap-1 rounded px-1 py-1 text-left"
                onClick={() => toggle(sideKey)}
                title={`${sideOpen ? 'Collapse' : 'Expand'} ${SIDE_LABEL[side]}`}
              >
                {sideOpen ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}
                <span className="h-3 w-1 rounded-full" style={{ background: SIDE_COLOUR[side] }}/>
                <span className="text-2xs font-semibold uppercase tracking-wide"
                  style={{ color: SIDE_COLOUR[side] }}>
                  {SIDE_LABEL[side]}
                </span>
                <span className="badge ml-auto">{members.length}</span>
              </button>

              {sideOpen && (
                <div className="ms-2 border-s ps-1" style={{ borderColor: 'var(--border-soft)' }}>
                  {groups.map(group => {
                    const groupKey = `group:${side}:${group}`;
                    const groupOpen = !collapsed[groupKey];
                    const inGroup = members.filter(m => (m.group || '') === group);

                    return (
                      <div key={group || '_'}>
                        {group && (
                          <button
                            className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-2xs"
                            style={{ color: 'var(--muted)' }}
                            onClick={() => toggle(groupKey)}
                            title={`${groupOpen ? 'Collapse' : 'Expand'} ${group}`}
                          >
                            {groupOpen ? <ChevronDown size={11}/> : <ChevronRight size={11}/>}
                            {group}
                            <span className="badge ml-auto">{inGroup.length}</span>
                          </button>
                        )}

                        {(groupOpen || !group) && inGroup.map(entity => {
                          const notes = diagnosticsFor(diagnostics, entity);
                          const selected = entity.id === selectedId;
                          const template = assetById(entity.asset_type);
                          const legs = entity.tasks?.length
                            ? `${entity.tasks.length} task${entity.tasks.length === 1 ? '' : 's'}`
                            : `${entity.waypoints.length} waypoint${entity.waypoints.length === 1 ? '' : 's'}`;

                          return (
                            <div
                              key={entity.id}
                              className={`flex items-center gap-1.5 rounded-md px-1 py-1 ${group ? 'ms-3' : ''}`}
                              style={{
                                background: selected ? 'color-mix(in srgb, var(--accent) 14%, transparent)' : undefined,
                                outline: selected ? '1px solid var(--accent)' : undefined,
                              }}
                            >
                              <button
                                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                onClick={() => onSelect(entity.id)}
                                title="Edit this mover"
                              >
                                {entity.symbol
                                  ? <SymbolThumb code={entity.symbol} size={20} title={entity.symbol}/>
                                  : <span className="h-2 w-2 shrink-0 rounded-full"
                                      style={{ background: SIDE_COLOUR[(entity.side ?? 'blue') as ScenarioSide] }}/>}
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate font-medium leading-tight">{entity.name}</span>
                                  <span className="block truncate text-2xs leading-tight"
                                    style={{ color: 'var(--muted)' }}>
                                    {template ? `${template.name} · ` : ''}{legs}
                                    {!isPlannable(entity) ? ' — nothing to do yet' : ''}
                                  </span>
                                </span>
                              </button>
                              <SeverityMark notes={notes}/>
                              <button className="rail-button" style={{ height: 22, width: 22 }}
                                onClick={() => onDuplicate(entity.id)}
                                title={`Duplicate ${entity.name}`}><Copy size={12}/></button>
                              <button className="rail-button" style={{ height: 22, width: 22 }}
                                onClick={() => onRemove(entity.id)}
                                title={`Remove ${entity.name}`} disabled={entities.length < 2}>
                                <Trash2 size={12}/>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export { SIDE_COLOUR, SIDE_LABEL, SIDE_ORDER };
