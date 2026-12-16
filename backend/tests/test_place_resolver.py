"""Looking a place name up, and being honest about what was found.

The rule this codebase has always held is "never guess a coordinate for a place name". A local
index does not relax that rule, it satisfies it: a position now comes from a record, and the
record is reported so a human can disagree with it. These tests hold the line between the two —
a lookup that succeeds must say what it matched, and a lookup that is not available must leave
the scenario exactly as it was.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

import pytest

from app.core.config import Settings
from app.schemas.scenario import ScenarioSchema
from app.services import geocoder, place_resolver
from app.services.place_resolver import resolve_places

FIXTURES = Path(__file__).parent / "fixtures"
START = datetime(2026, 8, 6, 6, 0, tzinfo=timezone.utc)


def load_fixture():
    return json.loads((FIXTURES / "geocoder_matterhorn.json").read_text(encoding="utf-8"))


def scenario_naming(*places: str) -> ScenarioSchema:
    """A one-entity plan that starts on a known coordinate and moves to each named place."""
    return ScenarioSchema.model_validate({
        "name": "Resolution test",
        "start_time": START,
        "end_time": START.replace(hour=9),
        "entities": [{
            "id": "alpha", "name": "ALPHA",
            "tasks": [
                {"type": "start_at", "at": {"longitude": 7.45, "latitude": 46.95}, "time": START},
                *[{"type": "move_to", "to": {"place": place}, "speed_kph": 60} for place in places],
            ],
        }],
    })


def configured() -> Settings:
    return Settings(_env_file=None, geocoder_url="http://index:8080", geocoder_enabled=True)


@pytest.fixture(autouse=True)
def _clean_cache():
    geocoder.clear_cache()
    yield
    geocoder.clear_cache()


@pytest.fixture
def index(monkeypatch):
    """Stands in for the place index, recording what it was asked.

    Patched at the transport boundary rather than at `geocoder.search`, so the normalisation,
    caching and de-duplication under test are the real ones.
    """
    calls: list[dict] = []

    async def fake_get(settings, path, params):
        calls.append({"path": path, **params})
        return load_fixture(), None

    monkeypatch.setattr(geocoder, "_get", fake_get)
    return calls


# --------------------------------------------------------------------- the happy path


@pytest.mark.asyncio
async def test_a_named_place_gets_the_index_top_hit(index):
    resolved, notes = await resolve_places(scenario_naming("Matterhorn"), configured())

    point = resolved.entities[0].tasks[1].to
    assert point.resolved
    assert point.latitude == pytest.approx(45.9817468)
    assert point.longitude == pytest.approx(7.6805573)
    # The name survives the substitution: the panel still shows what the operator wrote.
    assert point.place == "Matterhorn"

    resolutions = [n for n in notes if n.code == "place_resolved"]
    assert len(resolutions) == 1


@pytest.mark.asyncio
async def test_the_resolution_note_names_what_was_matched(index):
    """An index asked for a mountain will happily return a hotel of the same name.

    No heuristic here prefers the more mountainous-looking result, because a heuristic that is
    right nine times in ten is exactly the thing that puts an entity in the wrong canton on the
    tenth. Instead the match is stated in full, so an operator reading the panel can see at a
    glance that "Matterhorn" resolved to an alpine hut and fix it.
    """
    _, notes = await resolve_places(scenario_naming("Matterhorn"), configured())
    message = next(n for n in notes if n.code == "place_resolved").message

    assert "Matterhorn" in message
    assert "Alpine hut" in message
    assert "45.9817" in message and "7.6806" in message


@pytest.mark.asyncio
async def test_alternatives_with_comparable_scores_raise_an_ambiguity_warning(index):
    """The fixture's top two hits score 39.7 and 33.2 — genuinely a coin toss."""
    _, notes = await resolve_places(scenario_naming("Matterhorn"), configured())
    warnings = [n for n in notes if n.code == "place_ambiguous"]

    assert len(warnings) == 1
    assert "Hotel Matterhorn Focus" in warnings[0].message


