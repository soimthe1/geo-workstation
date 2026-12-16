"""Settings > Connections: the AI model server and the place index, set from the UI.

Saved to data/settings/runtime.yaml (merged over every config file) and, for an API key,
data/settings/secrets.json. Saving reloads the settings in place, so nothing needs a restart, and
the files survive one. Reset deletes them and the config files apply again.

There is no sign-in in this application: like Map sources, anybody who can open it can change
these. Run it on a trusted network.
"""
from __future__ import annotations

import json
import os
from typing import Literal

import httpx
import yaml
from fastapi import APIRouter, HTTPException, Response, status
from pydantic import BaseModel, Field, field_validator

from app.core import yaml_config
from app.core.config import UI_API_KEY_ENV, get_settings
from app.services import ai_providers, geocoder

router = APIRouter(prefix="/settings", tags=["settings"])


def _http_url(value: str) -> str:
    value = value.strip()
    if value and not value.startswith(("http://", "https://")):
        raise ValueError("must start with http:// or https://")
    return value.rstrip("/")


class AiConnection(BaseModel):
    provider: Literal["ollama", "openai"] = "ollama"
    enabled: bool = True
    base_url: str = Field(default="", max_length=500)
    model: str = Field(default="", max_length=200)
    #: None leaves the saved key alone, "" removes it.
    api_key: str | None = Field(default=None, max_length=500)

    _url = field_validator("base_url")(classmethod(lambda cls, v: _http_url(v)))


class GeocoderConnection(BaseModel):
    enabled: bool = True
    url: str = Field(default="", max_length=500)

    _url = field_validator("url")(classmethod(lambda cls, v: _http_url(v)))


class Connections(BaseModel):
    ai: AiConnection | None = None
    geocoder: GeocoderConnection | None = None


def _current() -> dict:
    s = get_settings()
    return {
        "ai": {"provider": s.llm_provider or "ollama", "enabled": s.llm_enabled, "base_url": s.llm_base_url,
               "model": s.llm_model, "has_api_key": bool(s.llm_api_key)},
        "geocoder": {"enabled": s.geocoder_enabled, "url": s.geocoder_url},
        "saved_in_ui": yaml_config.runtime_file().is_file(),
    }


def _reload() -> None:
    get_settings.cache_clear()
    geocoder.clear_cache()
    get_settings()


@router.get("/connections")
def read_connections():
    return _current()


@router.put("/connections")
def save_connections(body: Connections):
    path = yaml_config.runtime_file()
    secrets = path.with_name("secrets.json")
    saved = yaml.safe_load(path.read_text(encoding="utf-8")) if path.is_file() else {}
    saved = saved if isinstance(saved, dict) else {}
    if body.geocoder:
        saved["geocoder"] = {"url": body.geocoder.url, "enabled": body.geocoder.enabled}
    new_key = None
    if body.ai:
        ai = body.ai.model_dump(exclude={"api_key"})
        new_key = body.ai.api_key
        keep_key = new_key is None and os.environ.get(UI_API_KEY_ENV)
        if new_key or keep_key:
            ai["api_key_env"] = UI_API_KEY_ENV
        candidate = {**yaml_config.ai_section(), "default": ai}
        try:
            # Validate before writing: a profile the loader rejects would stop the next start.
            ai_providers.configure(candidate)
        except ai_providers.AIError as exc:
            _reload()
            raise HTTPException(422, str(exc)) from exc
        saved["ai"] = {"default": ai}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(saved, sort_keys=False), encoding="utf-8")
    if new_key is not None:
        if new_key:
            secrets.write_text(json.dumps({"llm_api_key": new_key}), encoding="utf-8")
            os.chmod(secrets, 0o600)
        else:
            secrets.unlink(missing_ok=True)
    _reload()
    return _current()


@router.delete("/connections", status_code=status.HTTP_204_NO_CONTENT)
def reset_connections():
    path = yaml_config.runtime_file()
    path.unlink(missing_ok=True)
    path.with_name("secrets.json").unlink(missing_ok=True)
    _reload()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/connections/test")
async def test_connections(body: Connections):
    """Tries the values in the form, before they are saved. Always 200: the answer is in `ok`."""
    if body.ai:
        return await _test_ai(body.ai)
    if body.geocoder:
        return await _test_geocoder(body.geocoder)
    raise HTTPException(422, "Send ai or geocoder to test.")


async def _test_ai(conn: AiConnection) -> dict:
    if not conn.base_url or not conn.model:
        return {"ok": False, "detail": "Enter the server address and the model name."}
    key = conn.api_key if conn.api_key is not None else get_settings().llm_api_key
    probe = f"{conn.base_url}/api/tags" if conn.provider == "ollama" else f"{conn.base_url}/models"
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            response = await client.get(probe, headers={"Authorization": f"Bearer {key}"} if key else {})
            response.raise_for_status()
            body = response.json()
    except Exception as exc:  # noqa: BLE001 - every failure is an answer for the operator
        return {"ok": False, "detail": f"Could not reach {probe}: {str(exc).splitlines()[0][:200] if str(exc) else type(exc).__name__}"}
    models = [m.get("name") for m in body.get("models", [])] if conn.provider == "ollama" \
        else [m.get("id") for m in body.get("data", [])]
    found = conn.model in models
    return {"ok": found, "models": models[:100],
            "detail": f"Reached the server ({len(models)} models). "
                      + ("The model is available." if found else f"Model '{conn.model}' is not on it.")}


async def _test_geocoder(conn: GeocoderConnection) -> dict:
    if not conn.url:
        return {"ok": False, "detail": "Enter the place index address."}
    trial = get_settings().model_copy(update={"geocoder_url": conn.url, "geocoder_enabled": True})
    geocoder.clear_cache()
    results, detail = await geocoder.search(trial, "a", limit=1)
    if detail:
        return {"ok": False, "detail": detail}
    return {"ok": True, "detail": "The place index answered" + (f": e.g. {results[0].display_name}." if results else ".")}
