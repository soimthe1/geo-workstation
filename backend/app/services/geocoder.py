"""Talks to the installation's place-name index and narrows what it says.

This exists because of a rule that used to read: *"Never guess a coordinate for a place
name. There is no geocoder."* There is one now — a local OpenStreetMap index on the installation's
own network — so a name can be *looked up* instead of guessed. The distinction matters and is
preserved everywhere below: a coordinate that comes from here carries the record it came from, so
an operator can see what was matched and disagree with it. Nothing in this module invents a
position, and nothing falls back to a "close enough" answer when the index has nothing.

The browser never calls the index directly; it calls /api/geocode and this forwards. See the
geocoder comment in `core/config.py` for why (no frontend rebuild per address, and no CORS).
"""

from __future__ import annotations

import logging
import time
from typing import Any

import httpx

from app.core.config import Settings
from app.schemas.geocode import GeocodePlace

logger = logging.getLogger(__name__)

#: How long an identical query is answered from memory.
#:
#: Typeahead re-asks constantly — every backspace re-sends a prefix that was just searched — and
#: the index takes the better part of a second on a fuzzy match. Sixty seconds is long enough to
#: cover a person typing, correcting and retyping one name, and short enough that a rebuilt index
#: is picked up without restarting anything.
CACHE_TTL_SECONDS = 60.0
CACHE_MAX_ENTRIES = 256


class _TtlCache:
    """A small time-bounded cache. Deliberately not an LRU: entries expire by age, not by use.

    Written by hand rather than pulled in, because this install takes no new dependencies.
    """

    def __init__(self, ttl: float, capacity: int):
        self._ttl = ttl
        self._capacity = capacity
        self._entries: dict[Any, tuple[float, Any]] = {}

    def get(self, key: Any) -> Any | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        stored_at, value = entry
        if time.monotonic() - stored_at > self._ttl:
            self._entries.pop(key, None)
            return None
        return value

    def put(self, key: Any, value: Any) -> None:
        if len(self._entries) >= self._capacity:
            # Drop the oldest by insertion. Python dicts keep insertion order, so this is the
            # first key, and at this size the cost of anything cleverer is not worth paying.
            self._entries.pop(next(iter(self._entries)), None)
        self._entries[key] = (time.monotonic(), value)

    def clear(self) -> None:
        self._entries.clear()


_cache = _TtlCache(CACHE_TTL_SECONDS, CACHE_MAX_ENTRIES)


def clear_cache() -> None:
    """Used by tests, and by /status so a availability probe always reaches the real service."""
    _cache.clear()


# --------------------------------------------------------------------------- normalisation


