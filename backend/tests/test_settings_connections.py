"""Settings > Connections: values typed in the UI must work at once, survive a restart, and never
put a secret where the YAML loader (or git) would see it."""
from __future__ import annotations

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import settings as route
from app.core import yaml_config
from app.core.config import UI_API_KEY_ENV, get_settings


@pytest.fixture
def client(tmp_path, monkeypatch):
    # A private config folder: the real config/ and data/settings/ of this machine are never read.
    (tmp_path / "config").mkdir()
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path / "config")
    monkeypatch.delenv(UI_API_KEY_ENV, raising=False)
    get_settings.cache_clear()
    app = FastAPI()
    app.include_router(route.router, prefix="/api")
    yield TestClient(app)
    get_settings.cache_clear()


def test_a_saved_place_index_applies_at_once_and_reset_brings_the_files_back(client, tmp_path):
    saved = client.put("/api/settings/connections", json={"geocoder": {"url": "http://places.example.org:8080/"}})
    assert saved.status_code == 200
    # No restart: the very next read of the settings has it.
    assert get_settings().geocoder_url == "http://places.example.org:8080"
    assert (tmp_path / "data" / "settings" / "runtime.yaml").is_file()

    assert client.delete("/api/settings/connections").status_code == 204
    assert get_settings().geocoder_url == ""


def test_an_api_key_is_kept_out_of_the_yaml(client, tmp_path):
    body = {"ai": {"provider": "openai", "base_url": "https://llm.example.org/v1", "model": "m", "api_key": "k-123"}}
    assert client.put("/api/settings/connections", json=body).status_code == 200
    folder = tmp_path / "data" / "settings"
    assert "k-123" not in (folder / "runtime.yaml").read_text(encoding="utf-8")
    assert json.loads((folder / "secrets.json").read_text(encoding="utf-8")) == {"llm_api_key": "k-123"}
    current = client.get("/api/settings/connections").json()["ai"]
    assert current["has_api_key"] and "api_key" not in current
    assert get_settings().llm_api_key == "k-123"


def test_a_profile_that_would_stop_the_next_start_is_refused(client, tmp_path):
    # Enabled with no model: the loader rejects this at startup, so it must never be written.
    response = client.put("/api/settings/connections", json={"ai": {"base_url": "http://x:11434", "model": ""}})
    assert response.status_code == 422
    assert not (tmp_path / "data" / "settings" / "runtime.yaml").exists()


def test_only_http_addresses_are_accepted(client):
    assert client.put("/api/settings/connections", json={"geocoder": {"url": "file:///etc/passwd"}}).status_code == 422


def test_testing_an_empty_form_explains_instead_of_failing(client):
    answer = client.post("/api/settings/connections/test", json={"geocoder": {"url": ""}}).json()
    assert answer["ok"] is False and "address" in answer["detail"]
