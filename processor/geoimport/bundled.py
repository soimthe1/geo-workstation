"""The data bundled inside the application, rebuilt from pinned public-domain sources.

data/bundled/ is NOT in git (hundreds of MB) and not in any image either: it is a volume. What is in git is everything needed to
produce it again, identically sourced:

  processor/bundled-sources.lock.json   every source file: URL, size, SHA-256
  python -m geoimport bundled-fetch <dir>          download what is missing (resumable), verify hashes
  python -m geoimport bundled-build <dir> <out>    build terrain-world/ and bluemarble/ into <out>
  .\\scripts\\dev.ps1 geodata-bundled               both, into data/bundled

A source whose hash differs from the lock stops the build: a silently changed upstream file would
mean two installations showing different ground from "the same" release.

Sources (all public domain):
  ETOPO 2022 v1 15" surface elevation, 288 netCDF tiles (NOAA NCEI)
  NASA Blue Marble Next Generation July 2004: the 21600×10800 world image + eight 500 m quadrants
  Natural Earth 10m land polygons v5.1.2 (sea/land for the terrain)
"""
from __future__ import annotations

import hashlib
import json
import os
import time
import urllib.request
import warnings
from pathlib import Path

import numpy as np
import rasterio
import rasterio.errors
from rasterio.enums import Resampling
from rasterio.windows import Window

LOCK = Path(__file__).resolve().parents[1] / "bundled-sources.lock.json"
ETOPO_URL = "https://www.ngdc.noaa.gov/thredds/fileServer/global/ETOPO2022/15s/15s_surface_elev_netcdf"
BM_URL = "https://eoimages.gsfc.nasa.gov/images/imagerecords/73000/73751"
NE_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson"
# Optional region of extra detail (Blue Marble level 8, terrain level 9): BUNDLED_DETAIL_BBOX="w,s,e,n"
# in the environment. Unset, both stop at the worldwide level. Blue Marble level 8 is cut from
# quadrant C1 (0-90E, 0-90N), so only that part of a box gets imagery detail.
BM_DETAIL_BBOX = tuple(float(v) for v in os.environ["BUNDLED_DETAIL_BBOX"].split(","))     if os.environ.get("BUNDLED_DETAIL_BBOX") else None
TERRAIN_MAX_LEVEL, TERRAIN_DETAIL_LEVEL = 8, 9
TERRAIN_DETAIL_BBOX = BM_DETAIL_BBOX


def source_list() -> list[tuple[str, str]]:
    """(relative path under the sources dir, URL) for every source file."""
    out = []
    for lat in range(90, -90, -15):                 # ETOPO tiles are named by their NORTH-WEST corner
        for lon in range(-180, 180, 15):
            name = (f"ETOPO_2022_v1_15s_{'N' if lat >= 0 else 'S'}{abs(lat):02d}"
                    f"{'E' if lon >= 0 else 'W'}{abs(lon):03d}_surface.nc")
            out.append((f"etopo2022-15s/{name}", f"{ETOPO_URL}/{name}"))
    names = ["world.topo.bathy.200407.3x21600x10800.jpg"] + [
        f"world.topo.bathy.200407.3x21600x21600.{q}.jpg" for q in ("A1", "A2", "B1", "B2", "C1", "C2", "D1", "D2")]
    out += [(f"bluemarble/{n}", f"{BM_URL}/{n}") for n in names]
    out.append(("naturalearth/ne_10m_land.geojson", f"{NE_URL}/ne_10m_land.geojson"))
    return out


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def _download(url: str, dest: Path) -> None:
    part = dest.with_name(dest.name + ".part")
    have = part.stat().st_size if part.exists() else 0
    req = urllib.request.Request(url, headers={"Range": f"bytes={have}-"} if have else {})
    with urllib.request.urlopen(req, timeout=120) as r:
        mode = "ab" if have and r.status == 206 else "wb"
        with part.open(mode) as fh:
            while block := r.read(1 << 20):
                fh.write(block)
    # Windows: a virus scanner often holds a just-written file for a moment (WinError 32).
    for attempt in range(10):
        try:
            os.replace(part, dest)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(3)


