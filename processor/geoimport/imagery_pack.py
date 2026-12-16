"""Satellite imagery pack: Sentinel-2 true-colour scenes -> geographic JPEG tiles in one .mbtiles.

python -m geoimport imagery-pack <out> --src <dir> --bbox w,s,e,n [--product s2-visual|esa-rgb|esa-false|esa-ndvi|esa-landcover]
    [--area Switzerland] [--max-level 13] [--workers 2]

Same tiling as Blue Marble (geographic, 256 px, rows from the NORTH, row stored as in the URL), so the
app serves it through the existing pack route with no new code. The deepest level is cut straight from
the scenes; every level above is four children averaged, because warping a 110 km scene down to a
whole-country tile would read every full-resolution pixel for one 256 px picture.

Scenes are layered least-cloudy first and only fill pixels still empty, so one cloud-free pass wins over
a cloudier one. Each finished tile is committed, so a stopped build resumes where it left off.
"""
import json
import logging
import math
import os
import re
import sqlite3
import warnings
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import rasterio
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds
from rasterio.warp import Resampling, reproject, transform_bounds

log = logging.getLogger(__name__)
SIZE = 256
# Bump when the tiles this writes change for the same inputs, so an old file is cleared, not resumed.
OUTPUT_VERSION = 2
_scenes: list = []


