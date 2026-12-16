import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Bookmark, Crosshair, Layers3, MapPin, Search, TriangleAlert, X } from 'lucide-react';
import { api } from '@/api/client';
import { CesiumManager } from '@/cesium/CesiumManager';
import { flyToPlace, showPlaceMarker } from '@/cesium/PlaceMarker';
import { useWorkstationStore } from '@/store/workstationStore';
import type { GeocodePlace } from '@/types/domain';
import { parseCoordinate } from '@/utils/coordinateParse';
import {
  GROUP_LABELS, MIN_QUERY_LENGTH, buildHits, shouldQueryIndex, type Hit,
} from './searchModel';

/**
 * The search box, floating at the trailing edge of the map.
 *
 * It replaces a button that opened a modal. The button lived in a horizontally-scrolling toolbar
 * as its eighth item, so on a narrow window it scrolled out of sight entirely — and a magnifying
 * glass says nothing about *what* can be searched, where a placeholder says it in one line before
 * anybody clicks anything.
 *
 * **It is on the canvas rather than in the header**, which is where every other map application
 * an operator has used puts it: Google, Cesium, ArcGIS, QGIS. That familiarity is the point, and
 * it lines up with this application's own division of labour — the header carries actions on the
 * *document* (new, open, save, import, export) while the rail and the canvas carry what acts on
 * the *map*. Search acts on the map.
 *
 * **Leading edge**, which is where Google puts it and where an operator will look first. The
 * trailing corner is reserved for the compass and navigation controls, which are mandatory on a
 * tactical display and must not have to share a corner. The mission clock, which used to hold
 * this corner alone, now sits directly beneath the box in the same cluster — it only appears when
 * a scenario is loaded, so most of the time the corner is just the search box.
 *
 * `start-*` and `end-*` are logical properties throughout, so both clusters swap sides under
 * Arabic RTL rather than staying pinned to physical left and right.
 *
 * Below the breakpoint it collapses to an icon that expands **on click**, never on hover: hover
 * does not exist on a touchscreen, and a control that hides its own placeholder until hovered
 * defeats the reason this was changed at all.
 */

/**
 * How long typing has to pause before the index is asked.
 *
 * A fuzzy match on a large extract takes the better part of a second, so a request per keystroke
 * would queue four deep behind a six-letter word and answer out of order. Superseded requests are
 * also cancelled outright — the debounce reduces how many are made, the abort makes sure a slow
 * early one cannot overwrite a fast later one.
 */
const DEBOUNCE_MS = 250;

const ICONS = { coordinate: Crosshair, place: MapPin, layer: Layers3, bookmark: Bookmark };

/**
 * Lets a keyboard shortcut registered elsewhere put the cursor in this box.
 *
 * A module-level hook rather than a store field: focus is not application state — it is a
 * one-shot request with no meaningful "current value", and holding it in the store would mean
 * inventing a flag that has to be cleared again afterwards.
 */
let requestFocus: (() => void) | null = null;

/** Focuses the header search box, expanding it first if the window is narrow. */
export function focusSearchBox() {
  requestFocus?.();
}

