"""The planet terrain pack: Copernicus DEM 30 m over all land, ETOPO 2022 for the world view.

    python -m geoimport terrain-pack <out dir> [--dem <copernicus-dem dir>] [--world <terrain-world dir>]
                                     [--first w,s,e,n] [--workers 3]

Levels 0-8 are the bundled ETOPO world terrain, copied as they are: at those levels a 65-point tile
spans 0.7 deg or more and 30 m data would only be thrown away. Levels 9-13 (~600 m down to ~40 m
between samples, which is what a 30 m DEM supports) are sampled from Copernicus GLO-30 - GLO-90
where 30 m is withheld - converted to ellipsoidal height with EGM2008, exactly like an imported
bundle (terrain.py). Copernicus is a surface model (DSM): buildings and trees are in it.

A deep tile exists wherever it overlaps a DEM square, which keeps the hierarchy whole for free: a
tile's parent overlaps everything the tile does. Built per 1 deg square - each tile belongs to the
first DEM square it overlaps - and committed before the next, so the build resumes and a copy taken
mid-build is a consistent, smaller pack: layer.json only ever lists finished squares.

The pack's row key is `terrain-world`, so it replaces the ETOPO-only world terrain in Base maps and,
if this folder is ever missing, the row falls back to the ETOPO pack on its own.
"""
from __future__ import annotations

import gzip
import json
import logging
import math
import os
import sqlite3
import time
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from pathlib import Path

import numpy as np

from . import terrain
from .buildings_pack import dem_state
from .heights import Dem, Geoid, _bilinear, ellipsoidal

log = logging.getLogger(__name__)

WORLD_LEVELS = range(0, 9)
DETAIL_LEVELS = range(9, 14)
ATTRIBUTION = ("Copernicus DEM GLO-30/GLO-90 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH "
               "2014-2018, provided under COPERNICUS by the European Union and ESA; NOAA NCEI ETOPO 2022")


def unit_lonlat(unit: str) -> tuple[int, int]:
    lat = int(unit[1:3]) * (1 if unit[0] == "N" else -1)
    lon = int(unit[4:7]) * (1 if unit[3] == "E" else -1)
    return lon, lat


def units_under(x: int, y: int, level: int, units: set[tuple[int, int]]) -> list[tuple[int, int]]:
    """DEM squares (lon, lat) a tile overlaps - its interior, not just an edge it shares."""
    w, s, e, n = terrain.tile_rect(x, y, level)
    eps = 1e-9
    return [(lo, la) for lo in range(math.floor(w + eps), math.ceil(e - eps))
            for la in range(math.floor(s + eps), math.ceil(n - eps)) if (lo, la) in units]


def owned_tiles(lon: int, lat: int, units: set[tuple[int, int]]):
    """Every deep tile whose first overlapped DEM square is (lon, lat)."""
    for level in DETAIL_LEVELS:
        for x, y in terrain.tiles_over((lon, lat, lon + 1, lat + 1), level):
            under = units_under(x, y, level, units)
            if under and min(under) == (lon, lat):
                yield level, x, y


def child_mask(x: int, y: int, level: int, units: set[tuple[int, int]]) -> int:
    if level + 1 not in DETAIL_LEVELS:
        return 0
    bits = 0
    for bit, (cx, cy) in enumerate(((2 * x, 2 * y), (2 * x + 1, 2 * y), (2 * x, 2 * y + 1), (2 * x + 1, 2 * y + 1))):
        if units_under(cx, cy, level + 1, units):
            bits |= 1 << bit
    return bits


# ------------------------------------------------------------------ worker side
_w: dict = {}


def _init(dem_tiles: dict[str, str], geoid_grid: str) -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    _w["dem"] = Dem({k: Path(v) for k, v in dem_tiles.items()})
    _w["geoid"] = Geoid(Path(geoid_grid))
    _w["units"] = {unit_lonlat(k) for k in dem_tiles}


WATER_SIZE = 256
# Tiles store heights in 0.2 m steps, so sea level reads back as +-0.1 m: "at or below 0" striped the
# open sea. Half a metre is clear of that and still below any ground worth calling land.
SEA_MAX_M = 0.5


