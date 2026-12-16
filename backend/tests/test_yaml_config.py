"""Configuration layering.

Non-secret settings come from config/config.yaml (+ config.prod.yaml in production) and nothing
else; the environment supplies secrets only. A missing or broken file is survivable, but a
secret or an unknown key in YAML stops startup with the key named.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core import yaml_config
from app.core.config import ConfigError, Settings


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


# --------------------------------------------------------------------- flattening


def test_nested_sections_become_underscored_field_names():
    """Grouping under a heading is the whole reason to prefer a file to a list of variables."""
    assert yaml_config.flatten({"geocoder": {"url": "http://x", "limit": 5}}) == {
        "geocoder_url": "http://x",
        "geocoder_limit": 5,
    }


def test_keys_are_normalised_so_the_file_can_be_written_naturally():
    assert yaml_config.flatten({"Geocoder": {"country-codes": "ch"}}) == {
        "geocoder_country_codes": "ch",
    }


def test_a_document_that_is_not_a_mapping_contributes_nothing():
    assert yaml_config.flatten(["a", "b"]) == {}
    assert yaml_config.flatten(None) == {}


# --------------------------------------------------------------------- file layering


def test_production_overlay_replaces_only_the_keys_it_names(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "geocoder:\n  url: http://base:8080\n  limit: 8\n")
    write(tmp_path / "config.prod.yaml", "geocoder:\n  url: http://prod:8080\n")

    loaded = yaml_config.load(app_env="production")
    assert loaded["geocoder_url"] == "http://prod:8080"
    # Untouched by the overlay, so it keeps the base value rather than reverting to the default.
    assert loaded["geocoder_limit"] == 8


def test_the_overlay_is_ignored_outside_production(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "geocoder:\n  url: http://base:8080\n")
    write(tmp_path / "config.prod.yaml", "geocoder:\n  url: http://prod:8080\n")

    assert yaml_config.load(app_env="development")["geocoder_url"] == "http://base:8080"


@pytest.mark.parametrize("spelling", ["production", "prod", "PROD"])
def test_both_spellings_of_production_select_the_overlay(tmp_path, monkeypatch, spelling):
    """Older setups say "production"; the standard and compose say "prod"."""
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "geocoder:\n  url: http://base:8080\n")
    write(tmp_path / "config.prod.yaml", "geocoder:\n  url: http://prod:8080\n")

    assert yaml_config.load(app_env=spelling)["geocoder_url"] == "http://prod:8080"


def test_a_missing_directory_is_not_an_error(tmp_path, monkeypatch):
    """An air-gapped install that never creates config/ behaves exactly as it does today."""
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path / "absent")
    assert yaml_config.load(app_env="development") == {}


def test_a_malformed_file_is_survivable(tmp_path, monkeypatch):
    """Refusing to start over an optional file is a worse outcome than starting without it."""
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "geocoder:\n  url: [unclosed\n")
    assert yaml_config.load(app_env="development") == {}


def test_config_files_names_what_will_be_read(tmp_path, monkeypatch):
    """`/api/geocode/status` reports these, so "I set it and nothing happened" has an answer."""
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    assert [p.name for p in yaml_config.config_files(app_env="production")] == [
        "config.yaml", "config.prod.yaml",
    ]
    assert [p.name for p in yaml_config.config_files(app_env="development")] == ["config.yaml"]


# --------------------------------------------------------------------- precedence


def test_the_environment_does_not_override_the_file(tmp_path, monkeypatch):
    """Every non-secret key lives in exactly one place: a stray variable must not shadow YAML."""
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "geocoder:\n  url: http://from-file:8080\n")
    monkeypatch.setenv("GEOCODER_URL", "http://from-environment:8080")

    assert Settings(_env_file=None).geocoder_url == "http://from-file:8080"


def test_secrets_come_from_the_environment(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "database:\n  user: app\n")
    monkeypatch.setenv("POSTGRES_PASSWORD", "p@ss/word")

    url = Settings(_env_file=None).database_url
    assert url.startswith("postgresql+psycopg://app:")
    assert "p%40ss%2Fword@localhost:5432/geoworkstation" in url


def test_a_secret_in_yaml_is_rejected(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "database:\n  password: oops\n")
    with pytest.raises(ConfigError, match="database.password"):
        Settings(_env_file=None)


def test_an_unknown_key_is_rejected(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "geocoder:\n  ulr: http://typo:8080\n")
    with pytest.raises(ConfigError, match="geocoder_ulr"):
        Settings(_env_file=None)


def test_the_ai_section_is_not_flattened_into_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "ai:\n  default:\n    provider: ollama\n    model: m\n")
    assert "ai_default_model" not in yaml_config.load()
    assert yaml_config.ai_section() == {"default": {"provider": "ollama", "model": "m"}}


def test_the_file_beats_the_built_in_default(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    monkeypatch.delenv("GEOCODER_URL", raising=False)
    write(tmp_path / "config.yaml", "geocoder:\n  url: http://from-file:8080\n  limit: 3\n")

    settings = Settings(_env_file=None)
    assert settings.geocoder_url == "http://from-file:8080"
    assert settings.geocoder_limit == 3


def test_unrelated_settings_are_untouched_by_an_empty_file(tmp_path, monkeypatch):
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "# nothing here yet\n")
    from app.core.brand import brand
    assert Settings(_env_file=None).app_name == brand()["name"]


# --------------------------------------------------------------------- geocoder switches


@pytest.mark.parametrize("url,enabled,expected", [
    ("http://x:8080", True, True),
    ("http://x:8080", False, False),   # on file but switched off
    ("", True, False),                 # never installed
    ("   ", True, False),              # a blank line in the file is not an address
])
def test_geocoder_configured(url, enabled, expected):
    settings = Settings(_env_file=None, geocoder_url=url, geocoder_enabled=enabled)
    assert settings.geocoder_configured is expected


def test_country_codes_parse_into_a_clean_list():
    settings = Settings(_env_file=None, geocoder_country_codes=" CH , at ,, ")
    assert settings.geocoder_country_code_list == ["ch", "at"]


def test_the_local_layer_wins_and_stays_out_of_the_committed_files(tmp_path, monkeypatch):
    """config/local/ holds this installation's real hosts; the committed files keep placeholders.

    If the local layer stopped winning, an in-house install would silently fall back to the public
    defaults - an empty geocoder, localhost database - with nothing in the log saying why.
    """
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "geocoder:\n  url: ''\n  limit: 8\n")
    write(tmp_path / "config.prod.yaml", "geocoder:\n  limit: 5\n")
    write(tmp_path / "local" / "config.yaml", "geocoder:\n  url: http://inhouse:8080\n")
    loaded = yaml_config.load(app_env="production")
    assert loaded["geocoder_url"] == "http://inhouse:8080"
    assert loaded["geocoder_limit"] == 5
    assert [p.name for p in yaml_config.config_files(app_env="production")] == [
        "config.yaml", "config.prod.yaml", "config.yaml",
    ]


def test_another_app_env_reads_its_own_overlay(tmp_path, monkeypatch):
    """The quick start sets APP_ENV=quickstart to point the backend at its own database container."""
    monkeypatch.setattr(yaml_config, "CONFIG_DIR", tmp_path)
    write(tmp_path / "config.yaml", "database:\n  host: localhost\n")
    write(tmp_path / "config.quickstart.yaml", "database:\n  host: postgis\n")
    assert yaml_config.load(app_env="quickstart")["database_host"] == "postgis"
    assert yaml_config.load(app_env="development")["database_host"] == "localhost"