def fetch(src: Path) -> dict:
    """Download every missing source (resumable) and check it against the lock."""
    lock = json.loads(LOCK.read_text(encoding="utf-8")) if LOCK.is_file() else {}
    done, failed = 0, []
    for rel, url in source_list():
        dest = src / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        try:
            if not dest.is_file():
                print(f"downloading {rel}", flush=True)
                _download(url, dest)
            if rel in lock and (dest.stat().st_size != lock[rel]["size"] or _sha256(dest) != lock[rel]["sha256"]):
                dest.unlink()
                raise RuntimeError("size or SHA-256 differs from bundled-sources.lock.json (file removed)")
            done += 1
        except Exception as exc:  # network: report and carry on, a re-run resumes
            failed.append(f"{rel}: {exc}")
            print(f"FAILED {rel}: {exc}", flush=True)
    return {"present": done, "total": len(source_list()), "failed": failed}


def write_lock(src: Path) -> dict:
    """Record size + SHA-256 of every source present (run once, after the first complete fetch)."""
    lock = {}
    for rel, url in source_list():
        p = src / rel
        if not p.is_file():
            raise SystemExit(f"{rel} missing - run bundled-fetch until nothing fails, then lock")
        lock[rel] = {"url": url, "size": p.stat().st_size, "sha256": _sha256(p)}
    LOCK.write_text(json.dumps(lock, indent=1) + "\n", encoding="utf-8")
    return {"locked": len(lock), "file": str(LOCK)}


def verify(src: Path) -> None:
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    for rel, entry in lock.items():
        p = src / rel
        if not p.is_file() or p.stat().st_size != entry["size"] or _sha256(p) != entry["sha256"]:
            raise SystemExit(f"{rel}: missing or differs from bundled-sources.lock.json - run bundled-fetch")


