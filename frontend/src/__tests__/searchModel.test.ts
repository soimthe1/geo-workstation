import { describe, expect, it } from 'vitest';
import { buildHits, shouldQueryIndex, type SearchSources } from '@/components/search/searchModel';
import { parseCoordinate } from '@/utils/coordinateParse';
import type { BookmarkState, GeocodePlace, LayerState } from '@/types/domain';

/**
 * What a query turns into.
 *
 * Pulled out of the search box so the *decisions* — what order the kinds come in, what the second
 * line says, what a box with nothing typed in it offers — can be checked without a DOM. These are
 * the parts that make a search box feel like it is helping or like it is arguing with you, and
 * none of them is visible from the rendering code.
 */

function place(id: string, name: string, context = 'Zermatt, Switzerland'): GeocodePlace {
  return {
    id, name, display_name: `${name}, ${context}`, context,
    latitude: 45.9763, longitude: 7.6586, label: 'Peak', importance: 0.2, cross_script: false,
  };
}

function layer(id: string, name: string): LayerState {
  return { id, name, layer_type: 'geojson', visible: true, opacity: 1, sort_order: 0, config: {} };
}

function bookmark(id: string, name: string): BookmarkState {
  return {
    id, name, longitude: 7.4474, latitude: 46.948, altitude: 12_000,
    heading: 0, pitch: -45, roll: 0, scene_mode: '3D',
  };
}

function sources(overrides: Partial<SearchSources> = {}): SearchSources {
  return {
    query: '',
    coordinate: null,
    places: [],
    recentPlaces: [],
    layers: [],
    bookmarks: [],
    coordinateSystem: 'WGS84',
    ...overrides,
  };
}

describe('ordering', () => {
  it('offers a recognised coordinate before anything else', () => {
    /**
     * A pasted grid reference is never meant as a place name. Putting three fuzzy name matches
     * above the exact position somebody just pasted is what makes a search box feel like it is
     * second-guessing you.
     */
    const query = '32T LT 81849 00555';
    const hits = buildHits(sources({
      query,
      coordinate: parseCoordinate(query),
      places: [place('n/1', 'Somewhere')],
    }));

    expect(hits[0].kind).toBe('coordinate');
  });

  it('groups places, then layers, then bookmarks', () => {
    const hits = buildHits(sources({
      query: 'alpha',
      places: [place('n/1', 'Alpha Ridge')],
      layers: [layer('l1', 'Alpha overlay')],
      bookmarks: [bookmark('b1', 'Alpha OP')],
    }));

    expect(hits.map(hit => hit.kind)).toEqual(['place', 'layer', 'bookmark']);
  });
});

describe('what the second line says', () => {
  it('shows a place’s context rather than repeating its name', () => {
    // Three results called some spelling of "Matterhorn" is the normal case. Repeating the name
    // puts the word that is the same on every row at the start of every row, and pushes the part
    // that differs off the end of the control.
    const hits = buildHits(sources({ query: 'matter', places: [place('n/1', 'Matterhorn')] }));
    expect(hits[0].subtitle).toBe('Zermatt, Switzerland');
    expect(hits[0].subtitle).not.toContain('Matterhorn');
  });

  it('says how a coordinate was read, so a wrong reading is visible before it is acted on', () => {
    const query = '46.948, 7.4474';
    const hits = buildHits(sources({ query, coordinate: parseCoordinate(query) }));
    expect(hits[0].subtitle).toContain('Read as Decimal');
  });

  it('shows a coordinate in the operator’s chosen notation', () => {
    const query = '46.9480, 7.4474';
    const hits = buildHits(sources({
      query, coordinate: parseCoordinate(query), coordinateSystem: 'MGRS',
    }));
    expect(hits[0].title).toBe('32T LT 81849 00555');
  });
});

describe('an empty box', () => {
  it('offers places already looked up this session', () => {
    // The usual reason to reopen a search box is to go back somewhere, and an empty dropdown
    // teaches nobody what the box is for.
    const hits = buildHits(sources({ recentPlaces: [place('n/1', 'Matterhorn')] }));
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe('place');
  });

  it('does not offer layers or bookmarks, which would be the whole workspace', () => {
    const hits = buildHits(sources({
      layers: [layer('l1', 'Anything')], bookmarks: [bookmark('b1', 'Anything')],
    }));
    expect(hits).toEqual([]);
  });

  it('caps the recent list so the dropdown stays scannable', () => {
    const recentPlaces = Array.from({ length: 12 }, (_, i) => place(`n/${i}`, `Place ${i}`));
    expect(buildHits(sources({ recentPlaces }))).toHaveLength(5);
  });

  it('suppresses recents once the text reads as a coordinate', () => {
    // The answer is unambiguous; a list of unrelated places underneath it is noise.
    const query = '46.948, 7.4474';
    const hits = buildHits(sources({
      query,
      coordinate: parseCoordinate(query),
      recentPlaces: [place('n/1', 'Matterhorn')],
    }));
    expect(hits.map(hit => hit.kind)).toEqual(['coordinate']);
  });
});

describe('matching layers and bookmarks', () => {
  it('is case-insensitive and matches anywhere in the name', () => {
    const hits = buildHits(sources({
      query: 'RIDGE', layers: [layer('l1', 'Northern ridge contours')],
    }));
    expect(hits).toHaveLength(1);
  });

  it('leaves out the ones that do not match', () => {
    const hits = buildHits(sources({
      query: 'ridge',
      layers: [layer('l1', 'Northern ridge'), layer('l2', 'Coastline')],
    }));
    expect(hits.map(hit => hit.title)).toEqual(['Northern ridge']);
  });

  it('carries the underlying id, not the prefixed one, so the caller can act on it', () => {
    const hits = buildHits(sources({
      query: 'observation', bookmarks: [bookmark('b1', 'Observation post')],
    }));
    expect(hits[0].id).toBe('bookmark:b1');
    expect(hits[0].targetId).toBe('b1');
  });
});

describe('when to trouble the place index', () => {
  it('waits for two characters', () => {
    expect(shouldQueryIndex({ query: 'j', coordinate: null })).toBe(false);
    expect(shouldQueryIndex({ query: 'je', coordinate: null })).toBe(true);
  });

  it('never sends a coordinate', () => {
    /**
     * A grid reference is long, and every character of it would otherwise be a fuzzy search for a
     * string the index has no chance of matching — twenty requests, all of them wasted, while the
     * answer was already sitting at the top of the list.
     */
    const query = '32T LT 81849 00555';
    expect(shouldQueryIndex({ query, coordinate: parseCoordinate(query) })).toBe(false);
  });

  it('ignores surrounding whitespace', () => {
    expect(shouldQueryIndex({ query: '  a  ', coordinate: null })).toBe(false);
    expect(shouldQueryIndex({ query: '  ab  ', coordinate: null })).toBe(true);
  });
});
