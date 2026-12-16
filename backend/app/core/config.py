"""Application settings.

Two sources, never overlapping:

  config/config.yaml        every setting that is not a secret (see app.core.yaml_config);
  config/config.prod.yaml   every key of config.yaml with its production value, applied when
                            APP_ENV=prod (set by docker-compose.prod.yaml)
  environment               secrets only: POSTGRES_PASSWORD, CESIUM_ION_TOKEN, and LLM_API_KEY
                            when an ai: profile names it with api_key_env. Development reads them
                            from the repository-root .env; production passes .env.prod through
                            compose `env_file:`. APP_ENV, the environment selector, is read here too.

The environment never overrides YAML: a non-secret variable left in .env is ignored. Unknown
keys and secret-looking keys in YAML stop startup with ConfigError naming the key.
"""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, PydanticBaseSettingsSource, SettingsConfigDict
from sqlalchemy.engine import URL

from app.core import yaml_config
from app.core.brand import brand
from app.core.yaml_config import ConfigError
from app.services import ai_providers

# app/core/config.py -> app/core -> app -> backend -> <repository root>
_REPO_ROOT = Path(__file__).resolve().parents[3]

# Uploaded and bundled GLB assets.
#
# The same expression resolves correctly in both supported layouts:
#   - source checkout: <repo>/data/models  (Windows, macOS, Linux development)
#   - backend image:   /data/models        (code lives at /app/app/..., so parents[3] is "/")
DEFAULT_MODEL_STORAGE_DIR = _REPO_ROOT / "data" / "models"

# Imported geodata (transfer bundles): intake/, imports/, store/, layers/. Same resolution as the
# model directory: <repo>/data/geodata in a checkout, /data/geodata in the images.
GEODATA_DIR = _REPO_ROOT / "data" / "geodata"
# World terrain + Blue Marble built by `dev.ps1 geodata-bundled` (not in git; a volume in production).
BUNDLED_DIR = _REPO_ROOT / "data" / "bundled"

#: Fields read from the environment. Everything else comes from YAML only.
ENV_FIELDS = frozenset({"app_env", "postgres_password", "cesium_ion_token"})

__all__ = ["ConfigError", "Settings", "get_settings", "DEFAULT_MODEL_STORAGE_DIR"]


class _YamlSource(PydanticBaseSettingsSource):
    """config/config.yaml (+ config.prod.yaml), flattened to field names, unknown keys rejected."""

    def get_field_value(self, field, field_name):  # pragma: no cover - the dict form is used
        return None, field_name, False

    def __call__(self) -> dict:
        values = yaml_config.load()
        allowed = set(self.settings_cls.model_fields) - ENV_FIELDS
        unknown = sorted(set(values) - allowed)
        if unknown:
            raise ConfigError(f"config.yaml: unknown keys {unknown}")
        return values


class _EnvOnly(PydanticBaseSettingsSource):
    """Wraps an environment source so it can only supply the fields in ENV_FIELDS."""

    def __init__(self, settings_cls, inner: PydanticBaseSettingsSource):
        super().__init__(settings_cls)
        self.inner = inner

    def get_field_value(self, field, field_name):  # pragma: no cover - the dict form is used
        return None, field_name, False

    def __call__(self) -> dict:
        return {key: value for key, value in self.inner().items() if key in ENV_FIELDS}


