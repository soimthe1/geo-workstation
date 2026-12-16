"""Where things are, and the `geodata:` section of the workstation's own config/config.yaml.

The processor is a separate image but not a separate installation: it reads the same config
files as the backend, so an operator edits one place. Paths follow the backend's convention -
code at /app/geoimport in the image resolves the repository root to "/", giving /config and
/data/geodata (both mounted by docker-compose.prod.yaml); a source checkout resolves to the repo.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
CONFIG_DIR = REPO_ROOT / "config"
GEODATA_ROOT = REPO_ROOT / "data" / "geodata"
CONTRACT_SCHEMA = Path(__file__).resolve().parent / "geodata-bundle-v1.schema.json"
# Baked into the image at build time (Dockerfile); downloaded by `dev.ps1 geodata-setup` in development.
GEOID_GRID = Path(os.environ.get("GEOID_GRID", Path(__file__).resolve().parents[1] / "grids" / "us_nga_egm08_25.tif"))
PROCESSING_VERSION = "geoimport 1.0.0"

DEFAULTS = {
    "public_base_url": "/geodata",
    "trust_store": "geodata-trust-store.json",
    "max_bundle_gb": 50.0,
    "terrain_max_level": 13,
    "buildings_unknown_height": "nominal",
    "buildings_nominal_height_m": 3.0,
    "buildings_cell_degrees": 0.01,
    # read by the backend only (bundled world terrain / imagery rows); accepted here so one
    # geodata: section serves both programs
    "bundled_base_url": "/bundled",
    "bundled_world_terrain": True,
    "bundled_blue_marble": True,
}


@dataclass
class Settings:
    public_base_url: str
    trust_store: Path
    max_bundle_gb: float
    terrain_max_level: int
    buildings_unknown_height: str
    buildings_nominal_height_m: float
    buildings_cell_degrees: float
    production: bool
    root: Path = GEODATA_ROOT

    @property
    def intake(self) -> Path: return self.root / "intake"
    @property
    def imports(self) -> Path: return self.root / "imports"
    @property
    def store(self) -> Path: return self.root / "store"
    @property
    def layers(self) -> Path: return self.root / "layers"


def load(root: Path | None = None) -> Settings:
    production = os.environ.get("APP_ENV", "").strip().lower() in ("prod", "production")
    data: dict = {}
    for name in ["config.yaml"] + (["config.prod.yaml"] if production else []):
        path = CONFIG_DIR / name
        if path.is_file():
            section = (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("geodata") or {}
            data.update(section)
    unknown = sorted(set(data) - set(DEFAULTS))
    if unknown:
        raise SystemExit(f"config.yaml geodata: unknown keys {unknown}")
    values = {**DEFAULTS, **data}
    if values["buildings_unknown_height"] not in ("nominal", "skip"):
        raise SystemExit("geodata.buildings_unknown_height must be nominal or skip")
    return Settings(
        public_base_url=str(values["public_base_url"]).rstrip("/"),
        trust_store=CONFIG_DIR / values["trust_store"],
        max_bundle_gb=float(values["max_bundle_gb"]),
        terrain_max_level=int(values["terrain_max_level"]),
        buildings_unknown_height=values["buildings_unknown_height"],
        buildings_nominal_height_m=float(values["buildings_nominal_height_m"]),
        buildings_cell_degrees=float(values["buildings_cell_degrees"]),
        production=production,
        root=root or GEODATA_ROOT,
    )
