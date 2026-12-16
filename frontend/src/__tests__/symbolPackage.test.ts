import { describe, expect, it } from 'vitest';
import { artworkKeys } from '@/milstd/SymbolPackage';
import { parseSidc } from '@/milstd/sidc';

/**
 * File names taken verbatim from an installed MIL-STD-2525 symbol package.
 *
 * The point of these tests is that the naming is *checked* rather than assumed. An earlier
 * version guessed at the masks and at the directory layout, and the result was a panel that
 * cheerfully reported the package as installed while every artwork request 404'd and fell back
 * to the built-in renderer — a failure with no visible symptom except slightly plainer symbols.
 */
const REAL_ICONS = [
  'sfgpuci--------',  // friend, ground, present, infantry
  'shgpuci--------',  // hostile
  'sfgauci--------',  // friend, anticipated
  'sfgpucat-------',  // armour, tracked
  'sfapmf---------',  // friend, air, fixed wing
  'sfspc----------',  // friend, sea surface, combatant
  'sfgpe----------',  // friend, ground, equipment
  'sfgpi----------',  // friend, ground, installation
];

const REAL_FILLS = [
  '-fg-u----------', '-fg-e----------', '-fg-i----------', '-fg------------',
  '-fa------------', '-fs------------', '-hg-u----------', '-ug-u----------',
];

const REAL_FRAMES = [
  '-fgpu----------', '-fgpe----------', '-fgpi----------', '-fgp-----------',
  '-fgau----------', '-fap-----------', '-fsp-----------', '-hgpu----------',
];

const REAL_MODIFIERS = ['-a', '-f', '-n', 'ea', 'ef', 'en', 'e-', 'h-', 'mo', 'mq', 'my', 'f-_114'];

const first = (candidates: string[], available: string[]) =>
  candidates.find(candidate => available.includes(candidate)) ?? null;

describe('icon names', () => {
  it('matches the package for a friendly ground infantry unit', () => {
    expect(first(artworkKeys.icon(parseSidc('SFGPUCI---AF---')), REAL_ICONS))
      .toBe('sfgpuci--------');
  });

  it('keeps the affiliation, so a hostile unit gets hostile artwork', () => {
    expect(first(artworkKeys.icon(parseSidc('SHGPUCI--------')), REAL_ICONS))
      .toBe('shgpuci--------');
  });

  it('keeps the status, so a planned unit gets its own artwork', () => {
    expect(first(artworkKeys.icon(parseSidc('SFGAUCI--------')), REAL_ICONS))
      .toBe('sfgauci--------');
  });

  it('ignores the echelon, country and order of battle', () => {
    // Those are drawn separately; baking them into the file name would find nothing.
    const withModifiers = artworkKeys.icon(parseSidc('SFGPUCI---AFAEG'))[0];
    const without = artworkKeys.icon(parseSidc('SFGPUCI--------'))[0];
    expect(withModifiers).toBe(without);
  });

  it('falls back to the present-tense icon when there is no planned variant', () => {
    expect(artworkKeys.icon(parseSidc('SFGAUCAT-------'))).toContain('sfgpucat-------');
  });

  it('asks for nothing when no function has been chosen', () => {
    expect(artworkKeys.icon(parseSidc('SFGP-----------'))).toEqual([]);
  });

  it('resolves other battle dimensions', () => {
    expect(first(artworkKeys.icon(parseSidc('SFAPMF---------')), REAL_ICONS)).toBe('sfapmf---------');
    expect(first(artworkKeys.icon(parseSidc('SFSPC----------')), REAL_ICONS)).toBe('sfspc----------');
  });
});

