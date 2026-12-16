"""What the place index says, and what the workstation is allowed to believe about it.

The fixtures keep the exact shape of a real index response, field for field. A
fixture that is easier than production tests something other than production — the scenario
browser suite shipped a 60x playback bug for exactly that reason — and the Arabic names, mixed
scripts and degenerate bounding boxes in the real payload are the parts most likely to be handled
wrongly.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.schemas.geocode import GeocodePlace
from app.services.geocoder import humanise, normalise, normalise_all, to_bbox

FIXTURES = Path(__file__).parent / "fixtures"


def load(name: str):
    return json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


@pytest.fixture
def search_results() -> list[GeocodePlace]:
    return normalise_all(load("geocoder_matterhorn"))


# --------------------------------------------------------------------- bounding boxes


def test_bounding_box_is_reordered_to_cesium_axis_order():
    """The index groups latitudes first; Cesium wants west, south, east, north.

    Passing the array through unchanged is not a crash — 7.74 is a legal latitude — so the only
    symptom is the camera flying to the wrong hemisphere with no error logged anywhere. This is
    the one conversion in the geocoder path that fails silently, so it is asserted directly.
    """
    # Hotel Matterhorn Focus: [south, north, west, east].
    assert to_bbox([46.0175993, 46.0182658, 7.744646, 7.7454512]) == [
        7.744646, 46.0175993, 7.7454512, 46.0182658,
    ]


def test_single_point_records_report_no_extent():
    """A node's bounding box has zero area, and `zoomTo` on one moves the camera nowhere.

    Reporting None is what makes the client fall back to flying to the point at a sensible
    altitude instead of appearing to ignore the click.
    """
    assert to_bbox([45.9817468, 45.9817468, 7.6805573, 7.6805573]) is None


@pytest.mark.parametrize("raw", [None, [], [1, 2, 3], ["a", "b", "c", "d"], [200, 300, 0, 1]])
def test_unusable_bounding_boxes_are_dropped_rather_than_repaired(raw):
    assert to_bbox(raw) is None


# --------------------------------------------------------------------- normalisation


def test_every_fixture_record_normalises(search_results):
    assert len(search_results) == 5


def test_identity_uses_the_osm_reference_not_the_index_row(search_results):
    """place_id is an index row number and changes when the index is rebuilt.

    Using it as the stable identity would silently invalidate every saved reference to a place the
    moment the installation regenerates their extract.
    """
    assert search_results[0].id == "node/1786412546"
    assert search_results[3].id == "relation/1682982"


def test_context_drops_the_leading_name_so_two_results_can_be_told_apart(search_results):
    """The dropdown's second line exists only to disambiguate, so it must not repeat the first.

    Three of these five results are called some spelling of "Matterhorn". Showing the full
    display name under each one puts the word that is the same on every row at the start of every
    row, and the part that differs off the end of a 360px panel.
    """
    hut = search_results[0]
    assert hut.name == "Matterhorn"
    assert hut.display_name.startswith("Matterhorn,")
    assert not hut.context.startswith("Matterhorn")
    assert hut.context.startswith("Zermatt")


def test_arabic_name_is_carried_when_the_record_has_one(search_results):
    peak = search_results[2]
    assert peak.name_ar == "ماترهورن"
    assert peak.display_name_ar is not None


def test_latin_only_record_has_no_invented_arabic_name(search_results):
    """The first hit carries `names: {name: "Matterhorn"}` and nothing else.

    A transliteration produced here would look like data from the index and be wrong in a script
    most reviewers of this codebase cannot check.
    """
    assert search_results[0].name_ar is None


def test_cross_script_matches_are_flagged(search_results):
    assert search_results[3].cross_script is True
    assert search_results[0].cross_script is False


def test_label_is_the_index_tag_made_readable(search_results):
    assert search_results[0].label == "Alpine hut"
    assert search_results[3].label == "Admin level 8"


@pytest.mark.parametrize("kind,expected", [
    ("alpine_hut", "Alpine hut"), ("peak", "Peak"), (None, ""), ("", ""),
])
def test_humanise(kind, expected):
    assert humanise(kind) == expected


def test_a_record_without_coordinates_is_dropped_not_placed_at_zero():
    """Null Island is a real place on a map and a plausible-looking bug.

    Everything downstream of a place — a camera flight, a scenario waypoint — needs a real
    position, so a record that cannot supply one is removed rather than defaulted.
    """
    assert normalise({"name": "Nowhere", "osm_type": "node", "osm_id": 1}) is None
    assert normalise({"name": "Nowhere", "lat": None, "lon": None}) is None
    assert normalise_all([{"name": "Nowhere"}, load("geocoder_reverse_bern")]) != []


def test_out_of_range_coordinates_are_rejected():
    assert normalise({"lat": 91.0, "lon": 0.0, "name": "Impossible"}) is None
    assert normalise({"lat": 0.0, "lon": 181.0, "name": "Impossible"}) is None


# --------------------------------------------------------------------- reverse lookups


def test_reverse_response_parses_through_the_same_path_as_search():
    """One parser for both endpoints, so they cannot drift apart as the index evolves."""
    places = normalise_all(load("geocoder_reverse_bern"))
    assert len(places) == 1
    street = places[0]
    assert street.id == "way/25386101"
    assert street.label == "Residential"
    assert street.country_code == "ch"
    assert street.distance_m == pytest.approx(79.6)
    assert street.bbox == [7.4496421, 46.9489759, 7.4528459, 46.9497685]


def test_distance_is_absent_on_a_search_result(search_results):
    assert all(place.distance_m is None for place in search_results)