def water(h: np.ndarray, level: int, x: int, y: int, dem: Dem | None, geoid: Geoid) -> bytes:
    """Water mask for one tile: sea is wherever the height above mean sea level is SEA_MAX_M or below.

    Copernicus holds the sea at exactly 0 and the DEM's absence is sea too, so no coastline dataset is
    needed. Only coastline tiles pay for a full 256x256 mask - from the DEM itself where there is one
    (deep tiles), else from the tile's own 65x65 grid. Land below sea level (salt flats, the Dead Sea) shows
    as water: a known limit, harmless on a planning map.
    """
    w, s, e, n = terrain.tile_rect(x, y, level)
    glon, glat = np.meshgrid(np.linspace(w, e, terrain.SIZE), np.linspace(n, s, terrain.SIZE))
    wet = (h - geoid.undulation(glon.ravel(), glat.ravel()).reshape(h.shape)) <= SEA_MAX_M
    if not wet.any():
        return b"\0"
    if wet.all():
        return b"\xff"
    lon, lat = np.meshgrid(np.linspace(w, e, WATER_SIZE), np.linspace(n, s, WATER_SIZE))
    if dem is not None and level >= DETAIL_LEVELS[0]:
        orth = np.nan_to_num(dem.sample(lon.ravel(), lat.ravel()), nan=0.0).reshape(lon.shape)
        return np.where(orth <= SEA_MAX_M, 255, 0).astype(np.uint8).tobytes()
    scale = (terrain.SIZE - 1) / (WATER_SIZE - 1)
    col, row = np.meshgrid(np.arange(WATER_SIZE) * scale, np.arange(WATER_SIZE) * scale)
    return np.where(_bilinear(wet.astype(np.float32), col, row) >= 0.5, 255, 0).astype(np.uint8).tobytes()


def build_square(lon: int, lat: int) -> dict:
    """All deep tiles one DEM square owns, as gzip-compressed heightmap-1.0. Runs in a worker."""
    tiles, lo, hi = [], math.inf, -math.inf
    for level, x, y in owned_tiles(lon, lat, _w["units"]):
        w, s, e, n = terrain.tile_rect(x, y, level)
        glon, glat = np.meshgrid(np.linspace(w, e, terrain.SIZE), np.linspace(n, s, terrain.SIZE))
        h = ellipsoidal(_w["dem"], _w["geoid"], glon, glat).reshape(terrain.SIZE, terrain.SIZE)
        lo, hi = min(lo, float(h.min())), max(hi, float(h.max()))
        tiles.append((level, x, y, gzip.compress(terrain.encode(
            h, child_mask(x, y, level, _w["units"]), water(h, level, x, y, _w["dem"], _w["geoid"])), 6)))
    return {"unit": Dem.unit_of(lat + 0.5, lon + 0.5), "tiles": tiles, "range": [lo, hi]}


def add_water(out: Path, *, bbox: list[float], dem_dir: Path, geoid_grid: Path) -> dict:
    """Adds water masks to tiles already in a pack (built before masks existed), inside bbox only.

    Rewrites a tile only when it has no mask yet, so it is safe to re-run and to run over a bbox that
    a later full build will cover anyway.
    """
    have, _ = dem_state(dem_dir)
    dem, geoid = Dem(have), Geoid(geoid_grid)
    db = sqlite3.connect(out / "terrain.mbtiles")
    counts = {"checked": 0, "coast": 0, "sea": 0}
    for level in range(DETAIL_LEVELS[-1] + 1):
        span = 180.0 / (1 << level)
        x0, x1 = math.floor((bbox[0] + 180) / span), math.ceil((bbox[2] + 180) / span)
        y0, y1 = math.floor((bbox[1] + 90) / span), math.ceil((bbox[3] + 90) / span)
        rows = db.execute("SELECT tile_column, tile_row, tile_data FROM tiles WHERE zoom_level=? AND tile_column BETWEEN ? AND ?"
                          " AND tile_row BETWEEN ? AND ?", (level, x0, x1 - 1, y0, y1 - 1)).fetchall()
        updates = []
        for x, y, blob in rows:
            packed = blob[:2] == b"\x1f\x8b"
            raw = gzip.decompress(blob) if packed else blob
            if len(raw) != terrain.SIZE * terrain.SIZE * 2 + 2 or raw[-1] != 0:
                continue  # already has a mask
            h, mask = terrain.decode(raw)
            wmask = water(h, level, x, y, dem, geoid)
            counts["checked"] += 1
            if wmask == b"\0":
                continue
            counts["coast" if len(wmask) > 1 else "sea"] += 1
            data = terrain.encode(h, mask, wmask)
            updates.append((gzip.compress(data, 6) if packed else data, level, x, y))
        with db:
            db.executemany("UPDATE tiles SET tile_data=? WHERE zoom_level=? AND tile_column=? AND tile_row=?", updates)
        log.info("level %d: %d tiles, %d given water", level, len(rows), len(updates))
    return counts


