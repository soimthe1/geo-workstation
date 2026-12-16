"""Cesium terrain in the `heightmap-1.0` format, written directly from the DEM.

Why heightmap-1.0 and not quantized-mesh: it is read natively by `CesiumTerrainProvider` (the
workstation already uses it), it is a fixed 65×65 grid that numpy writes in a few lines, and it
needs no external toolchain. The usual quantized-mesh tools are an unmaintained C++ build (ctb) and
its forks; carrying one into the air gap is a bigger approval than this file. A 30 m DSM sampled
on a 65-point grid at level 13 (~43 m spacing) is what the source supports anyway.

Format (per tile, little-endian): 65×65 uint16 heights, north row first, value = (h + 1000) × 5;
one child-mask byte (bit 0 SW, 1 SE, 2 NW, 3 NE); one water-mask byte (0 = land). Geographic
tiling scheme, TMS row numbering: level L has 2^(L+1) × 2^L tiles, row 0 at the south pole.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np

from .heights import Dem, Geoid, ellipsoidal

SIZE = 65


def tile_rect(x: int, y: int, level: int) -> tuple[float, float, float, float]:
    span = 180.0 / (1 << level)
    west, south = -180.0 + x * span, -90.0 + y * span
    return west, south, west + span, south + span


def tiles_over(bounds: tuple[float, float, float, float], level: int) -> list[tuple[int, int]]:
    w, s, e, n = bounds
    span = 180.0 / (1 << level)
    x0, x1 = int(math.floor((w + 180) / span)), int(math.ceil((e + 180) / span)) - 1
    y0, y1 = int(math.floor((s + 90) / span)), int(math.ceil((n + 90) / span)) - 1
    return [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]


def encode(heights: np.ndarray, child_mask: int, water: bytes = b"\0") -> bytes:
    """`water`: one byte (0 all land, 255 all water) or 256x256 bytes, north row first - Cesium reads
    whatever follows the child mask as the water mask, and draws its animated sea only where it is set."""
    if heights.shape != (SIZE, SIZE):
        raise ValueError("heightmap must be 65x65")
    v = np.clip(np.rint((heights + 1000.0) * 5.0), 0, 65535).astype("<u2")
    return v.tobytes() + bytes([child_mask & 0x0F]) + water


def decode(blob: bytes) -> tuple[np.ndarray, int]:
    """Inverse of encode (used by tests and by the post-build check)."""
    v = np.frombuffer(blob[: SIZE * SIZE * 2], dtype="<u2").reshape(SIZE, SIZE)
    return v.astype(np.float64) / 5.0 - 1000.0, blob[SIZE * SIZE * 2]


def sample_tile(dem: Dem, geoid: Geoid, x: int, y: int, level: int) -> np.ndarray:
    w, s, e, n = tile_rect(x, y, level)
    lon = np.linspace(w, e, SIZE)
    lat = np.linspace(n, s, SIZE)                        # north row first
    glon, glat = np.meshgrid(lon, lat)
    return ellipsoidal(dem, geoid, glon, glat).reshape(SIZE, SIZE)


def build(dem: Dem, geoid: Geoid, out: Path, max_level: int, attribution: str, version: str) -> dict:
    """Writes <out>/layer.json and <out>/<z>/<x>/<y>.terrain over the DEM's coverage."""
    bounds = dem.bounds()
    per_level = [set(tiles_over(bounds, lvl)) for lvl in range(max_level + 1)]
    per_level[0] |= {(0, 0), (1, 0)}                     # both roots must exist or half the globe is missing
    count = 0
    lo, hi = math.inf, -math.inf
    for level, tiles in enumerate(per_level):
        children = per_level[level + 1] if level < max_level else set()
        for x, y in sorted(tiles):
            mask = ((2 * x, 2 * y) in children) | ((2 * x + 1, 2 * y) in children) << 1 \
                | ((2 * x, 2 * y + 1) in children) << 2 | ((2 * x + 1, 2 * y + 1) in children) << 3
            heights = sample_tile(dem, geoid, x, y, level)
            lo, hi = min(lo, float(heights.min())), max(hi, float(heights.max()))
            path = out / str(level) / str(x) / f"{y}.terrain"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(encode(heights, mask))
            count += 1
    available = []
    for tiles in per_level:
        ranges = []
        for y in sorted({t[1] for t in tiles}):
            xs = sorted(t[0] for t in tiles if t[1] == y)
            start = prev = xs[0]
            for x in xs[1:] + [None]:
                if x is not None and x == prev + 1:
                    prev = x
                    continue
                ranges.append({"startX": start, "endX": prev, "startY": y, "endY": y})
                if x is not None:
                    start = prev = x
        available.append(ranges)
    layer = {
        "tilejson": "2.1.0", "name": "terrain", "version": "1.0.0", "format": "heightmap-1.0",
        "scheme": "tms", "projection": "EPSG:4326", "tiles": ["{z}/{x}/{y}.terrain?v={version}"],
        "minzoom": 0, "maxzoom": max_level, "bounds": list(bounds), "attribution": attribution,
        "available": available, "description": f"WGS84 ellipsoidal heights; build {version}",
    }
    (out / "layer.json").write_text(json.dumps(layer), encoding="utf-8")
    return {"tiles": count, "max_level": max_level, "bounds": list(bounds), "height_range_m": [lo, hi]}


def check(out: Path) -> None:
    """Post-build validation before anything can be published."""
    layer = json.loads((out / "layer.json").read_text(encoding="utf-8"))
    for level, ranges in enumerate(layer["available"]):
        for r in ranges:
            for x in range(r["startX"], r["endX"] + 1):
                for y in range(r["startY"], r["endY"] + 1):
                    p = out / str(level) / str(x) / f"{y}.terrain"
                    if not p.is_file() or p.stat().st_size != SIZE * SIZE * 2 + 2:
                        raise RuntimeError(f"terrain tile {level}/{x}/{y} missing or malformed")
