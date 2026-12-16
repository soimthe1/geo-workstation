"""The shape the workstation sees a place in.

The geocoder answers with the full OpenStreetMap record: twenty-odd fields, two parallel address
trees, raw tag names. That is the right thing for an index to return and the wrong thing to hand a
map control, so it is narrowed here — once, on the server — rather than each caller picking
through it. Two of the conversions below have a right answer and a plausible wrong one, and both
are called out where they happen.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class GeocodePlace(BaseModel):
    """One place, ready to put on a map."""

    #: "node/4508121789". Stable across restarts and readable in a diagnostic, which the numeric
    #: place_id is not — it is an index row number and changes when the index is rebuilt.
    id: str
    place_id: int | None = None

    #: The best single label, in whichever script the record leads with.
    name: str
    #: The Arabic label when the record carries one, so an Arabic interface has something to show
    #: that is not a transliteration invented here.
    name_ar: str | None = None

    display_name: str
    display_name_ar: str | None = None
    #: `display_name` without the leading name — "Zermatt, Visp, Switzerland". What disambiguates
    #: two results with the same name, which is the only reason a dropdown shows a second line.
    context: str = ""

    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)

    #: The OSM class and type, verbatim: "tourism", "alpine_hut".
    category: str | None = None
    kind: str | None = None
    #: The type with its underscores removed and its first letter capitalised — "Alpine hut".
    #: Deliberately a mechanical transformation of what the index said rather than a curated
    #: dictionary: a lookup table would eventually assert a description the data did not support.
    label: str = ""

    country_code: str | None = None

    #: [west, south, east, north] — Cesium's Rectangle.fromDegrees order.
    #:
    #: The index reports [south, north, west, east], which is Nominatim's convention. Passing that
    #: through unchanged puts a rectangle around the Matterhorn thousands of kilometres from the Alps,
    #: and the symptom is a camera flight to open ocean with no error anywhere. It is reordered
    #: exactly once, here.
    #:
    #: None when the record describes a single point, because a zero-area rectangle makes Cesium's
    #: zoomTo do nothing at all — the map simply fails to move.
    bbox: list[float] | None = None

    rank: int | None = None
    importance: float = 0.0
    score: float | None = None
    #: The index matched this across scripts — an Arabic record found by a Latin query or the
    #: reverse. Shown as a badge because such a match is usually weaker than its score suggests.
    cross_script: bool = False
    #: Metres from the queried coordinate. Reverse lookups only.
    distance_m: float | None = None

    licence: str | None = None


class GeocodeResponse(BaseModel):
    """A search result set, or an explanation of why there isn't one.

    `detail` carries the failure instead of an HTTP error status on purpose. This endpoint is
    called on every burst of typing, and a control that throws while someone is mid-word is worse
    than one that quietly says "index unreachable" under the box. Callers that want to *test*
    availability use /status.
    """

    results: list[GeocodePlace] = Field(default_factory=list)
    query: str = ""
    detail: str | None = None
    #: True when the geocoder is installed and switched on. False means the UI should hide itself
    #: rather than report an error, because nothing is broken.
    configured: bool = True


class GeocodeStatus(BaseModel):
    """Whether place search works here, and if not, what to change.

    Mirrors /api/config/llm. The lesson that endpoint recorded applies just as well: without this,
    a failed lookup and an installation that never had a geocoder look identical from the browser.
    """

    configured: bool
    enabled: bool
    reachable: bool
    url: str | None = None
    country_codes: list[str] = Field(default_factory=list)
    limit: int = 8
    #: Which configuration files were consulted, in the order they were applied. Answers "where do
    #: I put the address" without anyone reading the source.
    config_files: list[str] = Field(default_factory=list)
    detail: str | None = None
    sample: dict[str, Any] | None = None
