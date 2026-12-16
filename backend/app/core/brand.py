"""The product brand: branding/brand.local/brand.json when present, else branding/brand.example/."""
from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

# Repo root locally; / in the backend image, which copies branding/ to /branding.
_ROOT = Path(__file__).resolve().parents[3] / "branding"


@lru_cache(maxsize=1)
def brand() -> dict:
    folders = [Path(os.environ["BRAND_DIR"])] if os.environ.get("BRAND_DIR") else []
    folders += [_ROOT / "brand.local", _ROOT / "brand.example"]
    for folder in folders:
        path = folder / "brand.json"
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    return {"name": "Geo Workstation"}
