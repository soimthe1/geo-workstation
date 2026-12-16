"""Data packs: each dataset in data/bundled/ is a folder that is copied, upgraded or removed on its own.

A pack folder holds its data - loose tiles, or `.mbtiles` shards for planet-sized sets - and a
`pack.json` naming the Base-maps rows it provides (docs/DATA_PACKS.md). Everything here is
defensive: a pack that is half-copied, has a broken manifest or a corrupt shard is reported and
skipped, and never stops the backend or another pack from working.

A pack row is keyed by its folder name, so renaming a pack folder makes a new row (Rescan).

Shards are SQLite files in the MBTiles layout (`tiles(zoom_level, tile_column, tile_row,
tile_data)`), with one difference: `tile_row` is stored exactly as it appears in the request URL. Our
builders write both XYZ imagery and TMS terrain, and storing the URL's own row means no layer ever
needs to know which way to flip it.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import threading
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, Response

from app.core.config import BUNDLED_DIR

logger = logging.getLogger(__name__)

PACK_FORMAT = "geoworkstation-pack/1"

CONTENT_TYPES = {
    "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png", "webp": "image/webp",
    "terrain": "application/octet-stream", "b3dm": "application/octet-stream",
    "pbf": "application/x-protobuf", "json": "application/json",
}


def manifests(root: Path = BUNDLED_DIR) -> list[dict]:
    """Every pack.json under root, each annotated with its folder. Broken ones are logged and left out."""
    found = []
    for path in sorted(root.glob("*/pack.json")) if root.is_dir() else []:
        try:
            doc = json.loads(path.read_text(encoding="utf-8"))
            # Version 1 of the manifest under any product prefix: a rebranded installation's packs
            # ("<brand>-pack/1") are the same format and must not vanish from the panel.
            if not str(doc.get("format", "")).endswith("-pack/1") or not isinstance(doc.get("layers"), list):
                raise ValueError(f"not a {PACK_FORMAT} manifest")
            for layer in doc["layers"]:
                for field in ("key", "name", "kind", "path"):
                    if not isinstance(layer.get(field), str):
                        raise ValueError(f"layer without '{field}'")
            found.append({**doc, "folder": path.parent.name})
        except Exception as error:
            logger.warning("Ignoring data pack %s: %s", path.parent.name, error)
    return found


# One read-only connection per shard per thread: FastAPI runs sync routes in a thread pool, and an
# sqlite3 connection must not be shared between threads.
_local = threading.local()
_shard_lists: dict[str, list[Path]] = {}


def reset() -> None:
    """Forget cached shard lists, so packs copied in while running are found (Rescan)."""
    _shard_lists.clear()
    _local.__dict__.clear()


def _shards(folder: Path) -> list[Path]:
    key = str(folder)
    if key not in _shard_lists:
        # Newest name last is the builders' convention for "more detailed"; search that first so a
        # detail shard overrides the world shard where both hold the same tile.
        _shard_lists[key] = sorted(folder.glob("*.mbtiles"), reverse=True) if folder.is_dir() else []
    return _shard_lists[key]


def _connection(shard: Path) -> sqlite3.Connection | None:
    cache = _local.__dict__.setdefault("connections", {})
    if shard not in cache:
        try:
            # Read-only but not `immutable`: on the build PC a pack is served while it is still being
            # built, and immutable=1 would read a half-written page as if it were final.
            cache[shard] = sqlite3.connect(f"{shard.resolve().as_uri()}?mode=ro", uri=True)
        except sqlite3.Error as error:
            logger.warning("Cannot open shard %s: %s", shard, error)
            cache[shard] = None
    return cache[shard]


def _lookup(folder: Path, sql: str, args: tuple) -> bytes | None:
    # ponytail: linear scan over shards, one indexed lookup each; fine for tens of shards, index by
    # zoom/bounds from the metadata table if a pack ever has hundreds.
    for shard in _shards(folder):
        db = _connection(shard)
        if db is None:
            continue
        try:
            row = db.execute(sql, args).fetchone()
        except sqlite3.OperationalError as error:
            if str(error).startswith("no such table"):
                continue  # a tile shard has no files table and vice versa - not damage
            logger.warning("Shard %s unreadable, skipped: %s", shard, error)
            _local.__dict__["connections"][shard] = None
            continue
        except sqlite3.Error as error:
            logger.warning("Shard %s unreadable, skipped: %s", shard, error)
            _local.__dict__["connections"][shard] = None
            continue
        if row:
            return row[0]
    return None


def shard_tile(folder: Path, z: int, x: int, y: int) -> bytes | None:
    return _lookup(folder, "SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?", (z, x, y))


def shard_file(folder: Path, path: str) -> bytes | None:
    """Any other file a pack keeps in a shard (`files(path, data)`): a 3D tileset's json and b3dm."""
    return _lookup(folder, "SELECT data FROM files WHERE path=?", (path,))


router = APIRouter()


@router.get("/bundled/{pack}/{path:path}")
def bundled_file(pack: str, path: str):
    """A file of a pack: a z/x/y tile from its tile shards, any other path from its file shards, else
    the loose file on disk. 404 - never an error page - when none has it."""
    folder = (BUNDLED_DIR / pack).resolve()
    if folder.parent != BUNDLED_DIR.resolve():
        raise HTTPException(404)
    ext = path.rpartition(".")[2].lower()
    parts = path.split("/")
    data = None
    if len(parts) == 3 and parts[0].isdigit() and parts[1].isdigit() and parts[2].partition(".")[0].isdigit():
        data = shard_tile(folder, int(parts[0]), int(parts[1]), int(parts[2].partition(".")[0]))
    if data is None and ".." not in parts:
        data = shard_file(folder, path)
    if data is not None:
        # Heightmaps and b3dm are written gzip-compressed into shards to halve planet sizes.
        gz = data[:2] == b"\x1f\x8b" and ext in ("terrain", "b3dm", "pbf")
        # An imagery pack stores a tile with gaps as PNG (transparent) under the layer's one .jpg
        # address; say what the bytes are rather than what the extension claims.
        media = "image/png" if data[:4] == b"\x89PNG" else CONTENT_TYPES.get(ext, "application/octet-stream")
        return Response(data, media_type=media,
                        headers={"Content-Encoding": "gzip"} if gz else None)
    file = (folder / path).resolve()
    if file.is_file() and folder in file.parents:
        return FileResponse(file, media_type=CONTENT_TYPES.get(ext))
    raise HTTPException(404)
