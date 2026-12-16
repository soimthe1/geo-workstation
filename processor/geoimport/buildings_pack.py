"""The planet buildings pack: Overture buildings as one hierarchical 3D Tiles set in one file.

    python -m geoimport overture-fetch <src dir>          the buildings theme, ~280 GB, resumable
    python -m geoimport buildings-pack <out dir> --src <src dir> [--bbox w,s,e,n] [--first w,s,e,n]
                                       [--workers 4] [--dem <copernicus-dem dir>]

The theme is downloaded once rather than read over the network square by square: a planet build
reads every byte of it anyway, and reading 512 Parquet footers across the Atlantic per worker took
longer than building a square.

Built square by square (1 deg x 1 deg). Each square reads only the row groups that overlap it,
builds its buildings with the same rules as an imported
bundle (buildings.py: height_status, base from the DSM ring + EGM2008), and is committed to
`buildings.mbtiles` before the next starts - so the run can be stopped at any point and resumes with
the next unfinished square. `--first` puts a region at the front of the queue so it is usable while
the rest of the planet is still building.

Tiles, coarse to fine, so a viewer only ever loads what is near the camera:
  tileset.json            the planet: one child per square that has buildings
  <square>/tileset.json   a square (geometricError 1000): 0.1 deg blocks
                          block (geometricError 150): its 0.01 deg cells
  <square>/<x>_<y>.b3dm   a cell (~1 km): the buildings, gzip-compressed

A square is only built once its DEM tile is on disk: without it every base would fall back to sea
level, and inland cities (Zermatt is 1,600 m up) would be built underground. Squares with no DEM tile
at all are sea, where the sea-level base is right.
"""
from __future__ import annotations

import gzip
import json
import logging
import math
import os
import re
import sqlite3
import time
import urllib.request
from collections import defaultdict
from concurrent.futures import FIRST_COMPLETED, ProcessPoolExecutor, wait
from pathlib import Path

from . import buildings
from .heights import Dem, Geoid

log = logging.getLogger(__name__)

BUCKET = "overturemaps-us-west-2"
CELL_DEG, BLOCK_CELLS = 0.01, 10           # a b3dm is 0.01 deg; a block is 10 x 10 of them
SQUARE_ERROR, BLOCK_ERROR = 1000.0, 150.0  # metres: blocks appear within ~40 km, buildings within ~6 km
NOMINAL_M = 3.0
ATTRIBUTION = "© OpenStreetMap contributors, Overture Maps Foundation"


def latest_release() -> str:
    xml = urllib.request.urlopen(
        f"https://{BUCKET}.s3.amazonaws.com/?list-type=2&delimiter=/&prefix=release/", timeout=60).read().decode()
    releases = sorted(re.findall(r"<Prefix>release/([^/<]+)/</Prefix>", xml))
    if not releases:
        raise RuntimeError("no Overture releases listed")
    return releases[-1]


