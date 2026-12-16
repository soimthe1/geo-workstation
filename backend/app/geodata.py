"""Imported geodata: what the processor built, and the switch that makes it visible.

The processor (separate image, processor/) verifies a transfer bundle and builds releases under
data/geodata/layers/<layer>/<release>/. Nothing it writes is visible until `publish` points a map
source at it. That switch is one UPDATE of `map_sources.url` per layer, all in one transaction, after
the release has been checked again here - so a half-built or failed release can never become the
active one, and the previous release stays on disk for `activate` to go back to.

    python -m app.geodata publish                     newest complete release of every layer
    python -m app.geodata activate <layer> <release>  a specific release (rollback)
    python -m app.geodata status                      releases on disk, which is active, imports
"""

from __future__ import annotations

import json
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import Session

from app import packs
from app.core.config import BUNDLED_DIR, GEODATA_DIR, Settings, get_settings
from app.models.entities import MapSource

logger = logging.getLogger(__name__)


class PublishError(RuntimeError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def releases(root: Path = GEODATA_DIR) -> dict[str, list[dict]]:
    """Complete releases per layer, oldest first. Release names start with the zero-padded sequence."""
    out: dict[str, list[dict]] = {}
    for doc_path in sorted((root / "layers").glob("*/*/release.json")):
        if not (doc_path.parent / ".complete").is_file():
            continue
        try:
            doc = json.loads(doc_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            logger.warning("unreadable %s", doc_path)
            continue
        out.setdefault(doc["layer"], []).append(doc)
    return out


def imports(root: Path = GEODATA_DIR) -> list[dict]:
    """Every import's status.json, newest first, without the long fields."""
    out = []
    for p in (root / "imports").glob("*/status.json"):
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if d.get("error"):
            d["error"] = {k: v for k, v in d["error"].items() if k != "trace"}
        d.pop("report", None)
        out.append(d)
    return sorted(out, key=lambda d: d.get("updated_at") or "", reverse=True)


def check_release(root: Path, doc: dict) -> None:
    """The release must still be on disk and readable - checked again at the moment of switching."""
    base = root / "layers" / doc["path"]
    entry = base / ("layer.json" if doc["kind"] == "terrain" else "tileset.json")
    if not (base / ".complete").is_file() or not entry.is_file():
        raise PublishError(f"{doc['layer']} {doc['release']}: incomplete on disk ({entry} missing)")
    data = json.loads(entry.read_text(encoding="utf-8"))
    if doc["kind"] == "terrain" and not data.get("available"):
        raise PublishError(f"{doc['layer']} {doc['release']}: layer.json lists no tiles")
    if doc["kind"] == "3dtiles":
        for child in data["root"].get("children", []):
            if not (base / child["content"]["uri"]).is_file():
                raise PublishError(f"{doc['layer']} {doc['release']}: {child['content']['uri']} missing")


def _source_for(db: Session, layer: str) -> MapSource | None:
    for row in db.query(MapSource).all():
        if (row.config or {}).get("geodata", {}).get("layer") == layer:
            return row
    return None


def _apply(db: Session, settings: Settings, doc: dict) -> str:
    base = settings.geodata_public_base_url.rstrip("/")
    url = f"{base}/{doc['path']}" + ("" if doc["kind"] == "terrain" else "tileset.json")
    prov = doc["provenance"]
    config = {
        "geodata": {"layer": doc["layer"], "release": doc["release"], "published_at": _now()},
        "provenance": {k: v for k, v in prov.items() if k != "style"},
    }
    if "style" in prov:
        config["style"] = prov["style"]
    row = _source_for(db, doc["layer"])
    if row is None:
        order = max((r.sort_order for r in db.query(MapSource).all()), default=-1) + 1
        row = MapSource(name=doc["name"], kind=doc["kind"], url=url, config=config, opacity=1.0,
                        visible=True, enabled=True, sort_order=order)
        db.add(row)
        return "created"
    if (row.config or {}).get("geodata", {}).get("release") == doc["release"] and row.url == url:
        return "unchanged"
    # Operator choices on the row (name, visibility, opacity, order, enabled) are kept: only the
    # address and the facts about the data change.
    row.url = url
    row.kind = doc["kind"]
    row.config = {**(row.config or {}), **config}
    return "switched"


def _mark_imports(root: Path) -> None:
    active = {}
    for p in (root / "layers").glob("*/active.json"):
        active[p.parent.name] = json.loads(p.read_text(encoding="utf-8"))["release"]
    for p in (root / "imports").glob("*/status.json"):
        d = json.loads(p.read_text(encoding="utf-8"))
        if d.get("state") == "ready" and d.get("layers") and all(
                active.get(layer) == info["release"] for layer, info in d["layers"].items()):
            d.update(state="published", published_at=_now())
            tmp = p.with_suffix(".tmp")
            tmp.write_text(json.dumps(d, indent=2), encoding="utf-8")
            os.replace(tmp, p)


def publish(db: Session, settings: Settings | None = None, root: Path = GEODATA_DIR,
            pin: dict[str, str] | None = None) -> dict[str, str]:
    """Switch every layer to its newest complete release (or the pinned one). All or nothing."""
    settings = settings or get_settings()
    chosen: dict[str, dict] = {}
    for layer, docs in releases(root).items():
        if pin is not None and layer not in pin:
            continue
        doc = next((d for d in docs if d["release"] == pin[layer]), None) if pin else docs[-1]
        if doc is None:
            raise PublishError(f"{layer}: release {pin[layer]} not found or incomplete")
        check_release(root, doc)
        chosen[layer] = doc
    if pin and set(pin) - set(chosen):
        raise PublishError(f"no releases on disk for {sorted(set(pin) - set(chosen))}")
    result = {}
    try:
        for layer, doc in chosen.items():
            result[layer] = f"{_apply(db, settings, doc)} -> {doc['release']}"
        db.commit()
    except Exception:
        db.rollback()
        raise
    for layer, doc in chosen.items():
        (root / "layers" / layer / "active.json").write_text(
            json.dumps({"release": doc["release"], "at": _now()}), encoding="utf-8")
    _mark_imports(root)
    return result


# --------------------------------------------------------------------------- bundled data
#
# Delivered as the data/bundled folder (a volume; see docs/GEODATA.md), described here because the backend
# owns map_sources. `source` text is what the Layers panel shows; keep it true to the files -
# data/bundled/SOURCE.txt says how each was produced.
BUNDLED = {
    "terrain-world": {
        "flag": "geodata_bundled_world_terrain", "name": "Terrain - World (ETOPO 2022, bundled)",
        "kind": "terrain", "path": "terrain-world/", "sort_order": -30, "config": {},
        "provenance": {
            "source": "NOAA NCEI ETOPO 2022 v1 global relief (surface elevation)",
            "release_date": "ETOPO 2022 v1",
            "coverage_bbox": [-180, -90, 180, 90],
            "attribution": "NOAA NCEI ETOPO 2022",
            "license": {"id": "public-domain", "name": "U.S. Government work, public domain",
                        "url": "https://www.ncei.noaa.gov/products/etopo-global-relief-model"},
            "vertical_datum_output": "WGS84 ellipsoidal height (EGM2008 added); sea surface at the geoid",
            "analysis_note": "Kilometre-scale world relief for orientation. Import Copernicus DEM bundles for analysis.",
        },
    },
    "bluemarble-world": {
        "flag": "geodata_bundled_blue_marble", "name": "Imagery - Blue Marble (NASA, bundled)",
        "kind": "xyz", "path": "bluemarble/{z}/{x}/{y}.jpg", "sort_order": -20,
        "config": {"tilingScheme": "geographic", "maximumLevel": 7},
        "provenance": {
            "source": "NASA Blue Marble Next Generation, July 2004 (world.topo.bathy.200407)",
            "release_date": "2004-07", "coverage_bbox": [-180, -90, 180, 90],
            "attribution": "NASA Earth Observatory Blue Marble",
            "license": {"id": "public-domain", "name": "NASA imagery, public domain",
                        "url": "https://visibleearth.nasa.gov/collection/1484/blue-marble"},
        },
    },
    "bluemarble-detail": {
        "flag": "geodata_bundled_blue_marble", "name": "Imagery - Blue Marble detail, Middle East (bundled)",
        "kind": "xyz", "path": "bluemarble/{z}/{x}/{y}.jpg", "sort_order": -19,
        # Level 8 exists only for 28.125-73.125 E, 0-45 N. minimumTerrainLevel keeps Cesium from
        # asking for level-8 tiles while the camera is still looking at the whole globe.
        "config": {"tilingScheme": "geographic", "minimumLevel": 8, "maximumLevel": 8,
                   "rectangle": [28.125, 0, 73.125, 45], "minimumTerrainLevel": 7},
        "provenance": {
            "source": "NASA Blue Marble Next Generation 500 m, July 2004", "release_date": "2004-07",
            "coverage_bbox": [28.125, 0, 73.125, 45], "attribution": "NASA Earth Observatory Blue Marble",
            "license": {"id": "public-domain", "name": "NASA imagery, public domain",
                        "url": "https://visibleearth.nasa.gov/collection/1484/blue-marble"},
        },
    },
}


def bundled_specs(settings: Settings, root: Path = BUNDLED_DIR) -> dict[str, dict]:
    """The rows data/bundled provides: the built-in ones above, plus every pack's pack.json.

    The built-in entries are seeded even when their folder is absent, so the panel can say they are
    missing and how to build them. A pack's manifest overrides a built-in entry with the same key -
    which is how an upgraded pack (a new version of the same dataset) replaces the old one while the
    row, and the operator's choices on it, stay.
    """
    specs = dict(BUNDLED)
    for pack in packs.manifests(root):
        for layer in pack["layers"]:
            specs[layer["key"]] = {
                # A path starting with "/" is a site path served by something else behind the same
                # origin (the street-map tile server at /streetmap), so it is not under /bundled.
                **layer, "path": layer["path"] if layer["path"].startswith("/") else f"{pack['folder']}/{layer['path']}",
                "config": {**layer.get("config", {}), **({"priority": layer["priority"]} if "priority" in layer else {})},
                "provenance": {**layer.get("provenance", {}), "pack": pack.get("id", pack["folder"]),
                               "pack_version": pack.get("version")},
            }
    return {key: spec for key, spec in specs.items()
            if getattr(settings, BUNDLED.get(key, {}).get("flag", ""), True)}


def seed_bundled(db: Session, settings: Settings | None = None, root: Path = BUNDLED_DIR) -> None:
    """Creates the rows for bundled data once, and refreshes their facts on every start.

    Operator choices on an existing row - visibility, opacity, order, name, enabled - are never
    overwritten: the row is theirs once it exists. Only the address and the provenance follow the
    installed version, the same way the model catalogue is refreshed.
    """
    settings = settings or get_settings()
    base = settings.geodata_bundled_base_url.rstrip("/")
    rows = {(r.config or {}).get("bundled"): r for r in db.query(MapSource).all() if (r.config or {}).get("bundled")}
    for key, spec in bundled_specs(settings, root).items():
        url = spec["path"] if spec["path"].startswith("/") else f"{base}/{spec['path']}"
        config = {**spec.get("config", {}), "bundled": key, "provenance": {**spec.get("provenance", {}), "bundled": True}}
        row = rows.get(key)
        if row is None:
            db.add(MapSource(name=spec["name"], kind=spec["kind"], url=url, config=config, opacity=1.0,
                             visible=spec.get("visible", True), enabled=True, sort_order=spec.get("sort_order", 0)))
        elif row.url != url or row.config != config:
            row.url, row.config = url, config
    db.commit()


def main(argv: list[str]) -> int:
    from app.db.init_db import init_db
    from app.db.session import SessionLocal

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    if not argv or argv[0] not in ("publish", "activate", "status"):
        print(__doc__)
        return 1
    if argv[0] == "status":
        for layer, docs in releases().items():
            active = GEODATA_DIR / "layers" / layer / "active.json"
            current = json.loads(active.read_text(encoding="utf-8"))["release"] if active.is_file() else None
            for d in docs:
                print(f"{layer:<22} {d['release']:<24} {'ACTIVE' if d['release'] == current else ''}")
        for d in imports():
            err = f"  {d['error']['code']}: {d['error']['message']}" if d.get("error") else ""
            print(f"import {d['bundle_file']:<50} {d['state']}{err}")
        return 0
    init_db()
    pin = {argv[1]: argv[2]} if argv[0] == "activate" and len(argv) == 3 else None
    if argv[0] == "activate" and pin is None:
        print("usage: python -m app.geodata activate <layer> <release>")
        return 1
    with SessionLocal() as db:
        try:
            for layer, what in publish(db, pin=pin).items():
                print(f"{layer}: {what}")
        except PublishError as exc:
            print(f"NOT PUBLISHED - nothing was changed: {exc}")
            return 2
    print("Reload the workstation in the browser to see the change.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
