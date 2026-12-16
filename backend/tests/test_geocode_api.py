"""The place-search endpoints, and how they behave when there is nothing to search.

The point of most of these is the *degraded* path. Search is called on every burst of typing, so
a control that throws while someone is mid-word is worse than one that says "unavailable" quietly
underneath itself — and an installation with no geocoder at all has not failed at all, it is just
an installation without one, which is how this application ran for its entire life.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import geocode as route
from app.core.config import Settings
from app.services import geocoder

FIXTURES = Path(__file__).parent / "fixtures"


def fixture():
    return json.loads((FIXTURES / "geocoder_matterhorn.json").read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def _clean_cache():
    geocoder.clear_cache()
    yield
    geocoder.clear_cache()


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(route.router, prefix="/api")
    return TestClient(app)


def configure(monkeypatch, **overrides):
    """Points the routes at a settings object built for one test.

    `get_settings` is lru_cached for the life of the process, so it is replaced rather than having
    its cache cleared — a test that mutated the real cache would leak into every test after it.
    """
    settings = Settings(_env_file=None, **overrides)
    monkeypatch.setattr(route, "get_settings", lambda: settings)
    return settings


def respond_with(monkeypatch, payload, error=None):
    async def fake_get(settings, path, params):
        return payload, error
    monkeypatch.setattr(geocoder, "_get", fake_get)


# --------------------------------------------------------------------- configured and working


def test_search_returns_normalised_places(client, monkeypatch):
    configure(monkeypatch, geocoder_url="http://index:8080")
    respond_with(monkeypatch, fixture())

    body = client.get("/api/geocode/search", params={"q": "matterhorn"}).json()

    assert body["configured"] is True
    assert body["detail"] is None
    assert len(body["results"]) == 5
    assert body["results"][0]["name"] == "Matterhorn"
    # The axis reorder happens once, on the server. A client that received the raw Nominatim order
    # would fly its camera to the wrong hemisphere with nothing to indicate why.
    assert body["results"][1]["bbox"] == [7.744646, 46.0175993, 7.7454512, 46.0182658]


def test_reverse_returns_a_list_of_zero_or_one(client, monkeypatch):
    configure(monkeypatch, geocoder_url="http://index:8080")
    respond_with(monkeypatch, json.loads(
        (FIXTURES / "geocoder_reverse_bern.json").read_text(encoding="utf-8")))

    body = client.get("/api/geocode/reverse", params={"lat": 46.9497, "lon": 7.4505}).json()

    # One result shape for both endpoints, so the client has one code path.
    assert len(body["results"]) == 1
    assert body["results"][0]["distance_m"] == pytest.approx(79.6)


def test_nothing_named_there_is_not_an_error(client, monkeypatch):
    """Most of the world's surface has no name on it, and over a glacier that is the answer."""
    configure(monkeypatch, geocoder_url="http://index:8080")
    respond_with(monkeypatch, [])

    body = client.get("/api/geocode/reverse", params={"lat": 46.5, "lon": 8.05}).json()

    assert body["results"] == []
    assert body["detail"] is None


def test_an_empty_query_asks_the_index_nothing(client, monkeypatch):
    configure(monkeypatch, geocoder_url="http://index:8080")

    calls = []

    async def record(settings, path, params):
        calls.append(params)
        return [], None

    monkeypatch.setattr(geocoder, "_get", record)
    body = client.get("/api/geocode/search", params={"q": "   "}).json()

    assert calls == []
    assert body["results"] == []


# --------------------------------------------------------------------- degraded paths


def test_no_geocoder_reports_not_configured_rather_than_failing(client, monkeypatch):
    """The whole place section hides itself on this. Nothing has gone wrong."""
    configure(monkeypatch, geocoder_url="")

    response = client.get("/api/geocode/search", params={"q": "matterhorn"})

    assert response.status_code == 200
    body = response.json()
    assert body["configured"] is False
    assert body["results"] == []
    # The message names the file to edit, because "not configured" without that is a dead end.
    assert "config/config.yaml" in body["detail"]


def test_a_geocoder_switched_off_says_so_differently(client, monkeypatch):
    configure(monkeypatch, geocoder_url="http://index:8080", geocoder_enabled=False)

    body = client.get("/api/geocode/search", params={"q": "x"}).json()

    assert body["configured"] is False
    assert "switched off" in body["detail"]


def test_an_unreachable_index_answers_200_with_an_explanation(client, monkeypatch):
    """A search box that throws mid-word is worse than one that explains itself quietly."""
    configure(monkeypatch, geocoder_url="http://index:8080")
    respond_with(monkeypatch, None, error="Cannot reach the place index at http://index:8080")

    response = client.get("/api/geocode/search", params={"q": "matterhorn"})

    assert response.status_code == 200
    body = response.json()
    assert body["configured"] is True
    assert body["results"] == []
    assert "Cannot reach" in body["detail"]


def test_reverse_degrades_the_same_way(client, monkeypatch):
    configure(monkeypatch, geocoder_url="http://index:8080")
    respond_with(monkeypatch, None, error="timed out")

    body = client.get("/api/geocode/reverse", params={"lat": 46.0, "lon": 8.0}).json()

    assert body["results"] == []
    assert body["detail"] == "timed out"


def test_a_malformed_response_yields_no_results_rather_than_an_exception(client, monkeypatch):
    # An index that has been upgraded, or a proxy that returned an error page as JSON.
    configure(monkeypatch, geocoder_url="http://index:8080")
    respond_with(monkeypatch, {"unexpected": "shape"})

    body = client.get("/api/geocode/search", params={"q": "x"}).json()

    assert body["results"] == []
    assert body["detail"] is None


# --------------------------------------------------------------------- status


def test_status_names_the_files_it_read(client, monkeypatch):
    """With both a config/ directory and a .env, "I set it and nothing happened" needs an answer."""
    configure(monkeypatch, geocoder_url="")

    body = client.get("/api/geocode/status").json()

    assert body["configured"] is False
    assert any(name.endswith("config.yaml") for name in body["config_files"])


def test_status_probes_the_real_service(client, monkeypatch):
    configure(monkeypatch, geocoder_url="http://index:8080", geocoder_country_codes="ch,at")
    respond_with(monkeypatch, fixture())

    body = client.get("/api/geocode/status").json()

    assert body["reachable"] is True
    assert body["country_codes"] == ["ch", "at"]
    # One real record, so an integrator can confirm the index's shape without leaving the app.
    assert body["sample"]["name"] == "Matterhorn"


def test_status_reports_an_unreachable_service_honestly(client, monkeypatch):
    configure(monkeypatch, geocoder_url="http://index:8080")
    respond_with(monkeypatch, None, error="connection refused")

    body = client.get("/api/geocode/status").json()

    assert body["configured"] is True
    assert body["reachable"] is False
    assert body["detail"] == "connection refused"