export function SearchBox() {
  const { t } = useTranslation();
  const layers = useWorkstationStore(s => s.layers);
  const bookmarks = useWorkstationStore(s => s.bookmarks);
  const recentPlaces = useWorkstationStore(s => s.recentPlaces);
  const coordinateSystem = useWorkstationStore(s => s.coordinateSystem);
  const rememberPlace = useWorkstationStore(s => s.rememberPlace);
  const setSelectedLayerId = useWorkstationStore(s => s.setSelectedLayerId);

  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<GeocodePlace[]>([]);
  const [searching, setSearching] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [focused, setFocused] = useState(false);
  /**
   * Whether the box has been put away, or `null` for "however wide the window says".
   *
   * It used to be `expanded`, and it only existed below the breakpoint — so on a wide window the
   * box could not be put away at all. The magnifier was there, it looked like a control, and
   * pressing it did nothing, because there was nothing to collapse to. An operator working at the
   * top-left corner of the map had a permanent 340px panel over it.
   *
   * Three states rather than two: `null` means nobody has expressed a preference, so the window
   * decides. Once the operator presses the glass, their choice holds until the window crosses the
   * breakpoint — at which point the old answer is about a layout that no longer exists.
   */
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(null);
  const [wide, setWide] = useState(
    () => typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches,
  );
  const collapsed = userCollapsed ?? !wide;

  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  /**
   * Focuses the field the browser is actually showing.
   *
   * Three variants of the field are rendered — wide, medium and the narrow expanded one — and CSS
   * decides which is visible. They all carry the same ref, so `input.current` is whichever
   * rendered *last*, which on a wide window is a `display: none` element. `focus()` on one of
   * those succeeds and does nothing at all, so Ctrl+K silently failed everywhere except the
   * narrow case, with no error to notice.
   *
   * `offsetParent` is null for anything in a `display: none` subtree, which is the cheapest
   * reliable test for "is this actually on screen".
   */
  const focusVisibleField = () => {
    const fields = [...(root.current?.querySelectorAll('input') ?? [])];
    const visible = fields.find(field => field.offsetParent !== null) ?? input.current;
    visible?.focus();
    visible?.select();
  };

  /*
   * The breakpoint is read in JavaScript now, not only in CSS.
   *
   * The old shape rendered three copies of the field and let media queries pick one, which meant
   * `input.current` pointed at whichever rendered last — a `display: none` element on a wide
   * window. A hidden field accepts `focus()` and reports success, so Ctrl+K did nothing above
   * 1024px with no error anywhere. One field, chosen here, removes the whole class of problem.
   *
   * Crossing the breakpoint clears the operator's choice: "I put it away" was an answer about a
   * layout that has just been replaced.
   */
  useEffect(() => {
    const query = window.matchMedia('(min-width: 1024px)');
    const onChange = (event: MediaQueryListEvent) => { setWide(event.matches); setUserCollapsed(null); };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  // Asked once and cached for the session. Whether an installation has a place index does not
  // change while the application is open, and it decides whether places are searched at all.
  const { data: status } = useQuery({
    queryKey: ['geocode-status'],
    queryFn: api.geocodeStatus,
    staleTime: Infinity,
    retry: false,
  });
  const placeSearchAvailable = status?.configured !== false;

  const coordinate = useMemo(() => parseCoordinate(query), [query]);

  const hits = useMemo(() => buildHits({
    query, coordinate, places, recentPlaces, layers, bookmarks, coordinateSystem,
  }), [query, coordinate, places, recentPlaces, layers, bookmarks, coordinateSystem]);

  // ------------------------------------------------------------------ focus from elsewhere

  useEffect(() => {
    requestFocus = () => {
      setUserCollapsed(false);
      setOpen(true);
      /*
       * A timeout rather than `requestAnimationFrame`.
       *
       * The field may not exist yet — on a narrow window it is only rendered once `expanded` is
       * true — so the focus has to wait for React to commit. rAF does that, but it is tied to the
       * *render loop*, and Cesium owns that: on a machine struggling with the globe, frames are
       * hundreds of milliseconds apart and the cursor visibly lags the shortcut. A zero timeout
       * runs after the microtask queue drains, which is after React has committed, and does not
       * care how fast the scene is drawing.
       */
      window.setTimeout(focusVisibleField, 0);
    };
    return () => { requestFocus = null; };
  }, []);

  // ------------------------------------------------------------------ the index

  useEffect(() => {
    if (!placeSearchAvailable || !shouldQueryIndex({ query, coordinate })) {
      setPlaces([]);
      setNote(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);

    const timer = window.setTimeout(async () => {
      try {
        const response = await api.geocodeSearch(query.trim(), {
          limit: 8, signal: controller.signal,
        });
        setPlaces(response.results);
        setNote(response.detail);
      } catch (error) {
        // The only error reaching here is a cancelled request, meaning a newer query is already
        // in flight. Leaving the previous results up until it answers is what stops the dropdown
        // flickering empty between keystrokes.
        if ((error as Error)?.name !== 'AbortError') {
          setNote('Place search is unavailable. Layers, bookmarks and coordinates still work.');
        }
        return;
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, coordinate, placeSearchAvailable]);

  // ------------------------------------------------------------------ open / close

  useEffect(() => { setHighlighted(0); }, [hits.length]);

  /*
   * Armed whenever the box is showing in *either* sense.
   *
   * It used to watch only `open`. On a narrow window the box can be expanded with the dropdown
   * closed, and in that state the listener was unregistered — so clicking the map did nothing and
   * Escape, which nothing on screen mentions, was the only way out. A control with one invisible
   * exit is a trap.
   */
  useEffect(() => {
    if (!open && collapsed) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) dismiss();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
    // `dismiss` is stable in behaviour and only calls setters, so it is deliberately not a dep —
    // listing it would re-register the listener on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, collapsed]);

  // Keeps the keyboard selection in view when the list is longer than the dropdown.
  useEffect(() => {
    list.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [highlighted]);

  /**
   * Closes the dropdown, and puts the box away only when the box is an overlay.
   *
   * Collapsing on every outside click was the first attempt and it was clearly wrong the moment it
   * ran: on a wide window the box is a permanent part of the map furniture, so clicking the map —
   * which is the single most common thing anybody does here — made it vanish. On a narrow window
   * the opposite holds: there the box is sitting on top of the map, and leaving it there after you
   * have clicked past it is the trap this whole control was rewritten to remove.
   *
   * The glass button always collapses, whatever the width. That one is a deliberate press.
   */
  const dismiss = ({ collapse = !wide } = {}) => {
    setOpen(false);
    if (collapse) setUserCollapsed(true);
    // Blur whatever actually has focus, for the same reason `focusVisibleField` exists: the ref
    // points at the last-rendered variant, which is usually not the one on screen.
    (document.activeElement as HTMLElement | null)?.blur();
  };

  // ------------------------------------------------------------------ acting on a hit

  const activate = useCallback((hit: Hit) => {
    const manager = CesiumManager.instance;
    if (!manager) return;

    switch (hit.kind) {
      case 'coordinate': {
        const { longitude, latitude } = hit.position!;
        manager.camera.flyTo(longitude, latitude, 6_000);
        showPlaceMarker(manager.viewer, {
          id: 'typed-coordinate', name: hit.title, display_name: hit.title, context: hit.subtitle,
          latitude, longitude, label: 'Coordinate', importance: 0, cross_script: false,
        });
        break;
      }
      case 'place':
        // Not awaited. An interrupted camera flight never settles, and anything sequenced after
        // one silently stops running — the defect that once stopped waypoint markers appearing.
        void flyToPlace(manager.viewer, hit.place!);
        showPlaceMarker(manager.viewer, hit.place!);
        rememberPlace(hit.place!);
        break;
      case 'layer':
        void manager.layers.zoomTo(hit.targetId!);
        setSelectedLayerId(hit.targetId!);
        break;
      case 'bookmark': {
        const mark = bookmarks.find(b => b.id === hit.targetId);
        if (mark) manager.camera.restore(mark);
        break;
      }
    }

    setOpen(false);
    // Acting on a result puts the dropdown away but leaves the box itself as the operator had it.
    // Collapsing here would mean every search ends by hiding the control you are still using.
    (document.activeElement as HTMLElement | null)?.blur();
  }, [bookmarks, rememberPlace, setSelectedLayerId]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      dismiss();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      if (!hits.length) return;
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHighlighted(current => (current + step + hits.length) % hits.length);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const hit = hits[highlighted];
      if (hit) activate(hit);
    }
  };

  /*
   * Short enough to be read in full.
   *
   * The first version named five things and was cut off mid-word by the Ctrl+K chip — which
   * defeated the entire reason for preferring a box to a magnifying glass. The box gives the
   * gist; the dropdown's empty state, one click away, gives the complete list.
   */
  const placeholder = placeSearchAvailable
    ? 'Search places, coordinates, layers…'
    : 'Search coordinates, layers, bookmarks…';

  /*
   * Positioning here is inline rather than by utility class, and that is not a style choice.
   * `.rail-button` and `.input` are component classes declared AFTER `@tailwind utilities` in
   * index.css, so at equal specificity they beat the utilities — an `absolute` class on a
   * `.rail-button` computes to `position: relative`, the clear button falls back into the flex
   * flow, and it ends up sitting *outside* the box squeezing the input. That is the same trap
   * `.input`'s `w-full` sets for a `w-14`. Inline wins outright.
   *
   * `insetInlineStart/End` rather than left/right, so the whole control mirrors under Arabic RTL.
   */
  const renderField = (collapsible = false) => (
    <div
      className="map-glass relative rounded-lg"
      style={{
        // The focus ring lives on the box, not on the input inside it. Two nested outlines read
        // as a border-within-a-border and make the control look broken at a glance.
        borderColor: focused ? 'var(--accent)' : 'var(--border)',
        boxShadow: focused ? '0 0 0 2px color-mix(in srgb, var(--accent) 35%, transparent)' : undefined,
      }}
    >
      {/*
        On a narrow window the glass is a TOGGLE, which is what Cesium's own widget does and what
        anybody who has used one expects: press it and the bar slides out, press it again and it
        goes away. Without this the only ways back were Escape and clicking the map, neither of
        which is visible, so somebody who opened it by accident was stuck with it.

        On a wide window there is nothing to collapse to, so the same glyph is decoration.
      */}
      {collapsible ? (
        <button
          title="Close the search box"
          aria-label="Close the search box"
          aria-expanded
          style={{
            position: 'absolute', insetInlineStart: 5, top: '50%', transform: 'translateY(-50%)',
            height: 26, width: 26, display: 'inline-flex', alignItems: 'center',
            justifyContent: 'center', borderRadius: 'var(--radius-sm)', color: 'var(--accent)',
          }}
          onClick={() => dismiss({ collapse: true })}
        >
          <Search size={15}/>
        </button>
      ) : (
        <Search
          size={15}
          style={{
            position: 'absolute', insetInlineStart: 10, top: '50%',
            transform: 'translateY(-50%)', color: 'var(--muted)', pointerEvents: 'none',
          }}
        />
      )}
      <input
        ref={input}
        className="input"
        style={{
          background: 'transparent',
          border: 'none',
          outline: 'none',
          // 34px rather than the shared 30px: this is a primary control over a busy background,
          // and the design guide puts the minimum interactive height at 32.
          minHeight: 34,
          paddingInlineStart: 32,
          paddingInlineEnd: 62,
        }}
        value={query}
        placeholder={placeholder}
        aria-label={t('search')}
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls="search-results"
        aria-autocomplete="list"
        onChange={event => { setQuery(event.target.value); setOpen(true); }}
        onFocus={() => { setFocused(true); setOpen(true); }}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyDown}
      />
      <span
        style={{
          position: 'absolute', insetInlineEnd: 6, top: '50%',
          transform: 'translateY(-50%)', display: 'flex', alignItems: 'center',
        }}
      >
        {query ? (
          <button
            title="Clear" aria-label="Clear the search"
            style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              height: 22, width: 22, borderRadius: 'var(--radius-sm)', color: 'var(--muted)',
            }}
            onClick={() => { setQuery(''); focusVisibleField(); }}
          >
            <X size={13}/>
          </button>
        ) : (
          /*
            The shortcut is printed rather than left to be discovered, and it is the only thing in
            the box when it is empty, so it reads as a hint instead of as a control.
          */
          <kbd
            className="rounded border px-1 text-2xs"
            style={{ borderColor: 'var(--border)', color: 'var(--muted)', pointerEvents: 'none' }}
          >
            Ctrl K
          </kbd>
        )}
      </span>
    </div>
  );

  return (
    <div ref={root} className="relative shrink-0">
      {collapsed ? (
        /*
          Put away: a magnifier, in the flow, at every width.

          In the flow rather than absolutely positioned, because an absolutely-positioned child
          gives its parent no height — and `root` having no height is what once made the dropdown's
          `top-full` resolve to the top of the field, so the results covered the box and the button
          that closes it. Swapping one in-flow element for another cannot reproduce that.
        */
        <button
          className="icon-button shadow-lg"
          title={`${t('search')} — places, coordinates, layers and bookmarks (Ctrl+K)`}
          aria-label={t('search')}
          aria-expanded={false}
          onClick={() => focusSearchBox()}
        >
          <Search size={16}/>
        </button>
      ) : (
        /*
          Open: one field, whose width steps down rather than shrinking continuously, because the
          map cell also loses 360px whenever the inspector opens. The width is on the wrapper so
          the dropdown can be `w-full` and line up with the box exactly — a panel overhanging its
          own field by forty pixels reads as a rendering fault rather than a design.

          The leading glass is a close toggle at every width now. It was only ever one below the
          breakpoint, so on a wide window it looked like a control and did nothing.
        */
        <div style={{ width: wide ? 340 : 260 }}>{renderField(true)}</div>
      )}

      {open && (
        <div
          id="search-results"
          ref={list}
          role="listbox"
          aria-label={t('search')}
          className="panel scrollbar-thin absolute start-0 top-full z-50 mt-1 max-h-[60vh]
                     overflow-y-auto rounded-md border p-1.5 shadow-xl"
          // Matches the field, and never narrower than a result row needs to stay readable.
          style={{ borderColor: 'var(--border)', width: '100%', minWidth: 300 }}
        >
          {searching && (
            <p className="px-2 py-1 text-2xs" style={{ color: 'var(--muted)' }}>
              Searching the place index…
            </p>
          )}

          {/* Availability is reported here, quietly, and never as a failure of the search. */}
          {note && (
            <p className="flex items-start gap-1.5 px-2 py-1 text-2xs" style={{ color: 'var(--warning)' }}>
              <TriangleAlert size={12} className="mt-0.5 shrink-0"/><span>{note}</span>
            </p>
          )}

          <Results hits={hits} highlighted={highlighted} onHighlight={setHighlighted} onPick={activate}/>

          {hits.length === 0 && !searching && (
            <p className="px-2 py-1.5 text-xs" style={{ color: 'var(--muted)' }}>
              {query.trim().length >= MIN_QUERY_LENGTH
                ? placeSearchAvailable
                  ? 'Nothing matched. Try fewer words, or the Arabic spelling.'
                  : 'Nothing matched. Only layers, bookmarks and coordinates are searched here.'
                : 'Type a place name, a grid reference, a coordinate, a layer or a bookmark.'}
            </p>
          )}

          {/* Stated once, at the bottom, where it explains the shape of the list rather than
              interrupting it. An installation without a place index is not a broken one. */}
          {!placeSearchAvailable && (
            <p className="mt-1 border-t px-2 pt-1.5 text-2xs"
              style={{ borderColor: 'var(--border-soft)', color: 'var(--muted)' }}>
              No place index is configured here, so place names are not searched.
            </p>
          )}
          {places.length > 0 && places[0].licence && (
            <p className="mt-1 border-t px-2 pt-1.5 text-2xs"
              style={{ borderColor: 'var(--border-soft)', color: 'var(--muted)' }}>
              {places[0].licence}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** The result list. Split out so the control above stays about behaviour rather than markup. */
function Results({ hits, highlighted, onHighlight, onPick }: {
  hits: Hit[];
  highlighted: number;
  onHighlight: (index: number) => void;
  onPick: (hit: Hit) => void;
}) {
  let lastGroup: Hit['kind'] | null = null;

  return (
    <>
      {hits.map((hit, index) => {
        const Icon = ICONS[hit.kind];
        const newGroup = hit.kind !== lastGroup;
        lastGroup = hit.kind;
        return (
          <div key={hit.id}>
            {newGroup && <div className="label mb-1 mt-2 px-1 first:mt-0">{GROUP_LABELS[hit.kind]}</div>}
            <button
              role="option"
              aria-selected={index === highlighted}
              data-highlighted={index === highlighted}
              className="flex w-full items-center gap-2.5 rounded border p-1.5 text-left"
              style={{
                borderColor: index === highlighted ? 'var(--accent)' : 'transparent',
                background: index === highlighted ? 'var(--panel2)' : 'transparent',
              }}
              onMouseEnter={() => onHighlight(index)}
              onClick={() => onPick(hit)}
            >
              <Icon size={15} className="shrink-0" style={{ color: 'var(--accent)' }}/>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs">{hit.title}</span>
                <span className="block truncate text-2xs" style={{ color: 'var(--muted)' }}>
                  {hit.subtitle}
                </span>
              </span>
              {hit.place?.label && <span className="badge shrink-0">{hit.place.label}</span>}
              {/* A match found across alphabets is usually weaker than its ranking suggests, so
                  it says so rather than sitting silently among the rest. */}
              {hit.place?.cross_script && (
                <span className="badge shrink-0" title="Matched across Arabic and Latin — worth confirming">
                  other script
                </span>
              )}
            </button>
          </div>
        );
      })}
    </>
  );
}
