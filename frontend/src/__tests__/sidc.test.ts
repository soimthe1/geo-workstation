import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SIDC, colourFor, composeSidc, describeSidc, frameFamily, frameShape,
  parseSidc, validateSidc,
} from '@/milstd/sidc';
import { buildHierarchy, describePath, nodePath } from '@/milstd/hierarchy';
import { glyphForLabel, renderSymbolSvg } from '@/milstd/SymbolRenderer';

describe('composing a code', () => {
  it('is always fifteen characters', () => {
    expect(composeSidc(DEFAULT_SIDC)).toHaveLength(15);
    expect(composeSidc({ ...DEFAULT_SIDC, functionId: 'UCI' })).toHaveLength(15);
    expect(composeSidc({ ...DEFAULT_SIDC, functionId: 'TOOLONGVALUE' })).toHaveLength(15);
  });

  it('puts every field in its standard position', () => {
    const code = composeSidc({
      scheme: 'S', affiliation: 'F', dimension: 'G', status: 'P',
      functionId: 'UCI---', hqTaskForce: 'A', modifier: 'F', country: 'AE', orderOfBattle: 'G',
    });
    expect(code).toBe('SFGPUCI---AFAEG');
    expect(code[0]).toBe('S');   // warfighting
    expect(code[1]).toBe('F');   // friend
    expect(code[2]).toBe('G');   // ground
    expect(code[3]).toBe('P');   // present
    expect(code.slice(4, 10)).toBe('UCI---');
    expect(code[10]).toBe('A');  // headquarters
    expect(code[11]).toBe('F');  // battalion
    expect(code.slice(12, 14)).toBe('AE');
    expect(code[14]).toBe('G');
  });

  it('pads unused positions with dashes rather than spaces', () => {
    const code = composeSidc(DEFAULT_SIDC);
    expect(code).toBe('SFGP-------------'.slice(0, 15));
    expect(code).not.toMatch(/ /);
  });

  it('lets a two-character mobility code take both modifier positions', () => {
    const code = composeSidc({ ...DEFAULT_SIDC, functionId: 'E-----', hqTaskForce: 'A', modifier: 'MQ' });
    // Mobility occupies 11 and 12 together, so the headquarters flag cannot also be there.
    expect(code.slice(10, 12)).toBe('MQ');
  });

  it('survives a round trip', () => {
    const original = 'SHGAUCRVA-AFUSG';
    const back = composeSidc(parseSidc(original));
    expect(back).toBe(original);
  });

  it('reads mobility back as mobility, not as a headquarters flag', () => {
    const parsed = parseSidc('SFGPE-----MQ--G');
    expect(parsed.modifier).toBe('MQ');
    expect(parsed.hqTaskForce).toBe('-');
  });
});

describe('validation', () => {
  it('accepts a well-formed code', () => {
    expect(validateSidc('SFGPUCI---AFAEG')).toEqual([]);
  });

  it('rejects the wrong length', () => {
    expect(validateSidc('SFGPUCI')[0].message).toMatch(/15 characters/);
  });

  it('rejects unknown fixed fields', () => {
    const problems = validateSidc('S?GPUCI---AFAEG').map(p => p.message).join(' ');
    expect(problems).toMatch(/affiliation/);
  });

  it('rejects spaces, which are a common paste error', () => {
    expect(validateSidc('SFGPUCI    AFAEG'.slice(0, 15)).some(p => /dashes, not spaces/.test(p.message)))
      .toBe(true);
  });

  it('does not reject a function id it has never seen', () => {
    // The built-in hierarchy is a subset; refusing unknown functions would block the specialist
    // codes that are the whole reason the manual field exists.
    expect(validateSidc('SFGPUCZZZ-AFAEG')).toEqual([]);
  });
});

describe('frames', () => {
  it('groups affiliations into the four frame families', () => {
    expect(frameFamily('F')).toBe('friend');
    expect(frameFamily('A')).toBe('friend');   // assumed friend draws as a friend
    expect(frameFamily('H')).toBe('hostile');
    expect(frameFamily('S')).toBe('hostile');  // suspect draws as a hostile
    expect(frameFamily('N')).toBe('neutral');
    expect(frameFamily('U')).toBe('unknown');
    expect(frameFamily('P')).toBe('unknown');
  });

  it('opens the frame downwards for air and upwards for subsurface', () => {
    expect(frameShape('A')).toBe('above');
    expect(frameShape('P')).toBe('above');
    expect(frameShape('U')).toBe('below');
    expect(frameShape('G')).toBe('closed');
    expect(frameShape('S')).toBe('closed');
  });

  it('gives each family its standard colour', () => {
    expect(colourFor('F').fill).toBe('#80e0ff');
    expect(colourFor('H').fill).toBe('#ff8080');
    expect(colourFor('N').fill).toBe('#aaffaa');
    expect(colourFor('U').fill).toBe('#ffff80');
  });
});

