"""Import of one transfer bundle: verify -> store -> build layers -> validate -> mark ready.

Everything is written under data/geodata:
  imports/<bundle>/status.json   the import's state, steps done, error code + hint (the UI reads it)
  imports/<bundle>/x/            the verified extraction (removed once the import is complete)
  store/<provider>/<set>/        verified source files, one complete set per change; current.json points at one
  layers/<layer>/<release>/      built output + release.json; served at /geodata/<layer>/<release>/

Nothing here touches the database or what operators currently see. A built release becomes visible
only when the backend's `publish` switches the map source's URL to it, in one transaction, after
checking it again. A bundle that fails anywhere leaves the published layers exactly as they were,
and running the same import again resumes from the first step not marked done.
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import traceback
from datetime import datetime, timezone
from pathlib import Path

from . import buildings, terrain
from .config import GEOID_GRID, PROCESSING_VERSION, Settings
from .heights import Dem, Geoid
from .verify import HINTS, BundleRejected, verify_and_extract

log = logging.getLogger(__name__)
LAYERS = {
    "terrain-copdem": {"kind": "terrain", "needs": {"copdem"}, "inputs": {"copdem"},
                       "name": "Terrain - Copernicus DEM (DSM, ellipsoidal)"},
    "buildings-overture": {"kind": "3dtiles", "needs": {"overture", "copdem"}, "inputs": {"overture", "copdem"},
                           "name": "Buildings LoD1 - Overture"},
}


def now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Status:
    """status.json, rewritten atomically after every change so a crash never leaves it half-written."""

    def __init__(self, path: Path, bundle_file: str):
        self.path = path
        self.data = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {
            "bundle_file": bundle_file, "state": "received", "steps": [], "created_at": now(),
            "warnings": [], "layers": {}}

    def save(self, **changes) -> None:
        self.data.update(changes, updated_at=now())
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=2), encoding="utf-8")
        os.replace(tmp, self.path)

    def done(self, step: str) -> bool:
        return step in self.data["steps"]

    def mark(self, step: str) -> None:
        self.data["steps"].append(step)
        self.save()


# --------------------------------------------------------------------------- store
def current(settings: Settings, provider: str) -> dict | None:
    p = settings.store / provider / "current.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.is_file() else None


def _release_key(state: dict) -> str:
    return str(state.get("release") or "")


def apply_to_store(settings: Settings, manifest: dict, extracted: Path, status: Status) -> list[str]:
    """New complete source set per provider in the bundle. Returns the providers that changed."""
    seq = manifest["sequence"]
    changed = []
    for name, p in manifest["providers"].items():
        if name not in ("copdem", "overture", "worldcover"):
            status.data["warnings"].append(f"provider {name} is not processed by this version; recorded only")
            continue
        files = [f for f in manifest["files"] if f["provider"] == name and f["role"] == "data"]
        cur = current(settings, name)
        if p["coverage"] == "snapshot" and cur and _release_key(p["to_state"]) < _release_key(cur["to_state"]):
            status.data["warnings"].append(f"{name}: release {p['to_state']} is older than the imported "
                                           f"{cur['to_state']}; skipped")
            continue
        if not files:
            continue
        set_dir = settings.store / name / f"{seq:06d}"
        tmp = set_dir.with_name(set_dir.name + ".tmp")
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir(parents=True)
        units: dict[str, dict] = {}
        if p["coverage"] == "tiles" and cur:            # keep the tiles this bundle does not mention
            for unit, info in cur["units"].items():
                src = settings.store / name / cur["set"] / info["file"]
                if not (tmp / info["file"]).exists():
                    os.link(src, tmp / info["file"])         # same file system: no copy of unchanged tiles
                units[unit] = info
        for f in files:
            fname = Path(f["path"]).name
            if (tmp / fname).exists():
                (tmp / fname).unlink()
            shutil.copy2(extracted / f["path"], tmp / fname)
            units[f["unit"]] = {"file": fname, "sha256": f["sha256"], "upstream": f.get("upstream"),
                                "bundle": manifest["bundle_id"]}
        for f in manifest["files"]:
            if f["provider"] == name and f["role"] == "notice":
                shutil.copy2(extracted / f["path"], tmp / "NOTICE.txt")
        shutil.rmtree(set_dir, ignore_errors=True)
        os.replace(tmp, set_dir)
        meta = {k: v for k, v in p.items() if k not in ("tiles",)}
        doc = {"set": set_dir.name, "provider": name, "to_state": p["to_state"], "units": units,
               "manifest": meta, "bundle_id": manifest["bundle_id"], "bundle_sequence": seq,
               "tiles_report": p.get("tiles"), "updated_at": now()}
        cur_tmp = settings.store / name / "current.json.tmp"
        cur_tmp.write_text(json.dumps(doc, indent=2), encoding="utf-8")
        os.replace(cur_tmp, settings.store / name / "current.json")
        changed.append(name)
    return changed


# --------------------------------------------------------------------------- layers
def _dem(settings: Settings) -> Dem:
    cur = current(settings, "copdem")
    if not cur:
        raise RuntimeError("no Copernicus DEM has been imported yet: terrain and building bases need it")
    base = settings.store / "copdem" / cur["set"]
    return Dem({unit: base / info["file"] for unit, info in cur["units"].items()})


def _provenance(settings: Settings, layer: str, manifest: dict, verified: dict, extra: dict) -> dict:
    inputs = {}
    for prov in LAYERS[layer]["inputs"]:
        cur = current(settings, prov)
        m = cur["manifest"]
        inputs[prov] = {"source": m["source"], "dataset_version": m["dataset_version"],
                        "to_state": cur["to_state"], "license": m["license"],
                        "files": {u: i["sha256"] for u, i in cur["units"].items()},
                        "from_bundle": cur["bundle_id"], "from_sequence": cur["bundle_sequence"],
                        **{k: m[k] for k in ("product", "crs", "vertical_datum", "vertical_crs", "units",
                                             "surface_model") if k in m}}
        if prov == "copdem" and cur.get("tiles_report"):
            inputs[prov]["tiles"] = cur["tiles_report"]
    return {
        "layer": layer, "processing_version": PROCESSING_VERSION, "built_at": now(),
        "bundle_id": manifest["bundle_id"], "bundle_sequence": manifest["sequence"],
        "bundle_file": verified["file"], "archive_sha256": verified["archive_sha256"],
        "manifest_sha256": verified["manifest_sha256"], "signed_by": verified["key_id"],
        "producer": manifest["producer"]["id"], "aoi": manifest["aoi"], "inputs": inputs, **extra,
    }


def build_layer(settings: Settings, layer: str, release: str, manifest: dict, verified: dict) -> Path:
    out = settings.layers / layer / release
    if (out / ".complete").is_file():
        return out
    work = out.with_name(release + ".building")
    shutil.rmtree(work, ignore_errors=True)
    work.mkdir(parents=True)
    dem = _dem(settings)
    geoid = Geoid(GEOID_GRID)
    if layer == "terrain-copdem":
        info = terrain.build(dem, geoid, work, settings.terrain_max_level,
                             current(settings, "copdem")["manifest"]["license"]["attribution"], release)
        terrain.check(work)
        cm = current(settings, "copdem")["manifest"]
        extra = {"result": info, "coverage_bbox": info["bounds"],
                 "attribution": cm["license"]["attribution"], "license": cm["license"],
                 "surface_model": cm.get("surface_model", "DSM"),
                 "vertical_datum_source": cm.get("vertical_datum"),
                 "vertical_datum_output": "WGS84 ellipsoidal height (EPSG:4979), EGM2008 2.5' grid us_nga_egm08_25.tif",
                 "analysis_note": "DSM: includes buildings and vegetation. Not bare earth - line-of-sight and "
                                  "dead-ground results over built-up or wooded ground describe the surface, not the terrain.",
                 "entry": "", "release_date": ", ".join(sorted({str((i["upstream"] or {}).get("last_modified"))
                                                              for i in current(settings, "copdem")["units"].values()}))}
    else:
        cur = current(settings, "overture")
        parquet = next((settings.store / "overture" / cur["set"] / i["file"]) for u, i in cur["units"].items()
                       if u == "buildings/building")
        info = buildings.build(parquet, dem, geoid, work, cell_deg=settings.buildings_cell_degrees,
                               unknown=settings.buildings_unknown_height, nominal_m=settings.buildings_nominal_height_m)
        buildings.check(work)
        lic = cur["manifest"]["license"]
        btype = cur["manifest"].get("types", {}).get("buildings/building", {})
        w, s, e, n = manifest["aoi"]["bbox"]
        extra = {"result": info, "coverage_bbox": [w, s, e, n], "attribution": lic["attribution"], "license": lic,
                 "feature_licenses": btype.get("licenses"), "feature_datasets": btype.get("datasets"),
                 "height_rules": {"reported": "height from OpenStreetMap / Esri Community Maps",
                                  "modelled": "height from a machine-learning dataset",
                                  "estimated_from_floors": "num_floors x 3.0 m",
                                  "unknown": f"no height data: {settings.buildings_unknown_height} "
                                             f"({settings.buildings_nominal_height_m} m block)"},
                 "base": "lowest DSM value 5 m outside each footprint, converted to ellipsoidal height",
                 "style": buildings.STYLE, "entry": "tileset.json",
                 "release_date": cur["to_state"].get("release")}
    prov = _provenance(settings, layer, manifest, verified, extra)
    release_doc = {"layer": layer, "release": release, "kind": LAYERS[layer]["kind"], "name": LAYERS[layer]["name"],
                   "path": f"{layer}/{release}/", "provenance": prov}
    (work / "release.json").write_text(json.dumps(release_doc, indent=2), encoding="utf-8")
    (work / ".complete").write_text(now(), encoding="utf-8")
    shutil.rmtree(out, ignore_errors=True)
    os.replace(work, out)
    return out


# --------------------------------------------------------------------------- orchestration
def _other_imports(settings: Settings, skip: Path) -> list[dict]:
    out = []
    for p in settings.imports.glob("*/status.json"):
        if p.parent != skip:
            out.append(json.loads(p.read_text(encoding="utf-8")))
    return out


def import_bundle(settings: Settings, archive: Path) -> dict:
    stem = archive.name[:-4] if archive.name.endswith(".tar") else archive.name
    work = settings.imports / stem
    status = Status(work / "status.json", archive.name)
    if status.data["state"] in ("ready", "published"):
        log.info("%s already imported (%s)", archive.name, status.data["state"])
        return status.data
    status.save(state="processing", error=None)
    extracted = work / "x"
    try:
        verified_path = work / "verified.json"
        if not status.done("verify") or not verified_path.is_file():
            v = verify_and_extract(archive, extracted, settings)
            v["file"] = archive.name
            manifest = v["manifest"]
            for other in _other_imports(settings, work):
                if (other.get("producer") == manifest["producer"]["id"] and other.get("sequence") == manifest["sequence"]
                        and other.get("bundle_id") != manifest["bundle_id"]):
                    raise BundleRejected("SEQUENCE_CONFLICT", f"sequence {manifest['sequence']} was already used "
                                         f"by bundle {other.get('bundle_id')}")
            seqs = [o.get("sequence") for o in _other_imports(settings, work)
                    if o.get("producer") == manifest["producer"]["id"] and o.get("state") in ("ready", "published")]
            if manifest["previous_sequence"] and seqs and manifest["previous_sequence"] > max(seqs):
                status.data["warnings"].append(f"sequence gap: bundles {max(seqs) + 1}..{manifest['previous_sequence']} "
                                               "were never imported here (later baselines repair this)")
            verified_path.write_text(json.dumps(v), encoding="utf-8")
            status.save(bundle_id=manifest["bundle_id"], sequence=manifest["sequence"],
                        producer=manifest["producer"]["id"], bundle_type=manifest["bundle_type"],
                        key_id=v["key_id"], archive_sha256=v["archive_sha256"],
                        providers={n: p["dataset_version"] for n, p in manifest["providers"].items()},
                        report=(extracted / "REPORT.md").read_text(encoding="utf-8"))
            status.mark("verify")
        v = json.loads(verified_path.read_text(encoding="utf-8"))
        manifest = v["manifest"]
        if not status.done("store"):
            status.save(changed=apply_to_store(settings, manifest, extracted, status))
            status.mark("store")
        changed = set(status.data.get("changed") or [])
        release = f"{manifest['sequence']:06d}-{manifest['bundle_id'][:8]}"
        for layer, spec in LAYERS.items():
            step = f"layer:{layer}"
            if status.done(step):
                continue
            if not (changed & spec["inputs"]):
                continue
            missing = [p for p in spec["needs"] if not current(settings, p)]
            if missing:
                status.data["warnings"].append(f"{layer}: not built, no {', '.join(missing)} imported yet")
                continue
            log.info("building %s release %s", layer, release)
            out = build_layer(settings, layer, release, manifest, v)
            status.data["layers"][layer] = {"release": release, "path": str(out)}
            status.mark(step)
        shutil.rmtree(extracted, ignore_errors=True)
        status.save(state="ready" if status.data["layers"] else "nothing_to_publish",
                    message="verified and processed; run publish to make it visible" if status.data["layers"]
                    else "verified; no layer needed rebuilding")
    except BundleRejected as exc:
        shutil.rmtree(extracted, ignore_errors=True)
        status.save(state="rejected", error={"code": exc.code, "message": exc.message, "hint": HINTS.get(exc.code, "")})
        log.error("REJECTED %s: %s (%s)", archive.name, exc.message, exc.code)
    except Exception as exc:  # processing failure: keep the extraction so a re-run resumes
        status.save(state="failed", error={"code": "PROCESSING_FAILED", "message": f"{type(exc).__name__}: {exc}",
                                           "hint": HINTS["PROCESSING_FAILED"], "trace": traceback.format_exc()[-2000:]})
        log.exception("processing %s failed", archive.name)
    return status.data