def _finite(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if number == number and abs(number) != float("inf") else None


def humanise(kind: str | None) -> str:
    """"alpine_hut" -> "Alpine hut".

    A mechanical transformation of the index's own tag, never a lookup table. A curated dictionary
    would drift from the data and eventually describe a place as something the record never said,
    which is the same failure mode as guessing a label on a military symbol.
    """
    if not kind:
        return ""
    words = str(kind).replace("_", " ").replace("-", " ").strip()
    return words[:1].upper() + words[1:] if words else ""


def to_bbox(raw: Any) -> list[float] | None:
    """[south, north, west, east] -> [west, south, east, north], or None for a single point.

    The index follows Nominatim and groups the pair of latitudes first. Cesium's
    `Rectangle.fromDegrees` takes west, south, east, north. Passing the raw array through moves
    7.74 into the latitude slot, which is a valid latitude — so nothing raises, the camera simply
    flies somewhere else entirely and the operator is left wondering why search is broken.

    A record for a node has all four values equal. That is a rectangle of zero area, which
    `zoomTo` accepts and then does nothing with, so it is reported as "no extent" and the caller
    flies to the point instead.
    """
    if not isinstance(raw, (list, tuple)) or len(raw) != 4:
        return None
    south, north, west, east = (_finite(value) for value in raw)
    if None in (south, north, west, east):
        return None
    if not (-90 <= south <= 90 and -90 <= north <= 90):
        return None
    if not (-180 <= west <= 180 and -180 <= east <= 180):
        return None
    if south == north and west == east:
        return None
    return [west, south, east, north]


def _context(display_name: str, name: str) -> str:
    """The trail after the name — what tells two identically-named results apart."""
    trail = (display_name or "").strip()
    lead = (name or "").strip()
    if lead and trail.startswith(lead):
        trail = trail[len(lead):]
    return trail.lstrip(" ,،").strip()


def normalise(record: dict[str, Any]) -> GeocodePlace | None:
    """One raw index record as a `GeocodePlace`, or None if it has no usable position.

    A record without coordinates is dropped rather than repaired. Everything downstream — a camera
    flight, a scenario waypoint — needs a real position, and a placeholder would be exactly the
    invented latitude this module exists to avoid.
    """
    latitude = _finite(record.get("lat"))
    longitude = _finite(record.get("lon"))
    if latitude is None or longitude is None:
        return None
    if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
        return None

    names = record.get("names") if isinstance(record.get("names"), dict) else {}
    address = record.get("address") if isinstance(record.get("address"), dict) else {}

    name = str(record.get("name") or names.get("name:en") or names.get("name") or "").strip()
    display_name = str(record.get("display_name") or name).strip()
    if not name:
        # A record with a display name but no primary name is usually an administrative boundary.
        # Its first segment is the name; taking it is reading the record, not inventing anything.
        name = display_name.split(",")[0].strip() or "Unnamed place"

    osm_type = str(record.get("osm_type") or "").strip()
    osm_id = record.get("osm_id")
    identity = f"{osm_type}/{osm_id}" if osm_type and osm_id is not None else str(
        record.get("place_id") or f"{latitude:.6f},{longitude:.6f}")

    place_id = record.get("place_id")
    kind = record.get("type")

    return GeocodePlace(
        id=identity,
        place_id=int(place_id) if isinstance(place_id, int) else None,
        name=name,
        name_ar=(str(names.get("name:ar")).strip() or None) if names.get("name:ar") else None,
        display_name=display_name,
        display_name_ar=(str(record.get("display_name_ar")).strip() or None)
        if record.get("display_name_ar") else None,
        context=_context(display_name, name),
        latitude=latitude,
        longitude=longitude,
        category=str(record.get("class")).strip() or None if record.get("class") else None,
        kind=str(kind).strip() or None if kind else None,
        label=humanise(kind if isinstance(kind, str) else None),
        country_code=(str(address.get("country_code")).strip().lower() or None)
        if address.get("country_code") else None,
        bbox=to_bbox(record.get("boundingbox")),
        rank=int(record["rank_address"]) if isinstance(record.get("rank_address"), int) else None,
        importance=_finite(record.get("importance")) or 0.0,
        score=_finite(record.get("score")),
        cross_script=bool(record.get("cross_script")),
        distance_m=_finite(record.get("distance_m")),
        licence=str(record.get("licence")).strip() or None if record.get("licence") else None,
    )


def normalise_all(payload: Any) -> list[GeocodePlace]:
    """Every usable place in a response, in the order the index ranked them.

    Accepts both a bare list (what /search returns) and a single object (what /reverse returns),
    so the two endpoints share one parser and cannot drift apart.
    """
    if isinstance(payload, dict):
        payload = [payload]
    if not isinstance(payload, list):
        return []
    places = (normalise(item) for item in payload if isinstance(item, dict))
    return [place for place in places if place is not None]


# --------------------------------------------------------------------------- transport


def _describe(exc: Exception) -> str:
    """A short, safe sentence about a failure. Some connection errors stringify to nothing."""
    text = str(exc).strip()
    first = text.splitlines()[0] if text else type(exc).__name__
    return first[:200]


async def _get(settings: Settings, path: str, params: dict[str, Any]) -> tuple[Any, str | None]:
    """One request to the index. Returns (payload, error message). Never raises."""
    base = settings.geocoder_url.strip().rstrip("/")
    url = f"{base}{path}"
    try:
        async with httpx.AsyncClient(timeout=settings.geocoder_timeout_seconds) as client:
            response = await client.get(url, params=params)
            response.raise_for_status()
            return response.json(), None
    except httpx.TimeoutException:
        return None, (
            f"The place index at {base} did not answer within "
            f"{settings.geocoder_timeout_seconds:.0f}s."
        )
    except Exception as exc:  # noqa: BLE001 - every failure is reported, none is fatal
        logger.warning("Geocoder request to %s failed: %s", url, exc)
        return None, f"Cannot reach the place index at {base}: {_describe(exc)}"


async def search(settings: Settings, query: str, limit: int | None = None,
                 country_codes: str | None = None) -> tuple[list[GeocodePlace], str | None]:
    """Forward search. Returns (places, error message); an error means the list is empty."""
    text = (query or "").strip()
    if not text:
        return [], None

    count = max(1, min(int(limit or settings.geocoder_limit), 50))
    codes = country_codes if country_codes is not None else settings.geocoder_country_codes
    codes = (codes or "").strip()

    key = ("search", settings.geocoder_url, text.casefold(), count, codes.casefold())
    cached = _cache.get(key)
    if cached is not None:
        return cached, None

    params: dict[str, Any] = {"q": text, "limit": count}
    if codes:
        params["country_codes"] = codes

    payload, error = await _get(settings, "/search", params)
    if error:
        return [], error

    places = normalise_all(payload)
    _cache.put(key, places)
    return places, None


async def reverse(settings: Settings, latitude: float, longitude: float,
                  zoom: int = 18) -> tuple[GeocodePlace | None, str | None]:
    """What is at this coordinate. Returns (place or None, error message).

    No match is not an error. Most of the world's surface has nothing named on it, and an empty
    answer over open glacier is the correct answer, not a failure to report.
    """
    key = ("reverse", settings.geocoder_url, round(latitude, 6), round(longitude, 6), zoom)
    cached = _cache.get(key)
    if cached is not None:
        return cached or None, None

    payload, error = await _get(
        settings, "/reverse", {"lat": latitude, "lon": longitude, "zoom": zoom},
    )
    if error:
        return None, error

    places = normalise_all(payload)
    place = places[0] if places else None
    _cache.put(key, place)
    return place, None
