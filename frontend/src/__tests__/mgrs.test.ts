import { describe, expect, it } from 'vitest';
import {
  fromGars, fromMgrs, latitudeBand, parseMgrs, toGars, toMgrs, utmZone,
} from '@/utils/mgrs';

/**
 * Grid references.
 *
 * Every MGRS string asserted here was produced by an independent implementation and compared
 * character for character before being written down — these are not this module's own output
 * recorded as gospel. That distinction did real work: the GARS keypad calculation agreed with
 * itself perfectly in both directions while naming the wrong 5-minute square, and only a source
 * outside this file could show it.
 */

/** Known-good references, verified against a separate MGRS implementation. */
const REFERENCES: Array<[name: string, longitude: number, latitude: number, mgrs: string]> = [
  ['Washington Monument', -77.0353, 38.8895, '18S UJ 23478 06483'],
  ['the origin', 0, 0, '31N AA 66021 00000'],
  ['the Matterhorn', 7.6586, 45.9763, '32T LR 96088 92288'],
  ['Bern', 7.4474, 46.948, '32T LT 81849 00555'],
  ['London', -0.1276, 51.5072, '30U XC 99330 10142'],
  ['Sydney', 151.2093, -33.8688, '56H LH 34368 50948'],
  ['Buenos Aires', -58.3816, -34.6037, '21H UB 73317 70036'],
  ['Tokyo', 139.6917, 35.6895, '54S UE 81622 50298'],
  ['Honolulu', -157.8583, 21.3069, '4Q FJ 18417 56542'],
  ['Cape Town', 18.4241, -33.9249, '34H BH 61881 43182'],
];

describe('MGRS', () => {
  it.each(REFERENCES)('encodes %s', (_name, longitude, latitude, expected) => {
    expect(toMgrs(longitude, latitude)).toBe(expected);
  });

  it.each(REFERENCES)('round-trips %s to within a metre', (_name, longitude, latitude) => {
    const decoded = fromMgrs(toMgrs(longitude, latitude)!)!;
    expect(decoded).not.toBeNull();
    // A one-metre reference names a one-metre square, and decoding returns its centre, so half a
    // metre of movement is the correct answer rather than an error.
    expect(Math.abs(decoded.latitude - latitude) * 111_320).toBeLessThan(1);
    expect(Math.abs(decoded.longitude - longitude) * 111_320).toBeLessThan(1);
  });

  describe('the zone exceptions', () => {
    /**
     * Zone 32 is widened over southern Norway and four zones over Svalbard, so each landmass
     * falls in one zone instead of being cut in half. None of this matters in the Alps. It is
     * tested because a grid library that silently disagrees with every other grid library north
     * of 56° is worse than one that refuses to answer there.
     */
    it('widens zone 32 over southern Norway', () => {
      expect(utmZone(8.5, 60.5)).toBe(32);
      expect(toMgrs(8.5, 60.5)).toBe('32V MN 72533 07201');
    });

    it('widens zones 31, 33, 35 and 37 over Svalbard', () => {
      expect(utmZone(3, 78)).toBe(31);
      expect(utmZone(15, 78)).toBe(33);
      expect(utmZone(25, 78)).toBe(35);
      expect(utmZone(38, 78)).toBe(37);
      expect(toMgrs(15, 78)).toBe('33X WG 00000 58369');
    });

    it('uses the plain formula everywhere else', () => {
      expect(utmZone(8.5, 40)).toBe(32);
      expect(utmZone(7.6586, 45.9763)).toBe(32);
    });
  });

  describe('latitude bands', () => {
    it('omits I and O, which are unreadable as letters beside digits', () => {
      const bands = new Set(
        Array.from({ length: 33 }, (_, i) => latitudeBand(-80 + i * 5)).filter(Boolean),
      );
      expect(bands.has('I')).toBe(false);
      expect(bands.has('O')).toBe(false);
    });

    it('has nothing to say at the poles, where MGRS does not reach', () => {
      // A reference claiming to be MGRS above 84°N is a lie; an empty readout is honest.
      expect(latitudeBand(85)).toBeNull();
      expect(latitudeBand(-81)).toBeNull();
      expect(toMgrs(0, 85)).toBeNull();
    });

    it('stretches band X to cover twelve degrees', () => {
      expect(latitudeBand(72)).toBe('X');
      expect(latitudeBand(84)).toBe('X');
    });
  });

  describe('precision', () => {
    it('names a bigger square with fewer digits', () => {
      expect(toMgrs(7.4474, 46.948, 3)).toBe('32T LT 818 005');
      expect(toMgrs(7.4474, 46.948, 1)).toBe('32T LT 8 0');
    });

    it('truncates rather than rounds, so a point never moves into the next square', () => {
      // 81849 00555 at one metre must stay in square 81 00 at 1 km, not round up to 82 01.
      expect(toMgrs(7.4474, 46.948, 5)).toContain(' 81849 ');
      expect(toMgrs(7.4474, 46.948, 2)).toBe('32T LT 81 00');
    });

    it('decodes a coarse reference to the centre of the square it names', () => {
      // Four figures name a 1 km square. Flying to its south-west corner would put whatever is
      // being looked for off to one side of the screen.
      const decoded = fromMgrs('32T LT 81 00')!;
      const precise = fromMgrs('32T LT 81849 00555')!;
      expect(Math.abs(decoded.latitude - precise.latitude) * 111_320).toBeLessThan(750);
      expect(Math.abs(decoded.longitude - precise.longitude) * 111_320).toBeLessThan(750);
    });
  });

  describe('parsing', () => {
    it('accepts the notations people actually write', () => {
      const expected = { zone: 32, band: 'T', square: 'LT', easting: 81849, northing: 555, digits: 5 };
      expect(parseMgrs('32T LT 81849 00555')).toEqual(expected);
      expect(parseMgrs('32TLT8184900555')).toEqual(expected);
      expect(parseMgrs('  32t lt 81849 00555  ')).toEqual(expected);
    });

    it('rejects an odd number of digits, which cannot be split across two axes', () => {
      expect(parseMgrs('32T LT 8184 0055 5')).toBeNull();
    });

    it('rejects letters the grid does not use', () => {
      expect(parseMgrs('32T IT 81849 00555')).toBeNull();  // I is not a column letter
      expect(parseMgrs('32I LT 81849 00555')).toBeNull();  // nor a band
    });

    it('rejects a square that belongs to another zone', () => {
      // Column sets rotate every three zones. "LT" is not a zone-33 square, and accepting it
      // would decode to a real-looking position 100 km from anywhere the operator meant.
      expect(parseMgrs('33T LT 81849 00555')).toBeNull();
    });

    it('rejects a reference whose letters contradict its band', () => {
      /**
       * The twenty row letters repeat every 2,000,000 m, so the band is the only thing saying
       * which repetition a reference belongs to. A mismatched pair decodes to a plausible
       * position in the wrong band — 2,000 km out, reading like a typo rather than a defect —
       * which is why the decoded latitude is checked back against the band that was claimed.
       *
       * Band S (32-40°N) sits between two repetitions of row T in zone 32 — 28.9°N and Bern's
       * 46.9°N — so no square LT exists in it. Band C would not do: the same row recurs at
       * 79.2°S, so "32C LT" is a genuine reference and decoding it is correct.
       */
      expect(fromMgrs('32S LT 81849 00555')).toBeNull();
    });
  });
});