def tile_bounds(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    d = 180 / 2 ** z
    return -180 + x * d, 90 - (y + 1) * d, -180 + (x + 1) * d, 90 - y * d


def tiles_in(z: int, w: float, s: float, e: float, n: float):
    d = 180 / 2 ** z
    for y in range(int((90 - n) // d), math.ceil((90 - s) / d)):
        for x in range(int((w + 180) // d), math.ceil((e + 180) / d)):
            yield x, y


def jpeg(rgb: np.ndarray) -> bytes:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", rasterio.errors.NotGeoreferencedWarning)
        with MemoryFile() as mem:
            with mem.open(driver="JPEG", width=SIZE, height=SIZE, count=3, dtype="uint8", QUALITY=85) as ds:
                ds.write(rgb)
            return mem.read()


def encode(rgba: np.ndarray) -> bytes:
    """JPEG where the tile is full, PNG with transparency where it has gaps. Gaps used to be black:
    open sea outside ESA's land-only mosaic and the edges of satellite passes covered 30-40% of a
    regional build in black, and averaging that black into the coarser levels made the zoomed-out view murky.
    Transparent, the Blue Marble floor shows through instead. Browsers tell the two apart by content."""
    if rgba[3].min() == 255:
        return jpeg(rgba[:3])
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", rasterio.errors.NotGeoreferencedWarning)
        with MemoryFile() as mem:
            with mem.open(driver="PNG", width=SIZE, height=SIZE, count=4, dtype="uint8", ZLEVEL=6) as ds:
                ds.write(rgba)
            return mem.read()


def _stretch(a: np.ndarray, top: float) -> np.ndarray:
    return np.clip(a.astype(np.float32) * (255.0 / top), 1, 255).astype(np.uint8)


def _ndvi(a: np.ndarray) -> np.ndarray:
    # Band 2 is the median NDVI, stored as (ndvi + 1) / 0.008. Water sits just below 0, so a ramp
    # that merely starts lower painted the sea the colour of sand: below 0 is water, outright.
    ndvi = a[0].astype(np.float32) * 0.008 - 1.0
    stops = [0.0, 0.1, 0.3, 0.6]
    ramp = np.array([[166, 120, 70], [230, 220, 140], [120, 190, 80], [20, 110, 30]], np.float32)
    rgb = np.stack([np.interp(ndvi, stops, ramp[:, c]) for c in range(3)]).astype(np.uint8)
    rgb[:, ndvi < 0] = np.array([40, 80, 160], np.uint8)[:, None]
    return rgb


# ESA WorldCover 2021 legend, the colours ESA publishes with the map.
LANDCOVER = {10: (0, 100, 0), 20: (255, 187, 34), 30: (255, 255, 76), 40: (240, 150, 255), 50: (250, 0, 0),
             60: (180, 180, 180), 70: (240, 240, 240), 80: (0, 100, 200), 90: (0, 150, 160), 95: (0, 207, 117),
             100: (250, 230, 160)}
_palette = np.zeros((256, 3), np.uint8)
for _code, _rgb in LANDCOVER.items():
    _palette[_code] = _rgb

PRODUCTS = {
    "s2-visual": {"glob": "*_visual.tif", "bands": (1, 2, 3), "nodata": 0, "resampling": Resampling.bilinear,
                  "render": lambda a: a, "title": "Sentinel-2 recent (10 m)",
                  "source": "Copernicus Sentinel-2 L2A true colour (TCI), least-cloudy scene per tile, via Element 84 Earth Search",
                  "attribution": "Contains modified Copernicus Sentinel data"},
    # Water is left transparent (near-infrared below 700; land is mostly above 2000): the composite
    # covers whole 1-degree tiles wherever there is land, so the sea showed as dark squares cut off at
    # the tile edges. Blue Marble's sea under it is continuous.
    "esa-rgb": {"glob": "*_S2RGBNIR.tif", "bands": (1, 2, 3, 4), "nodata": 0, "resampling": Resampling.bilinear,
                "render": lambda a: _stretch(a[:3], 4500), "water": lambda a: a[3] < 700,
                "title": "Sentinel-2 2021 cloud-free (10 m)",
                "source": "ESA WorldCover 2021 Sentinel-2 RGBNIR median composite, true colour"},
    "esa-false": {"glob": "*_S2RGBNIR.tif", "bands": (4, 1, 2), "nodata": 0, "resampling": Resampling.bilinear,
                  "render": lambda a: _stretch(a, 5500), "title": "Vegetation false colour, NIR-R-G (10 m)",
                  "source": "ESA WorldCover 2021 Sentinel-2 composite, near-infrared/red/green (vegetation shows red)"},
    "esa-ndvi": {"glob": "*_NDVI.tif", "bands": (2,), "nodata": 255, "resampling": Resampling.nearest,
                 "render": _ndvi, "title": "Vegetation index NDVI (10 m)",
                 "source": "ESA WorldCover 2021 Sentinel-2 NDVI, median"},
    "esa-landcover": {"glob": "*_Map.tif", "bands": (1,), "nodata": 0, "resampling": Resampling.nearest,
                      "render": lambda a: _palette[a[0]].transpose(2, 0, 1), "title": "Land cover 2021 (10 m)",
                      "source": "ESA WorldCover 10 m 2021 v200 land-cover map"},
}
for _p in PRODUCTS.values():
    _p.setdefault("attribution", "ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium")
_product: dict = {}


def _init(paths: list[str], product: str) -> None:
    _product.update(PRODUCTS[product])
    for p in paths:
        src = rasterio.open(p)
        _scenes.append((src, transform_bounds(src.crs, "EPSG:4326", *src.bounds)))


def cut(z: int, x: int, y: int) -> tuple[int, int, int, bytes | None]:
    return z, x, y, render(tile_bounds(z, x, y), _scenes)


def render(bounds: tuple[float, float, float, float], scenes: list) -> bytes | None:
    """One tile from the scenes covering it (first one wins, later ones fill its gaps)."""
    w, s, e, n = bounds
    bands, nodata = _product["bands"], _product["nodata"]
    raw = None
    for src, (sw, ss, se, sn) in scenes:
        if se < w or sw > e or sn < s or ss > n:
            continue
        part = np.full((len(bands), SIZE, SIZE), nodata, src.dtypes[0])
        reproject(rasterio.band(src, bands), part, src_nodata=nodata, dst_nodata=nodata,
                  dst_transform=from_bounds(w, s, e, n, SIZE, SIZE), dst_crs="EPSG:4326",
                  resampling=_product["resampling"])
        if raw is None:
            raw = part
        else:
            empty = (raw == nodata).all(axis=0)
            raw[:, empty] = part[:, empty]
        if not (raw == nodata).all(axis=0).any():
            break
    if raw is None or (raw == nodata).all():
        return None
    rgb = _product["render"](raw)
    empty = (raw == nodata).all(axis=0)
    if "water" in _product:
        empty |= _product["water"](raw)
    if empty.all():
        return None
    alpha = np.where(empty, 0, 255).astype(np.uint8)
    return encode(np.concatenate([rgb, alpha[None]]))


def _decode(data: bytes) -> np.ndarray:
    """Any tile as RGBA: a JPEG is opaque everywhere."""
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", rasterio.errors.NotGeoreferencedWarning)
        with MemoryFile(data) as mem, mem.open() as ds:
            a = ds.read()
    return a if a.shape[0] == 4 else np.concatenate([a, np.full((1, *a.shape[1:]), 255, np.uint8)])


def build(out: Path, *, src: Path, bbox: list[float], max_level: int, workers: int,
          product: str = "s2-visual", area: str = "Region") -> dict:
    out.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(out / "imagery.mbtiles")
    db.execute("CREATE TABLE IF NOT EXISTS tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB,"
               " PRIMARY KEY (zoom_level, tile_column, tile_row))")
    db.execute("CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT)")
    listing = src.parent / "listing.json"
    clouds = {}
    if listing.is_file():
        scenes = json.loads(listing.read_text(encoding="utf-8")).get("sentinel2_scenes", {})
        clouds = {f"{v['id']}_visual.tif": v["cloud"] for v in scenes.values()}
    paths = sorted((str(p) for p in src.glob(PRODUCTS[product]["glob"])), key=lambda p: clouds.get(Path(p).name, 100))
    # Resume only a build of the same inputs. A rebuild after new scenes or a new encoder used to
    # "resume" over the old file and keep every old tile - black edges and all - because moving the
    # file aside fails while the server has it open. Clearing in place works even then.
    inputs = json.dumps([OUTPUT_VERSION, product, max_level, bbox, [Path(p).name for p in paths]])
    row = db.execute("SELECT value FROM metadata WHERE name='inputs'").fetchone()
    if not row or row[0] != inputs:
        db.execute("DELETE FROM tiles")
        db.execute("INSERT OR REPLACE INTO metadata VALUES ('inputs', ?)", (inputs,))
        db.commit()
    have = lambda z: {(x, y) for x, y in db.execute("SELECT tile_column, tile_row FROM tiles WHERE zoom_level=?", (z,))}  # noqa: E731

    done = have(max_level)
    todo = [(max_level, x, y) for x, y in tiles_in(max_level, *bbox) if (x, y) not in done]
    log.info("level %d: %d tiles to cut from %d scenes, %d done", max_level, len(todo), len(paths), len(done))
    with ProcessPoolExecutor(workers, initializer=_init, initargs=(paths, product)) as pool:
        for i, (z, x, y, data) in enumerate(pool.map(cut, *zip(*todo), chunksize=16) if todo else [], 1):
            if data:
                db.execute("INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)", (z, x, y, data))
            if i % 500 == 0 or i == len(todo):
                db.commit()
                log.info("level %d: %d/%d", max_level, i, len(todo))

    pyramid(db, out / "imagery.mbtiles", max_level, workers)
    write_pack(out, bbox, max_level, len(paths), product, area)
    return {"tiles": db.execute("SELECT COUNT(*) FROM tiles").fetchone()[0], "scenes": len(paths), "max_level": max_level}


_read_db: sqlite3.Connection | None = None


def _parent(path: str, z: int, x: int, y: int) -> tuple[int, int, int, bytes | None]:
    """Tile z/x/y as the average of its four children at z+1 (read from the pack being built)."""
    global _read_db
    if _read_db is None:
        _read_db = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    big = np.zeros((4, 2 * SIZE, 2 * SIZE), np.float32)
    for i, (dx, dy) in enumerate(((0, 0), (1, 0), (0, 1), (1, 1))):
        row = _read_db.execute("SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?",
                               (z + 1, 2 * x + dx, 2 * y + dy)).fetchone()
        if row:
            big[:, dy * SIZE:(dy + 1) * SIZE, dx * SIZE:(dx + 1) * SIZE] = _decode(row[0])
    # Colour averaged over the pixels that HAVE data (weighted by alpha), so a coast does not
    # darken into the empty sea beside it; alpha is the share of the four that had data.
    q = big.reshape(4, SIZE, 2, SIZE, 2)
    weight = q[3].sum(axis=(1, 3))
    rgb = (q[:3] * q[3][None]).sum(axis=(2, 4)) / np.maximum(weight, 1)[None]
    alpha = q[3].mean(axis=(1, 3))
    small = np.concatenate([rgb, alpha[None]]).round().clip(0, 255).astype(np.uint8)
    return z, x, y, (encode(small) if small[3].max() else None)


def pyramid(db: sqlite3.Connection, path: Path, max_level: int, workers: int) -> None:
    """Every level above max_level, in parallel. Parents come from the children that exist rather than
    from the bounding box: for the planet the box is 33 million level-12 tiles, two thirds of them sea.
    Parents already present are kept, so a stopped run resumes within the level it was on."""
    db.execute("PRAGMA journal_mode=WAL")      # workers read while this process writes
    for z in range(max_level - 1, -1, -1):
        have = {(x, y) for x, y in db.execute("SELECT tile_column, tile_row FROM tiles WHERE zoom_level=?", (z,))}
        todo = sorted({(x // 2, y // 2) for x, y in db.execute(
            "SELECT tile_column, tile_row FROM tiles WHERE zoom_level=?", (z + 1,))} - have)
        with ProcessPoolExecutor(workers) as pool:
            for i, (pz, x, y, data) in enumerate(pool.map(
                    _parent, [str(path)] * len(todo), [z] * len(todo), *zip(*todo), chunksize=64) if todo else [], 1):
                if data:
                    db.execute("INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)", (pz, x, y, data))
                if i % 5000 == 0:
                    db.commit()
                    log.info("level %d: %d/%d", z, i, len(todo))
        db.commit()
        log.info("level %d built (%d new)", z, len(todo))
    # Back to a plain file: the apps open packs from a read-only mount, where SQLite cannot create the
    # -wal/-shm files a WAL database needs, so a WAL pack would fail to open there.
    db.execute("PRAGMA journal_mode=DELETE")


# ---- the planet, streamed: ESA WorldCover 2021 S2 composite read over HTTP, never stored -------------
# 19,000 one-degree COGs, 9.2 TB - more than the disk. Each worker takes one degree cell, reads the
# few files around it block by block (GDAL's cache holds the blocks a row of tiles shares) and returns
# that cell's finished tiles. Only the tiles are kept (~0.8 TB). A cell is committed with its tiles in
# one transaction, so a stopped build resumes at the first unfinished cell.
WC_BUCKET, WC_PREFIX = "esa-worldcover-s2", "rgbnir/2021/"
_remote: dict = {}
_open: dict = {}


def cell_of(name: str) -> tuple[int, int] | None:
    """South-west corner (lon, lat) of a WorldCover file name such as ..._N46E007_S2RGBNIR.tif."""
    m = re.search(r"_([NS])(\d{2})([EW])(\d{3})_", name)
    if not m:
        return None
    return (int(m[4]) * (1 if m[3] == "E" else -1), int(m[2]) * (1 if m[1] == "N" else -1))


def cell_tiles(z: int, lon: int, lat: int):
    """The level-z tiles whose CENTRE lies in the cell: every tile belongs to exactly one cell."""
    d = 180 / 2 ** z
    for y in range(math.floor((89 - lat) / d - 0.5) + 1, math.floor((90 - lat) / d - 0.5) + 1):
        for x in range(math.ceil((lon + 180) / d - 0.5), math.ceil((lon + 181) / d - 0.5)):
            yield x, y


def _init_remote(urls: dict, product: str) -> None:
    # Remote COG reading: no directory listing per open, merged range requests, retries, and a block
    # cache big enough for one row of tiles across a cell (12 blocks x 4 bands x 2 bytes x 1024^2 = 96 MB).
    # 512 MB made each worker ~1.5 GB and 40 of them filled 60 GB of RAM.
    os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
                      GDAL_HTTP_MERGE_CONSECUTIVE_RANGES="YES", GDAL_HTTP_MULTIPLEX="YES", GDAL_HTTP_MAX_RETRY="10",
                      GDAL_HTTP_RETRY_DELAY="5", GDAL_CACHEMAX="192", VSI_CACHE="TRUE")
    _product.update(PRODUCTS[product])
    _remote.update(urls)


def cut_cell(z: int, lon: int, lat: int) -> tuple[int, int, list, str | None]:
    try:
        around = {(lon + dx, lat + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)}
        for c in set(_open) - around:          # a worker walks the planet; keep only the 3x3 it needs
            _open.pop(c)[0].close()
        for c in around:
            if c in _remote and c not in _open:
                src = rasterio.open(_remote[c])
                _open[c] = (src, transform_bounds(src.crs, "EPSG:4326", *src.bounds))
        tiles = []
        for x, y in cell_tiles(z, lon, lat):
            w, s, e, n = tile_bounds(z, x, y)
            scenes = [_open[c] for c in {(math.floor(a), math.floor(b)) for a in (w, e - 1e-9) for b in (s, n - 1e-9)}
                      if c in _open]
            data = render((w, s, e, n), scenes) if scenes else None
            if data:
                tiles.append((x, y, data))
        return lon, lat, tiles, None
    except Exception as exc:  # network: the cell is not marked done, a re-run retries it
        return lon, lat, [], f"{exc}"


def build_planet(out: Path, *, max_level: int = 13, workers: int = 16, product: str = "esa-rgb",
                 bbox: list[float] | None = None) -> dict:
    """bbox limits the cells (a trial run on a small area); leave it out for the planet."""
    from concurrent.futures import FIRST_COMPLETED, wait
    from .planet_terrain import s3_list
    out.mkdir(parents=True, exist_ok=True)
    path = out / "imagery.mbtiles"
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE IF NOT EXISTS tiles (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_data BLOB,"
               " PRIMARY KEY (zoom_level, tile_column, tile_row))")
    db.execute("CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS cells_done (lon INTEGER, lat INTEGER, tiles INTEGER, PRIMARY KEY (lon, lat))")
    inputs = json.dumps([OUTPUT_VERSION, product, max_level, WC_BUCKET, WC_PREFIX])
    row = db.execute("SELECT value FROM metadata WHERE name='inputs'").fetchone()
    if not row or row[0] != inputs:
        db.executescript("DELETE FROM tiles; DELETE FROM cells_done;")
        db.execute("INSERT OR REPLACE INTO metadata VALUES ('inputs', ?)", (inputs,))
        db.commit()

    listing = out / "source-listing.json"
    if not listing.is_file():
        listing.write_text(json.dumps(s3_list(WC_BUCKET, WC_PREFIX)), encoding="utf-8")
    urls = {}
    for rel, e in json.loads(listing.read_text(encoding="utf-8")).items():
        c = cell_of(rel)
        if c and rel.endswith(".tif"):
            urls[c] = f"/vsicurl/https://{WC_BUCKET}.s3.amazonaws.com/{e['key']}"
    # Cells next to land are visited too: a tile centred in an empty sea cell can still overlap the coast.
    cells = {(lo + dx, la + dy) for lo, la in urls for dx in (-1, 0, 1) for dy in (-1, 0, 1)
             if -180 <= lo + dx < 180 and -90 <= la + dy < 90}
    if bbox:
        cells = {(lo, la) for lo, la in cells if bbox[0] <= lo < bbox[2] and bbox[1] <= la < bbox[3]}
    done = {(lo, la) for lo, la in db.execute("SELECT lon, lat FROM cells_done")}
    todo = sorted(cells - done, key=lambda c: (-c[1], c[0]))
    log.info("planet imagery: %d source files, %d cells, %d done, %d to do", len(urls), len(cells), len(done), len(todo))
    failed, finished = 0, 0
    # A bounded window of cells in flight: an ordered map would hold every finished cell (up to ~40 MB
    # of tiles each) in memory behind one slow download.
    with ProcessPoolExecutor(workers, initializer=_init_remote, initargs=(urls, product)) as pool:
        queue, running = iter(todo), set()
        while True:
            for lon, lat in queue:
                running.add(pool.submit(cut_cell, max_level, lon, lat))
                if len(running) >= 2 * workers:
                    break
            if not running:
                break
            ready, running = wait(running, return_when=FIRST_COMPLETED)
            for f in ready:
                lon, lat, tiles, error = f.result()
                finished += 1
                if error:
                    failed += 1
                    log.warning("cell %d,%d failed: %s", lon, lat, error)
                    continue
                db.executemany("INSERT OR REPLACE INTO tiles VALUES (?,?,?,?)", [(max_level, x, y, d) for x, y, d in tiles])
                db.execute("INSERT OR REPLACE INTO cells_done VALUES (?,?,?)", (lon, lat, len(tiles)))
                db.commit()
                if finished % 50 == 0:
                    log.info("cells %d/%d (%d failed)", finished, len(todo), failed)
    if failed:
        log.warning("%d cells failed; run again to retry them before the pyramid is built", failed)
        return {"cells": len(cells), "failed": failed}
    # Levels above are rebuilt whenever the cell set changed since they were made, else resumed.
    count = str(len(done) + len(todo))
    row = db.execute("SELECT value FROM metadata WHERE name='pyramid_cells'").fetchone()
    if row and row[0] != count:
        db.execute("DELETE FROM tiles WHERE zoom_level < ?", (max_level,))
        db.commit()
    pyramid(db, path, max_level, workers)
    db.execute("INSERT OR REPLACE INTO metadata VALUES ('pyramid_cells', ?)", (count,))
    db.commit()
    write_pack(out, [-180, -90, 180, 90], max_level, len(urls), product, "Planet")
    return {"cells": len(cells), "failed": 0, "tiles": db.execute("SELECT COUNT(*) FROM tiles").fetchone()[0]}


def write_pack(out: Path, bbox: list[float], max_level: int, scenes: int, product: str, area: str) -> None:
    p = PRODUCTS[product]
    esa = product.startswith("esa-")
    pack = {
        "format": "geoworkstation-pack/1", "id": out.name, "version": f"{product}, {scenes} source files",
        "layers": [{
            "key": out.name, "name": f"Satellite - {area} - {p['title']}",
            "kind": "xyz", "path": "{z}/{x}/{y}.jpg", "sort_order": -18,
            # True colour shows by default; the analysis products are switched on by hand.
            "visible": product in ("s2-visual", "esa-rgb"), "priority": 30,
            # rectangle: Cesium asks for nothing outside the area, so the globe beyond it stays Blue Marble.
            "config": {"tilingScheme": "geographic", "maximumLevel": max_level, "rectangle": bbox},
            "provenance": {
                "source": p["source"], "coverage_bbox": bbox, "attribution": p["attribution"],
                "license": {"id": "CC-BY-4.0", "name": "ESA WorldCover, CC BY 4.0", "url": "https://esa-worldcover.org/en/data-access"}
                if esa else {"id": "Copernicus-Sentinel", "name": "Copernicus Sentinel data, free and open (attribution)",
                             "url": "https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice"},
            },
        }],
    }
    (out / "pack.json").write_text(json.dumps(pack, indent=1), encoding="utf-8")