describe('rendering', () => {
  const svg = (code: string, options = {}) => renderSymbolSvg(code, options);

  it('produces an SVG document', () => {
    expect(svg('SFGPUCI---AFAEG')).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg('SFGPUCI---AFAEG')).toMatch(/<\/svg>$/);
  });

  it('fills with the affiliation colour', () => {
    expect(svg('SFGPUCI-------')).toContain('#80e0ff');
    expect(svg('SHGPUCI-------')).toContain('#ff8080');
  });

  it('dashes the frame for a planned symbol and not for a present one', () => {
    expect(svg('SFGAUCI-------')).toContain('stroke-dasharray');
    expect(svg('SFGPUCI-------').match(/stroke-dasharray/g)).toBeNull();
  });

  it('draws different frame outlines for different affiliations', () => {
    const friend = svg('SFGPUCI-------');
    const hostile = svg('SHGPUCI-------');
    const neutral = svg('SNGPUCI-------');
    const unknown = svg('SUGPUCI-------');
    expect(new Set([friend, hostile, neutral, unknown]).size).toBe(4);
  });

  it('draws an echelon mark only when one is set', () => {
    const none = svg('SFGPUCI---------');
    const battalion = svg('SFGPUCI----F----');
    expect(battalion.length).toBeGreaterThan(none.length);
  });

  it('adds a staff line for a headquarters', () => {
    const plain = svg('SFGPUCI---------');
    const hq = svg('SFGPUCI---A-----');
    expect(hq.length).toBeGreaterThan(plain.length);
  });

  it('escapes text so a label cannot break the document', () => {
    expect(svg('SFGPUCI-------', { label: '<script>' })).toContain('&lt;script&gt;');
    expect(svg('SFGPUCI-------', { label: '<script>' })).not.toContain('<script>');
  });

  it('abbreviates a function name into a readable stand-in glyph', () => {
    expect(glyphForLabel('Infantry')).toBe('INF');
    expect(glyphForLabel('Combat service support')).toBe('CSS');
    expect(glyphForLabel('')).toBe('');
  });
});

describe('cascading hierarchy', () => {
  const codes = ['UC----', 'UCA---', 'UCAT--', 'UCI---', 'US----', 'UU----', 'E-----'];

  it('groups codes by successively longer prefixes', () => {
    const roots = buildHierarchy('S', 'G', codes);
    const unit = roots.find(n => n.prefix === 'U')!;
    expect(unit.label).toBe('Unit');
    expect(unit.children.map(c => c.prefix).sort()).toEqual(['UC', 'US', 'UU']);
  });

  it('carries a selectable function id at every node that has one', () => {
    const roots = buildHierarchy('S', 'G', codes);
    const combat = nodePath(roots, ['U', 'UC']).at(-1)!;
    expect(combat.functionId).toBe('UC----');
    expect(combat.children.some(c => c.functionId === 'UCA---')).toBe(true);
  });

  it('shows the raw code when there is no trusted label for it', () => {
    // Better an honest code than an invented name on a military symbol.
    const roots = buildHierarchy('S', 'G', ['UCAT--']);
    const deep = nodePath(roots, ['U', 'UC', 'UCA', 'UCAT']).at(-1)!;
    expect(deep.label).toBe('UCAT');
  });

  it('describes the chosen path in words', () => {
    const roots = buildHierarchy('S', 'G', codes);
    expect(describePath(nodePath(roots, ['U', 'UC']))).toBe('Unit › Combat');
  });

  it('returns nothing for a dimension with no codes at all', () => {
    expect(buildHierarchy('S', 'Z', [])).toEqual([]);
  });
});

describe('plain-English description', () => {
  it('reads a code back as a sentence', () => {
    const description = describeSidc(parseSidc('SFGPUCI---AF---'), 'Infantry');
    expect(description).toMatch(/Friend/);
    expect(description).toMatch(/ground/);
    expect(description).toMatch(/infantry/);
    expect(description).toMatch(/battalion/);
    expect(description).toMatch(/headquarters/);
  });

  it('says when something is planned rather than present', () => {
    expect(describeSidc(parseSidc('SFGAUCI--------'), 'Infantry')).toMatch(/planned/);
    expect(describeSidc(parseSidc('SFGPUCI--------'), 'Infantry')).not.toMatch(/planned/);
  });
});
