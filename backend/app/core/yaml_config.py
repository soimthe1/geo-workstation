"""Reads config/config.yaml (and config.prod.yaml in production).

Every setting that is not a secret lives in these files; secrets (POSTGRES_PASSWORD,
CESIUM_ION_TOKEN, LLM_API_KEY) live only in .env / .env.prod. The two never overlap, and the
environment never overrides a value from YAML.

    config/config.yaml           every non-secret setting, committed
    config/config.prod.yaml      every key of config.yaml with its production value; merged over
                                 config.yaml when APP_ENV is "prod" (or "production")
    config/config.<env>.yaml     any other APP_ENV with such a file (e.g. config.quickstart.yaml)
    config/local/...             the same names again, this installation's values (git-ignored),
                                 merged last of all

The `ai:` section is handed to ai_providers as it is. Every other section is flattened into the
settings field names: `geocoder: {url: ...}` becomes `geocoder_url`.

A missing or unreadable file is logged and treated as empty, so a checkout without config/ still
starts with built-in defaults. A secret-looking key in YAML is an error (ConfigError), and so is
a key the settings model does not know (checked in app.core.config).
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any

import yaml

logger = logging.getLogger(__name__)

# app/core/yaml_config.py -> app/core -> app -> backend -> <repository root>.
# A source checkout resolves this to <repo>/config; the backend image (code at /app/app) to
# /config, which docker-compose.prod.yaml mounts read-only.
_REPO_ROOT = Path(__file__).resolve().parents[3]

CONFIG_DIR = _REPO_ROOT / "config"

#: APP_ENV values that select the production overlay.
PRODUCTION = {"production", "prod"}

# Words that mark a secret: such keys belong in .env / .env.prod, never in YAML.
# A key ending in _env names an environment variable (api_key_env: LLM_API_KEY) and is allowed.
_SECRET_WORDS = ("password", "secret", "token", "api_key")


class ConfigError(RuntimeError):
    pass


def flatten(section: Any, prefix: str = "") -> dict[str, Any]:
    """Turns nested YAML into the flat, underscored names the settings model uses.

        {"geocoder": {"url": "http://…"}}  ->  {"geocoder_url": "http://…"}
    """
    if not isinstance(section, dict):
        return {}
    flat: dict[str, Any] = {}
    for key, value in section.items():
        name = f"{prefix}{str(key).strip().lower().replace('-', '_')}"
        if isinstance(value, dict):
            flat.update(flatten(value, f"{name}_"))
        else:
            flat[name] = value
    return flat


def _merge(base: dict, overlay: dict) -> dict:
    out = dict(base)
    for key, value in overlay.items():
        out[key] = _merge(out[key], value) if isinstance(value, dict) and isinstance(out.get(key), dict) else value
    return out


def _reject_secrets(node: Any, path: str = "") -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            lowered = str(key).lower()
            if any(word in lowered for word in _SECRET_WORDS) and not lowered.endswith("_env"):
                raise ConfigError(f"{path}{key}: secrets belong in .env / .env.prod, not in config YAML")
            _reject_secrets(value, f"{path}{key}.")


def _read(path: Path) -> dict[str, Any]:
    """One YAML file as a nested dict. Absent, empty or unreadable all mean "nothing to add"."""
    if not path.is_file():
        return {}
    try:
        with path.open("r", encoding="utf-8") as handle:
            loaded = yaml.safe_load(handle)
    except (OSError, yaml.YAMLError) as exc:
        logger.warning("Ignoring %s: %s", path, exc)
        return {}
    return loaded if isinstance(loaded, dict) else {}


def is_production(app_env: str | None = None) -> bool:
    environment = app_env if app_env is not None else os.getenv("APP_ENV", "")
    return environment.strip().lower() in PRODUCTION


def config_files(app_env: str | None = None) -> list[Path]:
    """The files that will be read, in the order they are applied. Later files win.

    `/api/geocode/status` reports these, so "I set it and nothing happened" has an answer.
    """
    environment = (app_env if app_env is not None else os.getenv("APP_ENV", "")).strip().lower()
    # prod/production -> config.prod.yaml; any other APP_ENV (e.g. quickstart) -> config.<env>.yaml
    # when that file exists. Development reads config.yaml alone.
    overlay = "prod" if environment in PRODUCTION else environment
    names = ["config.yaml"] + ([f"config.{overlay}.yaml"] if overlay and overlay != "development" else [])
    # config/local/ is the installation's own layer (git-ignored): real hosts, companion apps.
    # Applied last so the committed files can stay neutral placeholders. Resolved from CONFIG_DIR at
    # call time, so a test that points CONFIG_DIR elsewhere never reads this machine's settings.
    # Only local files that exist are listed: /api/geocode/status shows this list, and naming files
    # that are not there would read as settings that were ignored.
    local = [CONFIG_DIR / "local" / name for name in names]
    # Last of all: what an operator saved in Settings > Connections (data/settings/runtime.yaml).
    return [CONFIG_DIR / name for name in names] + [path for path in local + [runtime_file()] if path.is_file()]


def runtime_file() -> Path:
    """Settings saved from the UI. Under data/ - a writable, persistent volume - never in config/,
    which production mounts read-only. Follows CONFIG_DIR so a test that moves it moves this too."""
    return CONFIG_DIR.parent / "data" / "settings" / "runtime.yaml"


def load_raw(app_env: str | None = None) -> dict[str, Any]:
    """The merged YAML document, nested, with secrets rejected."""
    data: dict[str, Any] = {}
    for path in config_files(app_env):
        data = _merge(data, _read(path))
    _reject_secrets(data)
    return data


def load(app_env: str | None = None) -> dict[str, Any]:
    """Every setting except the `ai:` section, flattened to settings field names."""
    data = load_raw(app_env)
    data.pop("ai", None)
    return flatten(data)


def ai_section(app_env: str | None = None) -> dict[str, Any]:
    """The `ai:` section, for ai_providers.configure()."""
    return load_raw(app_env).get("ai") or {}