# ------------------------------------------------------------------ main process
def _open(out: Path) -> sqlite3.Connection:
    out.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(out / "terrain.mbtiles")
    db.execute("PRAGMA journal_mode=DELETE")  # every commit in the one file; see buildings_pack
    db.execute("CREATE TABLE IF NOT EXISTS tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB)")
    db.execute("CREATE UNIQUE INDEX IF NOT EXISTS tile_index ON tiles (zoom_level, tile_column, tile_row)")
    db.execute("CREATE TABLE IF NOT EXISTS squares (unit TEXT PRIMARY KEY, lo REAL, hi REAL)")
    return db


def _write_atomic(path: Path, text: str) -> None:
    from .buildings_pack import _write_atomic as write
    write(path, text)


def _world(db: sqlite3.Connection, world: Path) -> list[list[dict]]:
    """Copy ETOPO levels 0-8 into the pack once; return their availability."""
    layer = json.loads((world / "layer.json").read_text(encoding="utf-8"))
    available = layer["available"][: len(WORLD_LEVELS)]
    db.execute("CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT)")
    if db.execute("SELECT 1 FROM metadata WHERE name = 'world_copied'").fetchone():
        return available
    log.info("copying ETOPO world terrain levels 0-%d", WORLD_LEVELS[-1])
    # Committed in batches and marked done at the end: ~69,000 small files take an hour behind an
    # on-access virus scanner, and one big transaction lost all of it when the build was stopped.
    have = {(z, x, y) for z, x, y in db.execute("SELECT zoom_level, tile_column, tile_row FROM tiles WHERE zoom_level < 9")}
    batch = []
    for level, ranges in enumerate(available):
        for r in ranges:
            for x in range(r["startX"], r["endX"] + 1):
                for y in range(r["startY"], r["endY"] + 1):
                    if (level, x, y) in have:
                        continue
                    blob = (world / str(level) / str(x) / f"{y}.terrain").read_bytes()
                    batch.append((level, x, y, gzip.compress(blob, 6)))
                    if len(batch) >= 2000:
                        with db:
                            db.executemany("INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)", batch)
                        batch = []
    with db:
        db.executemany("INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)", batch)
        db.execute("INSERT OR REPLACE INTO metadata VALUES ('world_copied', '1')")
    return available


def detail_availability(done: list[tuple[int, int]]) -> list[list[dict]]:
    """Rectangles of tiles over finished squares, one per run of adjacent squares in a 1 deg band -
    a few thousand per level instead of a range per tile row (which would be a 30 MB layer.json)."""
    bands: dict[int, list[int]] = {}
    for lon, lat in done:
        bands.setdefault(lat, []).append(lon)
    out = []
    for level in DETAIL_LEVELS:
        span = 180.0 / (1 << level)
        rects = []
        for lat, lons in bands.items():
            lons.sort()
            start = prev = lons[0]
            for lon in lons[1:] + [None]:
                if lon is not None and lon == prev + 1:
                    prev = lon
                    continue
                x0, x1 = math.floor((start + 180) / span), math.ceil((prev + 1 + 180) / span) - 1
                y0, y1 = math.floor((lat + 90) / span), math.ceil((lat + 1 + 90) / span) - 1
                rects.append({"startX": x0, "endX": x1, "startY": y0, "endY": y1})
                if lon is not None:
                    start = prev = lon
        out.append(rects)
    return out