describe('fill names', () => {
  it('distinguishes a ground unit from equipment and an installation', () => {
    expect(first(artworkKeys.fill(parseSidc('SFGPUCI--------')), REAL_FILLS)).toBe('-fg-u----------');
    expect(first(artworkKeys.fill(parseSidc('SFGPE----------')), REAL_FILLS)).toBe('-fg-e----------');
    expect(first(artworkKeys.fill(parseSidc('SFGPI----------')), REAL_FILLS)).toBe('-fg-i----------');
  });

  it('ignores status, because only the outline changes for a planned symbol', () => {
    expect(artworkKeys.fill(parseSidc('SFGPUCI--------')))
      .toEqual(artworkKeys.fill(parseSidc('SFGAUCI--------')));
  });

  it('does not apply the ground sub-class to other dimensions', () => {
    expect(first(artworkKeys.fill(parseSidc('SFAPMF---------')), REAL_FILLS)).toBe('-fa------------');
    expect(first(artworkKeys.fill(parseSidc('SFSPC----------')), REAL_FILLS)).toBe('-fs------------');
  });

  it('follows the affiliation', () => {
    expect(first(artworkKeys.fill(parseSidc('SHGPUCI--------')), REAL_FILLS)).toBe('-hg-u----------');
    expect(first(artworkKeys.fill(parseSidc('SUGPUCI--------')), REAL_FILLS)).toBe('-ug-u----------');
  });
});

describe('frame names', () => {
  it('carries affiliation, dimension, status and ground sub-class', () => {
    expect(first(artworkKeys.frame(parseSidc('SFGPUCI--------')), REAL_FRAMES)).toBe('-fgpu----------');
    expect(first(artworkKeys.frame(parseSidc('SFGPE----------')), REAL_FRAMES)).toBe('-fgpe----------');
    expect(first(artworkKeys.frame(parseSidc('SFGAUCI--------')), REAL_FRAMES)).toBe('-fgau----------');
    expect(first(artworkKeys.frame(parseSidc('SHGPUCI--------')), REAL_FRAMES)).toBe('-hgpu----------');
  });

  it('falls back to the sub-class-free frame for dimensions that have none', () => {
    expect(first(artworkKeys.frame(parseSidc('SFAPMF---------')), REAL_FRAMES)).toBe('-fap-----------');
    expect(first(artworkKeys.frame(parseSidc('SFSPC----------')), REAL_FRAMES)).toBe('-fsp-----------');
  });

  it('treats any status other than anticipated as present', () => {
    expect(artworkKeys.frame(parseSidc('SFGPUCI--------'))[0]).toBe('-fgpu----------');
    expect(artworkKeys.frame(parseSidc('SFGCUCI--------'))[0]).toBe('-fgpu----------');
  });
});

describe('the marks around the frame', () => {
  const keys = (code: string) =>
    artworkKeys.modifiers(parseSidc(code)).map(l => first(l.candidates, REAL_MODIFIERS));
  const places = (code: string) => artworkKeys.modifiers(parseSidc(code)).map(l => l.place);

  it('draws an echelon on its own', () => {
    expect(keys('SFGPUCI----F---')).toEqual(['-f']);
    expect(places('SFGPUCI----F---')).toEqual(['above']);
  });

  it('keeps the echelon when the unit is also a headquarters', () => {
    // The package has no combined artwork, so joining positions 11 and 12 asked for "af" — which
    // matches nothing, and the echelon silently vanished the moment HQ was selected.
    expect(keys('SFGPUCI---AF---')).toEqual(['-f']);
  });

  it('needs a staff drawn for a headquarters, since the package has none', () => {
    expect(artworkKeys.needsHeadquartersStaff(parseSidc('SFGPUCI---AF---'))).toBe(true);
    expect(artworkKeys.needsHeadquartersStaff(parseSidc('SFGPUCI----F---'))).toBe(false);
  });

  it('uses the combined task-force artwork, which bakes in the echelon', () => {
    expect(keys('SFGPUCI---EF---')).toEqual(['ef']);
    expect(keys('SFGPUCI---E----')).toEqual(['e-']);
  });

  it('adds the feint chevron alongside the echelon', () => {
    const layers = keys('SFGPUCI---FF---');
    expect(layers).toContain('-f');
    expect(layers).toContain('f-_114');
  });

  it('draws a feint headquarters with a staff, an echelon and a chevron', () => {
    expect(artworkKeys.needsHeadquartersStaff(parseSidc('SFGPUCI---CF---'))).toBe(true);
    expect(keys('SFGPUCI---CF---')).toContain('f-_114');
  });

  it('hangs mobility under the frame instead', () => {
    expect(keys('SFGPE-----MQ---')).toEqual(['mq']);
    expect(places('SFGPE-----MQ---')).toEqual(['below']);
  });

  it('asks for nothing when there is no modifier at all', () => {
    expect(artworkKeys.modifiers(parseSidc('SFGPUCI--------'))).toEqual([]);
  });
});
