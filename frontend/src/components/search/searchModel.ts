import type { BookmarkState, GeocodePlace, LayerState } from '@/types/domain';
import type { ParsedCoordinate } from '@/utils/coordinateParse';
import { formatCoordinate } from '@/utils/coordinates';

/**
 * What the search box can find, and how a query turns into a list of answers.
 *
 * Pure, and separate from the control that renders it, for two reasons. It is the part with
 * decisions in it — what order the kinds come in, what a result's second line says, what happens
 * when nothing has been typed — and those decisions are worth testing without a DOM. And keeping
 * it out of the component means the ranking cannot quietly acquire a dependency on React state.
 */

export type HitKind = 'coordinate' | 'place' | 'layer' | 'bookmark';

export interface Hit {
  kind: HitKind;
  /** Unique within one result set, and stable enough to use as a React key. */
  id: string;
  title: string;
  /** The line underneath. It exists to *disambiguate*, so it never repeats the title. */
  subtitle: string;
  /** Present on a place hit; carries everything needed to fly to it and remember it. */
  place?: GeocodePlace;
  /** Present on a coordinate hit. */
  position?: { longitude: number; latitude: number };
  /** The underlying layer or bookmark id, without this module's prefix. */
  targetId?: string;
}

export const GROUP_LABELS: Record<HitKind, string> = {
  coordinate: 'Coordinate',
  place: 'Places',
  layer: 'Layers',
  bookmark: 'Bookmarks',
};

/** Long enough to be worth asking the index about; short enough not to feel unresponsive. */
export const MIN_QUERY_LENGTH = 2;

/** How many places already looked up are offered when the box is empty. */
export const RECENT_SHOWN = 5;

export interface SearchSources {
  query: string;
  /** Set when the query reads as a position in one of the supported notations. */
  coordinate: ParsedCoordinate | null;
  places: GeocodePlace[];
  recentPlaces: GeocodePlace[];
  layers: LayerState[];
  bookmarks: BookmarkState[];
  /** Which notation to show a coordinate hit in. */
  coordinateSystem: string;
}

/**
 * Every answer to a query, grouped and in the order they should be offered.
 *
 * Coordinates first, always. A pasted grid reference is never meant as a place name, and offering
 * three fuzzy name matches above the exact position someone just pasted is the kind of ordering
 * that makes a search box feel like it is arguing with you.
 */
export function buildHits(sources: SearchSources): Hit[] {
  const text = sources.query.trim();
  const lowered = text.toLowerCase();
  const hits: Hit[] = [];

  if (sources.coordinate) {
    const { longitude, latitude, format } = sources.coordinate;
    hits.push({
      kind: 'coordinate',
      id: 'coordinate',
      title: formatCoordinate(longitude, latitude, sources.coordinateSystem),
      // Saying how the text was read is what makes a wrong reading visible before it is acted on.
      subtitle: `Read as ${format} · ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
      position: { longitude, latitude },
    });
  }

  /*
   * With nothing typed, the places already looked up this session stand in for results. The usual
   * reason to reopen a search box is to go back somewhere, and an empty dropdown teaches nobody
   * what the box is for.
   *
   * A recognised coordinate suppresses them: the answer is unambiguous and a list of unrelated
   * places underneath it is noise.
   */
  const offered = text.length >= MIN_QUERY_LENGTH
    ? sources.places
    : sources.coordinate ? [] : sources.recentPlaces.slice(0, RECENT_SHOWN);

  for (const place of offered) {
    hits.push({
      kind: 'place',
      id: `place:${place.id}`,
      title: place.name,
      subtitle: place.context || place.display_name,
      place,
    });
  }

  if (lowered) {
    for (const layer of sources.layers) {
      if (!layer.name.toLowerCase().includes(lowered)) continue;
      hits.push({
        kind: 'layer',
        id: `layer:${layer.id}`,
        title: layer.name,
        subtitle: String(layer.layer_type),
        targetId: layer.id,
      });
    }
    for (const mark of sources.bookmarks) {
      if (!mark.name.toLowerCase().includes(lowered)) continue;
      hits.push({
        kind: 'bookmark',
        id: `bookmark:${mark.id}`,
        title: mark.name,
        subtitle: `${mark.latitude.toFixed(4)}, ${mark.longitude.toFixed(4)}`
          + ` · ${(mark.altitude / 1000).toFixed(1)} km`,
        targetId: mark.id,
      });
    }
  }

  return hits;
}

/** Whether the query is worth sending to the place index. */
export function shouldQueryIndex(sources: Pick<SearchSources, 'query' | 'coordinate'>): boolean {
  // A coordinate is never also a place name. Skipping it matters more than it looks: a grid
  // reference is long, and every character of it would otherwise be a fuzzy search for a string
  // the index has no chance of matching.
  if (sources.coordinate) return false;
  return sources.query.trim().length >= MIN_QUERY_LENGTH;
}