@pytest.mark.asyncio
async def test_each_distinct_name_is_looked_up_once(index):
    """A patrol between four places named twice each is four requests, not eight."""
    await resolve_places(scenario_naming("Matterhorn", "Matterhorn", "Zermatt"), configured())
    assert [call["q"] for call in index] == ["Matterhorn", "Zermatt"]


@pytest.mark.asyncio
async def test_the_caller_s_scenario_is_not_mutated(index):
    """The argument is the request payload; a validator that edits its input hides later faults."""
    original = scenario_naming("Matterhorn")
    resolved, _ = await resolve_places(original, configured())

    assert original.entities[0].tasks[1].to.resolved is False
    assert resolved.entities[0].tasks[1].to.resolved is True


@pytest.mark.asyncio
async def test_points_that_already_have_coordinates_are_left_alone(index):
    """A place clicked on the map outranks anything an index would say about its name."""
    scenario = ScenarioSchema.model_validate({
        "name": "Explicit", "start_time": START, "end_time": START.replace(hour=9),
        "entities": [{
            "id": "a", "name": "ALPHA",
            "tasks": [
                {"type": "start_at", "at": {"longitude": 7.45, "latitude": 46.95}},
                {"type": "move_to",
                 "to": {"longitude": 8.0, "latitude": 46.0, "place": "Matterhorn"},
                 "speed_kph": 60},
            ],
        }],
    })
    resolved, notes = await resolve_places(scenario, configured())

    assert index == []
    assert resolved.entities[0].tasks[1].to.longitude == 8.0
    assert notes == []


# --------------------------------------------------------------------- degraded paths


@pytest.mark.asyncio
async def test_without_a_geocoder_nothing_changes_and_nothing_is_said(index):
    """The behaviour this application had for its whole life, preserved exactly.

    Silence is deliberate: the compiler is about to report every unresolved name with a sentence
    telling the operator what to do, and "there is no geocoder" repeated per scenario on an
    installation that never had one is noise.
    """
    absent = Settings(_env_file=None, geocoder_url="")
    resolved, notes = await resolve_places(scenario_naming("Matterhorn"), absent)

    assert index == []
    assert notes == []
    assert resolved.entities[0].tasks[1].to.resolved is False


@pytest.mark.asyncio
async def test_an_unreachable_index_is_reported_once_not_once_per_name(monkeypatch):
    """An index that is down is down for every name; ten copies bury the notes that matter."""
    async def failing(settings, path, params):
        return None, "Cannot reach the place index at http://index:8080: connection refused"

    monkeypatch.setattr(geocoder, "_get", failing)
    _, notes = await resolve_places(
        scenario_naming("Matterhorn", "Zermatt", "Saas-Fee"), configured(),
    )

    unreachable = [n for n in notes if n.code == "geocoder_unreachable"]
    assert len(unreachable) == 1


@pytest.mark.asyncio
async def test_a_name_the_index_does_not_know_stays_unresolved(monkeypatch):
    """No fallback, no nearest guess. An unknown name goes back to the operator as a question."""
    async def empty(settings, path, params):
        return [], None

    monkeypatch.setattr(geocoder, "_get", empty)
    resolved, notes = await resolve_places(scenario_naming("Somewhere Invented"), configured())

    assert resolved.entities[0].tasks[1].to.resolved is False
    assert [n for n in notes if n.code == "place_resolved"] == []


@pytest.mark.asyncio
async def test_a_plan_naming_too_many_places_stops_rather_than_flooding_the_index(index):
    names = [f"Place {n}" for n in range(place_resolver.MAX_LOOKUPS + 5)]
    _, notes = await resolve_places(scenario_naming(*names), configured())

    assert len(index) == place_resolver.MAX_LOOKUPS
    assert any(n.code == "too_many_places" for n in notes)
