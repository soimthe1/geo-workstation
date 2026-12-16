import { describe, expect, it } from 'vitest';
import { parseCoordinate } from '@/utils/coordinateParse';
import { formatCoordinate } from '@/utils/coordinates';

/**
 * Reading a position out of whatever was typed.
 *
 * The cases below are the notations a position actually arrives in: off a map sheet, out of a
 * spreadsheet, from the geocoder console next door, read off a radio log. Each one is here
 * because someone will paste it, and because the failure mode of getting it wrong is not an error
 * message — it is a camera flight to a real place that is not the right one.
 */

const BERN = { latitude: 46.948, longitude: 7.4474 };

function expectNear(text: string, expected: { latitude: number; longitude: number }, metres = 60) {
  const parsed = parseCoordinate(text);
  expect(parsed, `"${text}" should parse`).not.toBeNull();
  const off = Math.hypot(
    (parsed!.latitude - expected.latitude) * 111_320,
    (parsed!.longitude - expected.longitude) * 111_320 * Math.cos(expected.latitude * Math.PI / 180),
  );
  expect(off, `"${text}" landed ${off.toFixed(0)}m away`).toBeLessThan(metres);
}

describe('decimal degrees', () => {
  it.each([
    '46.9480, 7.4474',
    '46.9480 7.4474',
    '46.948,7.4474',
    '  46.9480 , 7.4474  ',
  ])('reads %s', text => expectNear(text, BERN));

  it('reports the format so a wrong reading is visible', () => {
    expect(parseCoordinate('46.948, 7.4474')!.format).toBe('Decimal');
  });

  it('assumes latitude first, which is what every source here writes', () => {
    const parsed = parseCoordinate('46.948, 7.4474')!;
    expect(parsed.latitude).toBeCloseTo(46.948, 4);
    expect(parsed.longitude).toBeCloseTo(7.4474, 4);
  });

  it('swaps a pair whose first value cannot be a latitude', () => {
    // Pasting a longitude first is a common enough slip, and 155 is not a latitude in any
    // convention, so this is a correction rather than a guess.
    const parsed = parseCoordinate('155.2093, -33.8688')!;
    expect(parsed.latitude).toBeCloseTo(-33.8688, 4);
    expect(parsed.longitude).toBeCloseTo(155.2093, 4);
  });

  it('keeps southern and western signs', () => {
    expectNear('-33.8688, 151.2093', { latitude: -33.8688, longitude: 151.2093 });
    expectNear('38.8895, -77.0353', { latitude: 38.8895, longitude: -77.0353 });
  });
});

describe('degrees, minutes and seconds', () => {
  it.each([
    '46° 56\' 52.8" N  7° 26\' 50.6" E',
    '46 56 52.8 N, 7 26 50.6 E',
    'N46 56 52.8 E007 26 50.6',
    '46°56\'52.8"N 7°26\'50.6"E',
  ])('reads %s', text => expectNear(text, BERN));

  it('lets the hemisphere letters decide which axis is which', () => {
    // Written longitude-first but unambiguously labelled, so the order does not matter.
    const parsed = parseCoordinate('E007 26 50.6, N46 56 52.8')!;
    expect(parsed.latitude).toBeCloseTo(46.948, 3);
    expect(parsed.longitude).toBeCloseTo(7.4474, 3);
  });

  it('refuses a pair naming the same axis twice', () => {
    expect(parseCoordinate('46 56 53 N, 7 26 51 S')).toBeNull();
  });

  it('refuses impossible minutes or seconds', () => {
    expect(parseCoordinate('46 72 53 N, 7 26 51 E')).toBeNull();
    expect(parseCoordinate('46 56 91 N, 7 26 51 E')).toBeNull();
  });

  it('is called DMS only when it is sexagesimal', () => {
    expect(parseCoordinate('46 56 52.8 N, 7 26 51 E')!.format).toBe('DMS');
    // Degrees with a hemisphere letter is still decimal; saying otherwise misdescribes the input.
    expect(parseCoordinate('46N 7E')!.format).toBe('Decimal');
  });
});