def write_index(db: sqlite3.Connection, out: Path, world_available: list[list[dict]]) -> dict:
    done = [unit_lonlat(u) for (u,) in db.execute("SELECT unit FROM squares")]
    lo, hi = db.execute("SELECT MIN(lo), MAX(hi) FROM squares").fetchone()
    available = world_available + (detail_availability(done) if done else [])
    layer = {"tilejson": "2.1.0", "name": "planet", "version": "1.0.0", "format": "heightmap-1.0", "scheme": "tms",
             "projection": "EPSG:4326", "tiles": ["{z}/{x}/{y}.terrain"], "minzoom": 0, "maxzoom": len(available) - 1,
             "bounds": [-180, -90, 180, 90], "attribution": ATTRIBUTION, "available": available,
             "description": "Copernicus DEM 30 m (levels 9-13) over ETOPO 2022 (0-8); WGS84 ellipsoidal heights (EGM2008)"}
    _write_atomic(out / "layer.json", json.dumps(layer, separators=(",", ":")))
    pack = {"format": "geoworkstation-pack/1", "id": out.name, "version": f"copernicus-dem planet, {len(done)} squares",
            "layers": [{
                "key": "terrain-world", "name": "Terrain - World (Copernicus 30 m + ETOPO)", "kind": "terrain",
                "path": "", "sort_order": -30, "priority": 20,
                "provenance": {
                    "source": "Copernicus DEM GLO-30 (GLO-90 where 30 m is withheld) over NOAA NCEI ETOPO 2022",
                    "release_date": "Copernicus DEM 2021 release; ETOPO 2022 v1", "coverage_bbox": [-180, -90, 180, 90],
                    "attribution": ATTRIBUTION, "surface_model": "DSM",
                    "license": {"id": "Copernicus-DEM", "name": "Copernicus DEM licence (free, attribution); ETOPO public domain",
                                "url": "https://registry.opendata.aws/copernicus-dem/"},
                    "vertical_datum_output": "WGS84 ellipsoidal height (EGM2008 added)",
                    "analysis_note": "DSM: includes buildings and vegetation. Line of sight and dead ground over built-up "
                                     "or wooded ground describe the surface, not bare earth.",
                    "result": {"squares": len(done), "height_range_m": [lo, hi]},
                },
            }]}
    _write_atomic(out / "pack.json", json.dumps(pack, indent=1))
    return {"squares": len(done), "max_level": len(available) - 1}


def build(out: Path, *, dem_dir: Path, world: Path, geoid_grid: Path, first: list[float] | None, workers: int) -> dict:
    db = _open(out)
    world_available = _world(db, world)
    have, exists = dem_state(dem_dir)
    if missing := sorted(exists - set(have)):
        # A tile on the edge of a square still downloading would be built with sea level there, and
        # a later run only rebuilds the tiles that square owns - so the hole could stay. Finish first.
        raise SystemExit(f"{len(missing)} DEM squares not downloaded yet (e.g. {', '.join(missing[:5])}) - "
                         "re-run planet-terrain-fetch until nothing fails, then build")
    units = {unit_lonlat(k) for k in have}
    done = {u for (u,) in db.execute("SELECT unit FROM squares")}
    todo = sorted((lo, la) for lo, la in units if Dem.unit_of(la + 0.5, lo + 0.5) not in done)
    if first:
        fw, fs_, fe, fn = first
        todo.sort(key=lambda p: not (fw <= p[0] + 0.5 <= fe and fs_ <= p[1] + 0.5 <= fn))
    log.info("%d DEM squares to build, %d done", len(todo), len(done))
    write_index(db, out, world_available)
    started, count = time.time(), 0
    with ProcessPoolExecutor(workers, initializer=_init, initargs=({k: str(v) for k, v in have.items()}, str(geoid_grid))) as pool:
        queue = iter(todo)
        running = {pool.submit(build_square, *p): p for p in [next(queue, None) for _ in range(workers * 2)] if p}
        while running:
            finished, _ = wait(running, return_when=FIRST_COMPLETED)
            for fut in finished:
                lon, lat = running.pop(fut)
                try:
                    r = fut.result()
                except Exception as exc:  # retried next run
                    log.warning("square %s failed, will retry next run: %s", Dem.unit_of(lat + 0.5, lon + 0.5), exc)
                else:
                    with db:
                        db.executemany("INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)", r["tiles"])
                        db.execute("INSERT OR REPLACE INTO squares VALUES (?,?,?)", (r["unit"], *r["range"]))
                    count += 1
                    if count % 25 == 0 or count == len(todo):
                        write_index(db, out, world_available)
                    log.info("%s: %d tiles | %d/%d squares this run, %.0f s", r["unit"], len(r["tiles"]), count, len(todo), time.time() - started)
                nxt = next(queue, None)
                if nxt:
                    running[pool.submit(build_square, *nxt)] = nxt
    summary = write_index(db, out, world_available)
    db.close()
    return summary