def fetch(src: Path, release: str = "latest", workers: int = 8) -> dict:
    """Download the release's buildings theme into src/<release>/ (parallel, resumable, size-checked)."""
    from concurrent.futures import ThreadPoolExecutor
    from .planet_terrain import _fetch_one
    release = latest_release() if release == "latest" else release
    base = src / release
    listing_path = base / "listing.json"
    if listing_path.is_file():
        files = json.loads(listing_path.read_text(encoding="utf-8"))
    else:
        prefix, token, files = f"release/{release}/theme=buildings/type=building/", None, {}
        while True:
            q = f"?list-type=2&prefix={prefix}" + (f"&continuation-token={urllib.request.quote(token)}" if token else "")
            xml = urllib.request.urlopen(f"https://{BUCKET}.s3.amazonaws.com/{q}", timeout=120).read().decode()
            for key, etag, size in re.findall(r"<Key>([^<]+)</Key>.*?<ETag>([^<]+)</ETag>.*?<Size>(\d+)</Size>", xml, re.S):
                if key.endswith(".parquet") or "part-" in key:
                    files[Path(key).name] = {"bucket": BUCKET, "key": key, "size": int(size),
                                             "etag": etag.replace("&quot;", "").strip('"')}
            token = (re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", xml) or [None, None])[1]
            if not token:
                break
        base.mkdir(parents=True, exist_ok=True)
        _write_atomic(listing_path, json.dumps(files, indent=0))
    log.info("Overture %s buildings: %d files, %.1f GB", release, len(files), sum(f["size"] for f in files.values()) / 1e9)
    failed, done = [], 0
    with ThreadPoolExecutor(workers) as pool:
        for error in pool.map(lambda item: _fetch_one(base, *item), files.items()):
            done += 1
            if error:
                failed.append(error)
                log.warning("FAILED %s", error)
            if done % 25 == 0:
                log.info("%d/%d checked, %d failed", done, len(files), len(failed))
    return {"release": release, "files": len(files), "failed": failed}


def extract(src: Path, bbox: list[float], release: str = "latest") -> dict:
    """A region of the buildings theme as one local file, for a regional pack - one streaming pass,
    reading only the row groups that overlap the region instead of downloading the planet.

    The file is listed in listing.json only once it is completely written, so `local_release`
    never builds from a half-written extract."""
    import pyarrow.compute as pc
    import pyarrow.dataset as ds
    import pyarrow.fs as fs
    import pyarrow.parquet as pq
    release = latest_release() if release == "latest" else release
    base = src / release
    base.mkdir(parents=True, exist_ok=True)
    name = "region_" + "_".join(f"{v:g}" for v in bbox) + ".parquet"
    if (base / "listing.json").is_file() and name in json.loads((base / "listing.json").read_text(encoding="utf-8")):
        return {"release": release, "file": str(base / name), "already": True}
    w, s, e, n = bbox
    filt = ((pc.field("bbox", "xmin") < e) & (pc.field("bbox", "xmax") > w)
            & (pc.field("bbox", "ymin") < n) & (pc.field("bbox", "ymax") > s))
    dataset = ds.dataset(f"{BUCKET}/release/{release}/theme=buildings/type=building/",
                         filesystem=fs.S3FileSystem(anonymous=True, region="us-west-2"), format="parquet")
    tmp, rows, started = base / (name + ".part"), 0, time.time()
    writer = None
    for batch in dataset.to_batches(filter=filt, columns=buildings.COLUMNS + ["bbox"], batch_size=65536):
        if batch.num_rows == 0:
            continue
        writer = writer or pq.ParquetWriter(tmp, batch.schema, compression="zstd")
        writer.write_batch(batch)
        rows += batch.num_rows
        if rows % 1_000_000 < batch.num_rows:
            log.info("%d buildings extracted (%.0f s)", rows, time.time() - started)
    if writer is None:
        raise SystemExit(f"no Overture buildings in {bbox}")
    writer.close()
    os.replace(tmp, base / name)
    _write_atomic(base / "listing.json", json.dumps({name: {"size": (base / name).stat().st_size}}))
    return {"release": release, "file": str(base / name), "buildings": rows, "seconds": round(time.time() - started)}


def local_release(src: Path) -> tuple[str, Path]:
    """The newest fully downloaded release under src (every listed file present at its listed size)."""
    for base in sorted((p for p in src.iterdir() if (p / "listing.json").is_file()), reverse=True):
        files = json.loads((base / "listing.json").read_text(encoding="utf-8"))
        if all((base / name).is_file() and (base / name).stat().st_size == f["size"] for name, f in files.items()):
            return base.name, base
    raise SystemExit(f"no complete Overture download under {src} - run: python -m geoimport overture-fetch {src}")


def square_key(lon: int, lat: int) -> str:
    return Dem.unit_of(lat + 0.5, lon + 0.5)


def dem_state(dem_dir: Path) -> tuple[dict[str, Path], set[str]]:
    """(downloaded tiles by unit, every unit the DEM has at all). 30 m wins over 90 m."""
    listed = json.loads((dem_dir / "listing.json").read_text(encoding="utf-8")) if (dem_dir / "listing.json").is_file() else {}
    unit = lambda rel: re.sub(r"^(\w)(\d\d)_00_(\w)(\d{3})_00$", r"\1\2\3\4", Path(rel).stem)  # noqa: E731
    have: dict[str, Path] = {}
    for res in ("90m", "30m"):
        for tif in (dem_dir / res).glob("*.tif"):
            have[unit(tif.name)] = tif
    return have, {unit(rel) for rel in listed}


# ------------------------------------------------------------------ worker side (one per process)
_w: dict = {}


def _init(source: str, dem_tiles: dict[str, str], geoid_grid: str) -> None:
    import pyarrow.dataset as ds
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    dataset = ds.dataset(sorted(str(p) for p in Path(source).glob("*") if p.name != "listing.json"), format="parquet")
    fragments = list(dataset.get_fragments())
    # Footers once per worker; after this, choosing a square's row groups is local arithmetic.
    for f in fragments:
        f.ensure_complete_metadata()
    _w.update(fragments=fragments, dem=Dem({k: Path(v) for k, v in dem_tiles.items()}), geoid=Geoid(Path(geoid_grid)))


def _table(lon: int, lat: int):
    """The buildings OWNED by a square - bbox centre inside it - as one Arrow table (compact)."""
    import pyarrow as pa
    import pyarrow.compute as pc
    filt = ((pc.field("bbox", "xmin") + pc.field("bbox", "xmax") >= 2 * lon)
            & (pc.field("bbox", "xmin") + pc.field("bbox", "xmax") < 2 * (lon + 1))
            & (pc.field("bbox", "ymin") + pc.field("bbox", "ymax") >= 2 * lat)
            & (pc.field("bbox", "ymin") + pc.field("bbox", "ymax") < 2 * (lat + 1)))
    # Row-group pruning works on plain comparisons, so prune by overlap and own by centre after.
    m = 0.05
    prune = ((pc.field("bbox", "xmin") < lon + 1 + m) & (pc.field("bbox", "xmax") > lon - m)
             & (pc.field("bbox", "ymin") < lat + 1 + m) & (pc.field("bbox", "ymax") > lat - m))
    tables = []
    for f in _w["fragments"]:
        sub = f.subset(prune)
        if sub.row_groups:
            for attempt in range(4):
                try:
                    tables.append(sub.to_table(filter=prune & filt, columns=buildings.COLUMNS + ["bbox"]))
                    break
                except OSError:
                    if attempt == 3:
                        raise
                    time.sleep(5 * (attempt + 1))
    return pa.concat_tables(tables) if tables else None


def build_square(lon: int, lat: int) -> dict:
    """One square: {key, files: [(path, bytes)], region, stats}. Runs in a worker.

    Built 0.1 deg block by block: only one block's buildings are ever Python objects at once. A
    dense square (Milan, an Indian district) is a million footprints; as dicts all at once that
    was several GB per worker and took the whole machine down twice."""
    import numpy as np
    import pyarrow.compute as pc
    key = square_key(lon, lat)
    stats: dict[str, int] = defaultdict(int)
    files, blocks = [], defaultdict(list)
    table = _table(lon, lat)
    if table is not None and table.num_rows:
        bbox = table.column("bbox")
        x = (pc.struct_field(bbox, "xmin").to_numpy() + pc.struct_field(bbox, "xmax").to_numpy()) / 2
        y = (pc.struct_field(bbox, "ymin").to_numpy() + pc.struct_field(bbox, "ymax").to_numpy()) / 2
        block_of = np.floor(x / (CELL_DEG * BLOCK_CELLS)).astype(np.int64) * 100_000 + np.floor(y / (CELL_DEG * BLOCK_CELLS)).astype(np.int64)
        for block in np.unique(block_of):
            rows = table.take(np.flatnonzero(block_of == block)).to_pylist()
            cells = buildings.cell_items(rows, cell_deg=CELL_DEG, unknown="nominal", nominal_m=NOMINAL_M, stats=stats)
            for (cx, cy), items in sorted(cells.items()):
                built = buildings.build_cell(cx, cy, items, cell_deg=CELL_DEG, dem=_w["dem"], geoid=_w["geoid"],
                                             uri=f"{cx}_{cy}.b3dm")
                if built:
                    files.append((f"{key}/{cx}_{cy}.b3dm", gzip.compress(built[0], 6)))
                    blocks[(cx // BLOCK_CELLS, cy // BLOCK_CELLS)].append(built[1])
    if not blocks:
        return {"key": key, "files": [], "region": None, "stats": dict(stats)}
    nodes = [{"boundingVolume": {"region": buildings.union([c["boundingVolume"]["region"] for c in leaves])},
              "geometricError": BLOCK_ERROR, "refine": "ADD", "children": leaves} for leaves in blocks.values()]
    region = buildings.union([b["boundingVolume"]["region"] for b in nodes])
    tileset = {"asset": {"version": "1.0", "generator": "geoimport"}, "geometricError": SQUARE_ERROR,
               "root": {"boundingVolume": {"region": region}, "geometricError": SQUARE_ERROR, "refine": "ADD",
                        "children": nodes}}
    files.append((f"{key}/tileset.json", json.dumps(tileset, separators=(",", ":")).encode()))
    stats["cells"] = len(files) - 1
    return {"key": key, "files": files, "region": region, "stats": dict(stats)}


# ------------------------------------------------------------------ main process
def _open(out: Path) -> sqlite3.Connection:
    out.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(out / "buildings.mbtiles")
    # Rollback journal, not WAL: a killed WAL build leaves committed squares in a -wal side file,
    # which a read-only reader never sees and a folder copy easily leaves behind. With DELETE every
    # commit is in buildings.mbtiles itself - the pack is always exactly one file.
    db.execute("PRAGMA journal_mode=DELETE")
    db.execute("CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, data BLOB)")
    db.execute("CREATE TABLE IF NOT EXISTS squares (key TEXT PRIMARY KEY, region TEXT, stats TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT)")
    return db


def _write_atomic(path: Path, text: str) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8")
    # Windows refuses to replace a file another process has open - the app probing pack.json, or a
    # virus scanner - and that killed a regional build mid-run. It is always momentary: retry.
    for attempt in range(20):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:
            if attempt == 19:
                raise
            time.sleep(0.5)


def write_index(db: sqlite3.Connection, out: Path, release: str, bbox: list[float]) -> dict:
    """The planet tileset and pack.json, from what is committed. Rewritten after every square, so a
    copy of the folder taken mid-build is a consistent, smaller pack - never a broken one."""
    squares = [(k, json.loads(r), json.loads(s)) for k, r, s in db.execute("SELECT key, region, stats FROM squares")]
    built = [(k, r) for k, r, _ in squares if r]
    totals: dict[str, int] = defaultdict(int)
    for _, _, s in squares:
        for name, value in s.items():
            totals[name] += value
    if built:
        tileset = {"asset": {"version": "1.0", "generator": "geoimport"}, "geometricError": 1e6,
                   "root": {"boundingVolume": {"region": buildings.union([r for _, r in built])},
                            "geometricError": 1e6, "refine": "ADD",
                            "children": [{"boundingVolume": {"region": r}, "geometricError": SQUARE_ERROR,
                                          "content": {"uri": f"{k}/tileset.json"}} for k, r in built]}}
        _write_atomic(out / "tileset.json", json.dumps(tileset, separators=(",", ":")))
    pack = {
        "format": "geoworkstation-pack/1", "id": out.name, "version": f"overture {release}",
        "layers": [{
            # Keyed by the pack folder, so a regional pack and a later planet pack are separate rows.
            "key": out.name, "name": f"Buildings - {out.name.removeprefix('buildings-').title()} (Overture)", "kind": "3dtiles",
            "path": "tileset.json", "sort_order": 10, "visible": True, "priority": 10,
            "config": {"style": buildings.STYLE},
            "provenance": {
                "source": f"Overture Maps buildings, release {release}", "release_date": release,
                "coverage_bbox": bbox, "attribution": ATTRIBUTION,
                "license": {"id": "ODbL-1.0 and others", "name": "Overture Maps data - licence per feature",
                            "url": "https://docs.overturemaps.org/attribution/"},
                "result": {**dict(totals), "squares_built": len(built), "squares_done": len(squares)},
                "height_rules": {"unknown": f"no height data: nominal {NOMINAL_M} m block",
                                 "modelled": "height from a machine-learning dataset",
                                 "reported": "height from OpenStreetMap / Esri Community Maps",
                                 "estimated_from_floors": "num_floors x 3.0 m"},
                "vertical_datum_output": "WGS84 ellipsoidal height; base = Copernicus DSM ring + EGM2008",
            },
        }],
    }
    if built:  # a pack.json without a tileset would be listed as present and fail to load
        _write_atomic(out / "pack.json", json.dumps(pack, indent=1))
    return {"squares_done": len(squares), "squares_built": len(built), **dict(totals)}


def build(out: Path, *, src: Path, bbox: list[float], first: list[float] | None, dem_dir: Path, geoid_grid: Path,
          workers: int) -> dict:
    release, source = local_release(src)
    db = _open(out)
    held = db.execute("SELECT value FROM metadata WHERE name='release'").fetchone()
    if held and held[0] != release:
        raise SystemExit(f"{out} was built from Overture {held[0]} but {src} now holds {release}; "
                         "build the new release into a new folder (one pack = one release)")
    db.execute("INSERT OR REPLACE INTO metadata VALUES ('release', ?)", (release,))
    db.commit()

    have, exists = dem_state(dem_dir)
    done = {k for (k,) in db.execute("SELECT key FROM squares")}
    w, s, e, n = (int(math.floor(v)) if i < 2 else int(math.ceil(v)) for i, v in enumerate(bbox))
    todo, waiting = [], []
    for lat in range(s, n):
        for lon in range(w, e):
            key = square_key(lon, lat)
            if key in done:
                continue
            (todo if key in have or key not in exists else waiting).append((lon, lat))
    if first:
        fw, fs_, fe, fn = first
        todo.sort(key=lambda p: not (fw <= p[0] + 0.5 <= fe and fs_ <= p[1] + 0.5 <= fn))
    log.info("Overture %s: %d squares to build, %d waiting for their DEM tile, %d done", release, len(todo), len(waiting), len(done))

    started, count = time.time(), 0
    with ProcessPoolExecutor(workers, initializer=_init,
                             initargs=(str(source), {k: str(v) for k, v in have.items()}, str(geoid_grid))) as pool:
        queue = iter(todo)
        running = {pool.submit(build_square, *p): p for p in [next(queue, None) for _ in range(workers * 2)] if p}
        while running:
            finished, _ = wait(running, return_when=FIRST_COMPLETED)
            for fut in finished:
                lon, lat = running.pop(fut)
                try:
                    result = fut.result()
                except Exception as exc:  # one bad square must not stop the planet; it is retried next run
                    log.warning("square %s failed, will retry next run: %s", square_key(lon, lat), exc)
                else:
                    with db:
                        db.executemany("INSERT OR REPLACE INTO files VALUES (?, ?)", result["files"])
                        db.execute("INSERT OR REPLACE INTO squares VALUES (?, ?, ?)",
                                   (result["key"], json.dumps(result["region"]), json.dumps(result["stats"])))
                    count += 1
                    summary = write_index(db, out, release, bbox)
                    log.info("%s: %d buildings in %d cells | %d/%d squares this run, %.0f s",
                             result["key"], sum(result["stats"].get(k, 0) for k in ("reported", "modelled", "estimated_from_floors", "unknown")),
                             result["stats"].get("cells", 0), count, len(todo), time.time() - started)
                nxt = next(queue, None)
                if nxt:
                    running[pool.submit(build_square, *nxt)] = nxt
    summary = write_index(db, out, release, bbox)
    db.close()
    return {**summary, "waiting_for_dem": len(waiting)}