describe('grid references', () => {
  it('reads MGRS in either spacing', () => {
    expectNear('32T LT 81849 00555', BERN);
    expectNear('32TLT8184900555', BERN);
  });

  it('reads a coarse MGRS reference to the middle of its square', () => {
    expectNear('32T LT 81 00', BERN, 800);
  });

  it('reads GARS', () => {
    expectNear('375MK23', BERN, 5000);
  });

  it('tries grids before degrees, so a reference is never read as a number pair', () => {
    expect(parseCoordinate('32T LT 81849 00555')!.format).toBe('MGRS');
    expect(parseCoordinate('375MK23')!.format).toBe('GARS');
  });

  it('reads a GARS cell without its quadrant or key', () => {
    // "375MK" is a whole 30-minute cell, which is a legitimate thing to name.
    expect(parseCoordinate('375 MK')!.format).toBe('GARS');
  });

  it('only attempts GARS on something shaped exactly like one', () => {
    // Left looser, an ordinary number with a stray letter beside it would resolve to a cell in
    // the middle of an ocean, and the search box would stop offering the place being typed.
    expect(parseCoordinate('32TLT')).toBeNull();
    expect(parseCoordinate('3751MK23')).toBeNull();
  });
});

describe('UTM', () => {
  it.each([
    '32N 396088 5092288',
    '32T 396088mE 5092288mN',
    '32T 396088E, 5092288N',
  ])('reads %s', text => {
    const parsed = parseCoordinate(text)!;
    expect(parsed).not.toBeNull();
    expect(parsed.format).toBe('UTM');
    expect(parsed.latitude).toBeCloseTo(45.9763, 2);
  });

  it('treats a southern band letter as the southern hemisphere', () => {
    // A UTM reference carries either N/S or an MGRS band. Bands from N up are northern, so one
    // comparison serves both conventions — and getting it wrong flips the hemisphere silently.
    const parsed = parseCoordinate('56H 334368 6250948')!;
    expect(parsed.latitude).toBeLessThan(0);
  });
});

describe('what is not a coordinate', () => {
  it.each(['', '   ', 'Matterhorn', 'abc', '12', 'Bern 2', '32TLT'])(
    'returns null for %s so the text is searched as a place name instead',
    text => expect(parseCoordinate(text)).toBeNull(),
  );

  it('rejects values outside the world', () => {
    expect(parseCoordinate('95.0, 200.0')).toBeNull();
    expect(parseCoordinate('-91, -181')).toBeNull();
  });

  it('treats a single out-of-range value as the longitude rather than rejecting the pair', () => {
    // -91 cannot be a latitude but is a perfectly good longitude, so this is the same correction
    // as the swap above rather than a second rule.
    const parsed = parseCoordinate('-91, 0')!;
    expect(parsed.longitude).toBeCloseTo(-91, 5);
    expect(parsed.latitude).toBeCloseTo(0, 5);
  });
});

describe('the round trip', () => {
  /**
   * Whatever the application *prints* a position as, it has to be able to *read* back.
   *
   * This is the test that was missing. The status strip printed decimal degrees longitude-first
   * while this parser reads latitude-first, and for a position in the Alps both values are legal
   * latitudes — so copying the strip's own text into the search box moved the camera two thousand
   * miles with nothing anywhere to say it had gone wrong. Every format the app can display is now
   * checked against the parser that has to accept it.
   */
  it.each(['WGS84', 'DMS', 'MGRS', 'UTM'] as const)(
    'reads back what %s displays', system => {
      const source = { latitude: 45.9763, longitude: 7.6586 };
      const displayed = formatCoordinate(source.longitude, source.latitude, system);

      const parsed = parseCoordinate(displayed);
      expect(parsed, `"${displayed}" (${system}) should parse`).not.toBeNull();

      const off = Math.hypot(
        (parsed!.latitude - source.latitude) * 111_320,
        (parsed!.longitude - source.longitude) * 111_320 * Math.cos(source.latitude * Math.PI / 180),
      );
      // A metre for the one-metre formats; MGRS names a square and returns its centre.
      expect(off, `"${displayed}" landed ${off.toFixed(0)}m away`).toBeLessThan(2);
    },
  );

  it('does not print a position in an order it cannot read', () => {
    // Explicit, because this is the specific pair that was swapped: in the Alps both numbers are
    // legal latitudes, so nothing downstream can detect the mistake.
    const displayed = formatCoordinate(7.6586, 45.9763, 'WGS84');
    expect(displayed).toBe('45.976300, 7.658600');
  });
});
