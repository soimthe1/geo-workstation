import { describe, expect, it } from 'vitest';
import { CONTEXT_LIMITS, prioritiseSymbols, type ContextSymbol } from '@/components/scenario/contextSelection';

/**
 * Which symbols the model gets told about when there are more than fit.
 *
 * Sending everything is fine with a dozen and harmful with two hundred: a local model's attention
 * spreads across objects the request never mentions. What matters is that the ones a request can
 * actually refer to — the named ones — never get dropped in favour of anonymous clutter.
 */
const symbol = (overrides: Partial<ContextSymbol>): ContextSymbol => ({
  id: 'id', designation: '', description: 'Friend ground', sidc: 'SFGPUCI--------',
  longitude: 8, latitude: 47, ...overrides,
});

const VIEW = { longitude: 8, latitude: 47 };

describe('choosing what to describe', () => {
  it('keeps everything when it all fits', () => {
    const symbols = [symbol({ id: 'a' }), symbol({ id: 'b' })];
    expect(prioritiseSymbols(symbols, VIEW)).toHaveLength(2);
  });

  it('never drops a named symbol in favour of an anonymous one', () => {
    // A name is the only handle a request can use: "move ALPHA" is unanswerable without it.
    const named = symbol({ id: 'named', designation: 'ALPHA', longitude: 90, latitude: 80 });
    const anonymous = Array.from({ length: 60 }, (_, i) =>
      symbol({ id: `x${i}`, longitude: 8.0001, latitude: 47.0001 }));

    const chosen = prioritiseSymbols([...anonymous, named], VIEW, 5);
    expect(chosen.map(s => s.id)).toContain('named');
    expect(chosen[0].id).toBe('named');
  });

  it('prefers what the operator is looking at, among the unnamed', () => {
    const near = symbol({ id: 'near', longitude: 8.01, latitude: 47.01 });
    const far = symbol({ id: 'far', longitude: 70, latitude: 40 });
    expect(prioritiseSymbols([far, near], VIEW, 1)[0].id).toBe('near');
  });

  it('orders several named symbols by proximity too', () => {
    const chosen = prioritiseSymbols([
      symbol({ id: 'far', designation: 'C', longitude: 60, latitude: 30 }),
      symbol({ id: 'near', designation: 'A', longitude: 8.001, latitude: 47.001 }),
      symbol({ id: 'mid', designation: 'B', longitude: 9, latitude: 48 }),
    ], VIEW);
    expect(chosen.map(s => s.id)).toEqual(['near', 'mid', 'far']);
  });

  it('respects the cap', () => {
    const many = Array.from({ length: 200 }, (_, i) => symbol({ id: `s${i}` }));
    expect(prioritiseSymbols(many, VIEW)).toHaveLength(CONTEXT_LIMITS.symbols);
  });

  it('copes with no camera position', () => {
    const symbols = [symbol({ id: 'a' }), symbol({ id: 'b', designation: 'B' })];
    const chosen = prioritiseSymbols(symbols, null);
    expect(chosen[0].id).toBe('b');
    expect(chosen).toHaveLength(2);
  });

  it('does not modify the list it was given', () => {
    const symbols = [symbol({ id: 'a' }), symbol({ id: 'b', designation: 'B' })];
    prioritiseSymbols(symbols, VIEW);
    expect(symbols.map(s => s.id)).toEqual(['a', 'b']);
  });

  it('handles an empty map', () => {
    expect(prioritiseSymbols([], VIEW)).toEqual([]);
  });
});