# --------------------------------------------------------------------------- Blue Marble tiles
def _write_jpeg(path: Path, rgb: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", rasterio.errors.NotGeoreferencedWarning)
        with rasterio.open(path, "w", driver="JPEG", width=256, height=256, count=3, dtype="uint8",
                           QUALITY=82) as ds:
            ds.write(rgb)


def _tiles_from(image: Path, west: float, north: float, span_deg: float, level: int, out: Path,
                only: tuple[float, float, float, float] | None = None) -> int:
    """Cut one source image (an equirectangular block starting at west/north) into level tiles.

    Rows are read top to bottom so the JPEG decoder only ever moves forward through the file.
    """
    tile_deg = 180.0 / (1 << level)
    count = 0
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", rasterio.errors.NotGeoreferencedWarning)
        ds = rasterio.open(image)
    with ds:
        px_per_deg = ds.width / span_deg
        n = int(round(span_deg / tile_deg))
        rows = int(round(ds.height / px_per_deg / tile_deg))
        x0, y0 = int(round((west + 180) / tile_deg)), int(round((90 - north) / tile_deg))
        size = tile_deg * px_per_deg
        for r in range(rows):
            for c in range(n):
                if only:
                    w, s = west + c * tile_deg, north - (r + 1) * tile_deg
                    if not (w >= only[0] - 1e-9 and w + tile_deg <= only[2] + 1e-9
                            and s >= only[1] - 1e-9 and s + tile_deg <= only[3] + 1e-9):
                        continue
                rgb = ds.read(window=Window(c * size, r * size, size, size), out_shape=(3, 256, 256),
                              resampling=Resampling.average)
                _write_jpeg(out / str(level) / str(x0 + c) / f"{y0 + r}.jpg", rgb)
                count += 1
    return count


QUADRANTS = {"A1": (-180, 90), "B1": (-90, 90), "C1": (0, 90), "D1": (90, 90),
             "A2": (-180, 0), "B2": (-90, 0), "C2": (0, 0), "D2": (90, 0)}


def build_bluemarble(src: Path, out: Path) -> dict:
    """Geographic tiles {z}/{x}/{y}.jpg, rows from the NORTH, 256 px, JPEG 82: levels 0-5 from the
    1.85 km world image, 6-7 from the 500 m quadrants worldwide, 8 from quadrant C1 inside BM_DETAIL_BBOX."""
    bm = src / "bluemarble"
    counts = {}
    for level in range(6):
        counts[level] = _tiles_from(bm / "world.topo.bathy.200407.3x21600x10800.jpg", -180, 90, 360, level, out)
    for level in (6, 7):
        counts[level] = sum(_tiles_from(bm / f"world.topo.bathy.200407.3x21600x21600.{q}.jpg", w, n, 90, level, out)
                            for q, (w, n) in QUADRANTS.items())
    if BM_DETAIL_BBOX:
        counts[8] = _tiles_from(bm / "world.topo.bathy.200407.3x21600x21600.C1.jpg", 0, 90, 90, 8, out, only=BM_DETAIL_BBOX)
        # The frontend reads the window from here (mapSources.addBundledBlueMarble), so it always
        # matches the tiles that were actually cut.
        (out / "detail.json").write_text(json.dumps({"level": 8, "bbox": list(BM_DETAIL_BBOX)}), encoding="utf-8")
    return counts


SOURCE_TXT = """Data delivered with the workstation as this folder (data/bundled; served at /bundled/;
a read-only volume of the frontend container in production, copied to the server once).
NOT in git: rebuild with .\\scripts\\dev.ps1 geodata-bundled (sources pinned by SHA-256 in
processor/bundled-sources.lock.json; code in processor/geoimport/bundled.py and world.py).
Base-maps rows are created by the backend at start-up (config.yaml geodata.bundled_*).

terrain-world/  Cesium heightmap-1.0, 65x65 samples, WGS84 ELLIPSOIDAL heights (EGM2008 added).
                NOAA NCEI ETOPO 2022 v1, 15 arc-second surface elevation (public domain). Levels 0-8 over land
                worldwide (~1.2 km), level 9 inside 28.125-73.125 E / 0-45 N (~600 m, the source resolution).
                Sea vs land from Natural Earth 10m land v5.1.2: open water at the sea surface (h = N), land below
                sea level keeps its height. Tiles touching no land are not stored. Credit: "NOAA NCEI ETOPO 2022".
bluemarble/     NASA Blue Marble Next Generation, world.topo.bathy.200407 (public domain). Geographic tiling,
                {z}/{x}/{y}.jpg, rows from the NORTH, 256 px JPEG q82: levels 0-5 from the 21600x10800 image,
                6-7 from the eight 500 m quadrants, 8 only inside 28.125-73.125 E / 0-45 N.
                Credit: "NASA Earth Observatory Blue Marble".
"""


def build(src: Path, out: Path) -> dict:
    from .config import GEOID_GRID
    from .heights import Geoid
    from .world import build_etopo

    import shutil

    verify(src)
    # The swap below replaces the WHOLE folder. Pointed at a folder holding other packs it would move
    # them all aside and delete them - which nearly happened to a 1 TB satellite build.
    own = {"bluemarble", "terrain-world", "SOURCE.txt"}
    if out.exists() and (extra := {p.name for p in out.iterdir()} - own):
        raise RuntimeError(f"{out} holds more than the bundled data ({sorted(extra)[:3]}...): "
                           "build into an empty folder and move terrain-world/ and bluemarble/ across")
    # Built beside the live folder and swapped in at the end: an interrupted build never leaves the
    # application with half a terrain.
    stage = out.with_name(out.name + ".new")
    shutil.rmtree(stage, ignore_errors=True)
    stage.mkdir(parents=True)
    result = {"bluemarble": build_bluemarble(src, stage / "bluemarble")}
    files = sorted((src / "etopo2022-15s").glob("*.nc"))
    result["terrain"] = build_etopo(files, src / "naturalearth" / "ne_10m_land.geojson", stage / "terrain-world",
                                    Geoid(GEOID_GRID), max_level=TERRAIN_MAX_LEVEL,
                                    detail_level=TERRAIN_DETAIL_LEVEL, detail_bbox=TERRAIN_DETAIL_BBOX)
    (stage / "SOURCE.txt").write_text(SOURCE_TXT, encoding="utf-8")
    old = out.with_name(out.name + ".old")
    shutil.rmtree(old, ignore_errors=True)
    if out.exists():
        os.replace(out, old)
    os.replace(stage, out)
    shutil.rmtree(old, ignore_errors=True)
    return result