describe('GARS', () => {
  /**
   * These were checked by hand against the grid definition, cell by cell. The keypad row runs
   * *down* from the north edge while the column runs east — the one inversion in the scheme, and
   * the one this module got wrong before an independent check found it.
   */
  it.each([
    ['the origin', 0, 0, '361HN37'],
    ['Bern', 7.4474, 46.948, '375MK23'],
    ['the Matterhorn', 7.6586, 45.9763, '376MH12'],
    ['Tokyo', 139.6917, 35.6895, '640LM33'],
    ['Sydney', 151.2093, -33.8688, '663ES36'],
  ])('encodes %s', (_name, longitude, latitude, expected) => {
    expect(toGars(longitude, latitude)).toBe(expected);
  });

  it('round-trips to within half a five-minute cell', () => {
    for (const [, longitude, latitude] of REFERENCES) {
      const decoded = fromGars(toGars(longitude, latitude)!)!;
      expect(decoded).not.toBeNull();
      expect(Math.abs(decoded.latitude - latitude)).toBeLessThanOrEqual(5 / 120 + 1e-9);
      expect(Math.abs(decoded.longitude - longitude)).toBeLessThanOrEqual(5 / 120 + 1e-9);
    }
  });

  it('decodes at whatever precision the reference carries', () => {
    const cell = fromGars('375MK')!;
    const quadrant = fromGars('375MK2')!;
    const key = fromGars('375MK23')!;
    // Each is the centre of its own cell, so they are near each other but not identical.
    expect(Math.abs(cell.latitude - key.latitude)).toBeLessThan(0.25);
    expect(quadrant.latitude).not.toBe(cell.latitude);
  });

  it('rejects references that are not GARS', () => {
    expect(fromGars('999ZZ')).toBeNull();      // column beyond 720
    expect(fromGars('001IA')).toBeNull();      // I is not used
    expect(fromGars('32T LT 81849')).toBeNull();
  });
});