class Settings(BaseSettings):
    # Anchored to the repository, not to the working directory. Only secrets are read from it.
    model_config = SettingsConfigDict(env_file=str(_REPO_ROOT / ".env"), extra="ignore")

    # ------------------------------------------------------------------ environment
    app_env: str = "development"
    # No default: a password that works out of the box is a password every installation shares.
    # POSTGRES_PASSWORD, or POSTGRES_PASSWORD_FILE naming a file that holds it (Docker secrets, the
    # quick start's generated password).
    postgres_password: str = ""
    cesium_ion_token: str = ""

    # ------------------------------------------------------------------ config.yaml
    #: Shown as the API title. Defaults to the brand (branding/README.md); config.yaml may override.
    app_name: str = Field(default_factory=lambda: brand()["name"])
    api_prefix: str = "/api"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    database_host: str = "localhost"
    database_port: int = 5432
    database_name: str = "geoworkstation"
    database_user: str = "geoworkstation"

    map_mode: str = "internet"
    default_imagery_provider: str = "osm"
    default_terrain_provider: str = "ellipsoid"
    osm_url: str = "https://tile.openstreetmap.org/"
    local_wms_url: str = ""
    local_wmts_url: str = ""
    local_tms_url: str = ""
    local_terrain_url: str = ""
    local_3d_tiles_url: str = ""
    model_base_url: str = "/models"
    #: Filesystem directory backing the /assets/models static mount.
    model_storage_dir: Path = DEFAULT_MODEL_STORAGE_DIR

    #: Companion applications shown as header links: [{name, url, title?}]. The url may carry
    #: {lat} {lon} {height} {heading}, filled from the view at click time, so a new app or a new
    #: launch contract is a config edit rather than a workstation release.
    ui_apps: list[dict] = []
    #: Handling marking shown in the status strip, e.g. UNCLASSIFIED. Empty shows none.
    ui_classification: str = ""

    # ------------------------------------------------------------------ geocoder
    #
    # The place-name index runs as its own service on the installation's network. It is reached
    # from the backend rather than the browser: the address stays editable without a frontend
    # rebuild, and the browser only ever talks to its own origin (no CORS on a service nobody
    # wants to reconfigure).
    #
    #: Base URL of the geocoder, e.g. http://192.0.2.10:8080. Empty means "not installed here", and
    #: every place-search control hides itself rather than failing.
    geocoder_url: str = ""
    #: Lets an installation that has a geocoder configured turn it off without losing the address.
    geocoder_enabled: bool = True
    #: ISO country codes to bias results towards, e.g. "ch,at". Empty searches everywhere indexed.
    geocoder_country_codes: str = ""
    #: Suggestions shown as the operator types. Small on purpose: a dropdown is scanned, not read.
    geocoder_limit: int = Field(default=8, ge=1, le=50)
    #: A local index answers in well under a second. A longer wait means it is down, and saying so
    #: quickly is more useful than a search box that appears to hang.
    geocoder_timeout_seconds: float = Field(default=6.0, ge=0.5, le=60)

    # ------------------------------------------------------------------ geodata
    #
    # Read by the backend (publish, status) and by the separate processor image (processor/), which
    # verifies transfer bundles and builds the terrain and building layers. See docs/GEODATA.md.
    #
    #: URL prefix the browser fetches published layers from. nginx serves it from data/geodata/layers
    #: in production; point it at an object store or another static server without a code change.
    geodata_public_base_url: str = "/geodata"
    #: File in config/ holding the aggregator's Ed25519 public keys (no certificates).
    geodata_trust_store: str = "geodata-trust-store.json"
    geodata_max_bundle_gb: float = Field(default=50, gt=0)
    #: Deepest terrain level built. 13 is ~43 m between samples, about what a 30 m DEM supports.
    geodata_terrain_max_level: int = Field(default=13, ge=6, le=16)
    #: Buildings with no height data: "nominal" (a flagged block) or "skip".
    geodata_buildings_unknown_height: str = "nominal"
    geodata_buildings_nominal_height_m: float = Field(default=3.0, ge=0)
    #: Size of one building tile (b3dm), in degrees. 0.01 is about 1 km.
    geodata_buildings_cell_degrees: float = Field(default=0.01, gt=0, le=1)
    #: World terrain + imagery delivered with the installation as the data/bundled folder (a volume,
    #: like data/models), so a fresh air-gapped install has a globe before any bundle arrives.
    #: URL prefix it is served at (nginx in production, the backend in development).
    geodata_bundled_base_url: str = "/bundled"
    #: Seed Base-maps rows for the bundled world terrain / Blue Marble imagery (on/off rows; a row
    #: deleted in the panel comes back at the next start while this is true).
    geodata_bundled_world_terrain: bool = True
    geodata_bundled_blue_marble: bool = True

    enable_wms: bool = True
    enable_wfs: bool = True
    enable_wmts: bool = True
    enable_tms: bool = True
    enable_arcgis: bool = True
    seed_demo: bool = True

    request_timeout_seconds: float = Field(default=20.0, ge=1, le=120)

    @classmethod
    def settings_customise_sources(
        cls,
        settings_cls: type[BaseSettings],
        init_settings: PydanticBaseSettingsSource,
        env_settings: PydanticBaseSettingsSource,
        dotenv_settings: PydanticBaseSettingsSource,
        file_secret_settings: PydanticBaseSettingsSource,
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        """Explicit arguments (tests), then YAML, then the environment for ENV_FIELDS only.

        YAML and the environment supply disjoint fields, so their order does not matter.
        """
        return (
            init_settings,
            _YamlSource(settings_cls),
            _EnvOnly(settings_cls, env_settings),
            _EnvOnly(settings_cls, dotenv_settings),
        )

    @property
    def is_production(self) -> bool:
        return yaml_config.is_production(self.app_env)

    @property
    def database_password(self) -> str:
        if self.postgres_password:
            return self.postgres_password
        path = os.environ.get("POSTGRES_PASSWORD_FILE", "")
        return Path(path).read_text(encoding="utf-8").strip() if path and Path(path).is_file() else ""

    @property
    def database_url(self) -> str:
        return URL.create(
            "postgresql+psycopg",
            username=self.database_user,
            password=self.database_password,
            host=self.database_host,
            port=self.database_port,
            database=self.database_name,
        ).render_as_string(hide_password=False)

    # ------------------------------------------------------------------ AI (ai.default profile)
    @property
    def llm_enabled(self) -> bool:
        return ai_providers.enabled("default")

    def _llm(self, key: str) -> str:
        try:
            return ai_providers.profile("default")[key]
        except ai_providers.AIError:
            return ""

    @property
    def llm_provider(self) -> str:
        return self._llm("provider")

    @property
    def llm_base_url(self) -> str:
        return self._llm("base_url")

    @property
    def llm_model(self) -> str:
        return self._llm("model")

    @property
    def llm_api_key(self) -> str:
        return self._llm("api_key")

    @property
    def geocoder_configured(self) -> bool:
        """Whether place search can be attempted at all.

        An address with the feature switched off, and no address at all, are the same thing to
        every caller — but they are different things to say to an operator, which is why
        /api/geocode/status reports them separately.
        """
        return self.geocoder_enabled and bool(self.geocoder_url.strip())

    @property
    def geocoder_country_code_list(self) -> list[str]:
        return [code.strip().lower() for code in self.geocoder_country_codes.split(",") if code.strip()]

    @property
    def cors_origin_list(self) -> list[str]:
        return [value.strip() for value in self.cors_origins.split(",") if value.strip()]

    @property
    def cors_origin_regex(self) -> str | None:
        """Additional origins accepted outside production.

        The workstation is routinely opened from another machine on the LAN — a remote desktop
        session renders WebGL slowly, so people point a local browser at the host instead. Listing
        every possible address in cors_origins is impractical, so during development any localhost
        or private-range origin is accepted on any port. Production keeps the explicit list only.

        Note that the dev server also proxies /api and /ws, so in the normal case requests are
        same-origin and never reach this check at all.
        """
        if self.is_production:
            return None
        return (
            r"^https?://("
            r"localhost|127\.0\.0\.1|\[::1\]"
            r"|10\.\d{1,3}\.\d{1,3}\.\d{1,3}"
            r"|192\.168\.\d{1,3}\.\d{1,3}"
            r"|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}"
            r"|[A-Za-z0-9][A-Za-z0-9-]*"          # bare hostnames such as CIT-HQM-NET-111
            r")(:\d+)?$"
        )

    def ensure_model_storage_dir(self) -> Path:
        """Returns the model asset directory, creating it if possible.

        Falls back to the packaged data directory when the configured location cannot be created
        (a read-only mount, for example) so that application start-up never fails over storage.
        """
        try:
            self.model_storage_dir.mkdir(parents=True, exist_ok=True)
            return self.model_storage_dir
        except OSError:
            DEFAULT_MODEL_STORAGE_DIR.mkdir(parents=True, exist_ok=True)
            return DEFAULT_MODEL_STORAGE_DIR


def _load_dotenv_into_environ(path: Path = _REPO_ROOT / ".env") -> None:
    """Exposes the development .env to os.environ, never overriding a variable already set.

    Settings reads POSTGRES_PASSWORD / CESIUM_ION_TOKEN from .env on its own, but an ai: profile's
    api_key_env (e.g. LLM_API_KEY) is looked up in os.environ. Production has no .env file; compose
    env_file sets the variables instead.
    """
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key:
            os.environ.setdefault(key, value)


#: Environment variable that carries an API key saved from Settings > Connections.
UI_API_KEY_ENV = "GW_UI_LLM_API_KEY"


def _load_ui_secret() -> None:
    """The API key typed into the UI lives beside runtime.yaml in secrets.json (owner-only), never in
    YAML: the YAML loader refuses secrets, and runtime.yaml only names the variable."""
    path = yaml_config.runtime_file().with_name("secrets.json")
    try:
        key = json.loads(path.read_text(encoding="utf-8")).get("llm_api_key", "") if path.is_file() else ""
    except (OSError, ValueError):
        key = ""
    if key:
        os.environ[UI_API_KEY_ENV] = key
    else:
        os.environ.pop(UI_API_KEY_ENV, None)


@lru_cache
def get_settings() -> Settings:
    _load_dotenv_into_environ()
    _load_ui_secret()
    settings = Settings()
    # base_dir is the folder holding config/, so ComfyUI workflows resolve to config/comfyui/.
    ai_providers.configure(yaml_config.ai_section(), base_dir=yaml_config.CONFIG_DIR.parent)
    return settings
