import { useMemo, useState } from 'react';
import { Boxes, Search } from 'lucide-react';
import { SymbolThumb } from '@/milstd/SymbolThumb';
import type { ScenarioSide } from '@/types/domain';
import { HelpTip } from '@/components/layout/HelpTip';
import {
  ASSET_DOMAINS, type AssetDomain, type AssetTemplate, assetSidc, assetsInDomain,
} from './assetCatalogue';

/**
 * The asset library: pick what a mover *is*.
 *
 * Purely a faster way to fill in fields that already exist. Choosing a tile writes the mover's
 * symbol code, glTF model, asset type and name — four fields that were previously typed by hand,
 * one of them a fifteen-character code. No schema, no endpoint, no new capability.
 *
 * The tile's picture is the actual MIL-STD-2525 symbol for that asset on the selected side, drawn
 * by the same renderer the globe uses. So the tile shows what the mover will look like on the map
 * rather than a stock photograph of a similar vehicle — and it recolours when the side changes,
 * which is the fastest way to see that a red force asset really is red.
 */

interface Props {
  /** The side the symbol is composed for, so the tiles match the mover being edited. */
  side: ScenarioSide;
  /** Currently applied template id, if any. */
  selectedId: string | null;
  onPick: (template: AssetTemplate) => void;
}

export function AssetLibrary({ side, selectedId, onPick }: Props) {
  const [domain, setDomain] = useState<AssetDomain | 'all'>('all');
  const [query, setQuery] = useState('');

  const results = useMemo(() => assetsInDomain(domain, query), [domain, query]);

  return (
    <section className="rounded-md border" style={{ borderColor: 'var(--border)' }}>
      <header className="flex items-center gap-2 border-b px-2 py-1.5" style={{ borderColor: 'var(--border)' }}>
        <Boxes size={14} style={{ color: 'var(--accent)' }}/>
        <strong>Asset library</strong>
        <HelpTip label="What the asset library does" title="Asset library">
          <p>
            Picking a tile sets this mover's tactical symbol, its 3D model and what it is — four
            fields you would otherwise type by hand, one of them a fifteen-character code.
          </p>
          <p>
            Each tile shows the symbol this asset will actually carry on the map, for the side
            selected above. Change the side and they recolour.
          </p>
          <p>Only models that ship with the application are listed; nothing is downloaded.</p>
        </HelpTip>
        <span className="badge ml-auto">{results.length}</span>
      </header>

      <div className="p-2">
        <label className="relative block">
          <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--muted)' }}/>
          <input
            className="input pl-7"
            placeholder="Search assets…"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
        </label>

        <div className="mt-2 flex flex-wrap gap-1">
          {ASSET_DOMAINS.map(option => (
            <button
              key={option.id}
              className={`tool-button ${domain === option.id ? 'active' : ''}`}
              style={{ minHeight: 26, paddingInline: 8 }}
              title={`Show ${option.label.toLowerCase()} assets`}
              onClick={() => setDomain(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <div className="scrollbar-thin mt-2 grid max-h-64 grid-cols-2 gap-1.5 overflow-y-auto pr-1">
          {results.map(template => {
            const code = assetSidc(template, side);
            const active = template.id === selectedId;
            return (
              <button
                key={template.id}
                className="flex flex-col items-center gap-1 rounded-md border p-2 text-center transition-colors"
                style={{
                  borderColor: active ? 'var(--accent)' : 'var(--border-soft)',
                  background: active ? 'color-mix(in srgb, var(--accent) 14%, transparent)' : 'var(--panel2)',
                }}
                title={`Apply ${template.name} — ${template.role}. Sets the symbol code${
                  template.model ? ' and 3D model' : ' (no 3D model ships for this one)'}.`}
                onClick={() => onPick(template)}
              >
                <SymbolThumb code={code} size={34} title={code}/>
                <span className="text-2xs font-semibold leading-tight">{template.name}</span>
                <span className="text-2xs leading-tight" style={{ color: 'var(--muted)' }}>
                  {template.role}
                </span>
              </button>
            );
          })}
          {!results.length && (
            <p className="col-span-2 py-3 text-center" style={{ color: 'var(--muted)' }}>
              Nothing matches “{query}”.
            </p>
          )}
        </div>

      </div>
    </section>
  );
}
