"""The bundled world terrain: ETOPO 2022 15 arc-second surface elevation -> ellipsoidal heightmap-1.0.

Source: NOAA NCEI ETOPO 2022 v1, 15" (about 460 m) surface elevation, 288 netCDF tiles of 15°x15°
(public domain), pinned in processor/bundled-sources.lock.json and built by bundled.py.

Why the levels stop where they do: level 9 (~600 m between samples) already uses all the source has,
so it is built only inside an optional detail box; worldwide the build stops at level 8 (~1.2 km). Deeper
levels would only interpolate - four times the files per level for no new information. Detail where
it matters comes from imported Copernicus GLO-30 bundles, not from this layer.

Heights become ellipsoidal (EGM2008 added), so the sea sits at h = N (between about -105 m and +85 m around the world) and
this terrain agrees with imported Copernicus terrain where they meet. Sea vs land comes from Natural
Earth land polygons, not from "below zero", so land below sea level keeps its height.
"""
from __future__ import annotations

import json
import warnings
from pathlib import Path

import numpy as np
import rasterio
import rasterio.errors

from . import terrain
from .heights import Geoid

ATTRIBUTION = "NOAA NCEI ETOPO 2022 (public domain)"


# --------------------------------------------------------------------------- ETOPO 15 arc-second build
class Mosaic:
    """Orthometric heights from ETOPO 2022 15" netCDF tiles (15°×15°, 3600×3600), read lazily."""

    def __init__(self, files: list[Path]):
        self.cells: dict[tuple[int, int], Path] = {}
        for f in files:
            with rasterio.open(f) as ds:
                w, n = ds.transform.c, ds.transform.f
            self.cells[(int(round((n - 15 + 90) / 15)), int(round((w + 180) / 15)))] = f
        self._cache: dict[tuple[int, int], tuple[np.ndarray, object]] = {}

    def _load(self, key):
        if key not in self._cache:
            if len(self._cache) >= 3:          # 52 MB each; tiles are visited row by row
                self._cache.pop(next(iter(self._cache)))
            with rasterio.open(self.cells[key]) as ds:
                arr = ds.read(1).astype(np.float32)
                if ds.nodata is not None:
                    arr[arr == ds.nodata] = np.nan
                self._cache[key] = (arr, ds.transform)
        return self._cache[key]

    def sample(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        from .heights import _bilinear, _pixel
        lon, lat = lon.ravel(), lat.ravel()
        out = np.full(lon.shape, np.nan)
        rows = np.clip(((lat + 90) // 15).astype(int), 0, 11)
        cols = np.clip(((lon + 180) // 15).astype(int), 0, 23)
        for key in set(zip(rows.tolist(), cols.tolist())):
            if key not in self.cells:
                continue
            sel = (rows == key[0]) & (cols == key[1])
            arr, transform = self._load(key)
            out[sel] = _bilinear(arr, *_pixel(transform, lon[sel], lat[sel]))
        return out


def build_etopo(files: list[Path], land_geojson: Path, out: Path, geoid: Geoid, max_level: int = 8,
                detail_level: int | None = None, detail_bbox: tuple[float, float, float, float] | None = None) -> dict:
    """World terrain from ETOPO 2022 15": levels 0..max_level over land, detail_level inside detail_bbox.

    Sea vs land comes from Natural Earth land polygons, not from "below zero": the Dead Sea shore,
    Qattara and the Danakil are land below sea level and keep their real height; open water is set to
    the sea surface. Tiles that touch no land are not written (Cesium refines from the parent).
    """
    import shapely
    from shapely.geometry import box, shape
    from shapely.strtree import STRtree

    # The simplified Natural Earth rings self-intersect in places; repair once, keep polygons only.
    land_parts = [p for f in json.loads(land_geojson.read_text(encoding="utf-8"))["features"]
                  # make_valid returns a collection holding a MultiPolygon: unpack twice
                  for p in shapely.get_parts(shapely.get_parts(shapely.make_valid(shape(f["geometry"]))))
                  if p.geom_type == "Polygon" and not p.is_empty]
    tree = STRtree(land_parts)
    mosaic = Mosaic(files)
    top = detail_level if detail_level and detail_bbox else max_level

    def touches_land(x, y, level):
        return len(tree.query(box(*terrain.tile_rect(x, y, level)), predicate="intersects")) > 0

    present: list[set[tuple[int, int]]] = []
    for level in range(top + 1):
        if level <= max_level:
            candidates = ([(x, y) for x in range(2 << level) for y in range(1 << level)] if level == 0 else
                          [c for px, py in present[level - 1] for c in ((2 * px, 2 * py), (2 * px + 1, 2 * py),
                                                                         (2 * px, 2 * py + 1), (2 * px + 1, 2 * py + 1))])
        else:
            inside = set(terrain.tiles_over(detail_bbox, level))
            candidates = [c for px, py in present[level - 1] for c in ((2 * px, 2 * py), (2 * px + 1, 2 * py),
                          (2 * px, 2 * py + 1), (2 * px + 1, 2 * py + 1)) if c in inside]
        present.append({c for c in candidates if level == 0 or touches_land(*c, level)})

    lo, hi, count = np.inf, -np.inf, 0
    for level, tiles in enumerate(present):
        children = present[level + 1] if level < top else set()
        for x, y in sorted(tiles, key=lambda t: (t[1], t[0])):
            w, s, e, n = terrain.tile_rect(x, y, level)
            lon, lat = np.meshgrid(np.linspace(w, e, terrain.SIZE), np.linspace(n, s, terrain.SIZE))
            h = mosaic.sample(lon, lat)
            h = np.where(np.isnan(h), 0.0, h)
            near = tree.query(box(w, s, e, n), predicate="intersects")
            if len(near):
                land = np.zeros(lon.size, dtype=bool)
                for i in near:
                    land |= shapely.contains_xy(land_parts[i], lon.ravel(), lat.ravel())
                h = np.where((h > 0) | land, h, 0.0)
            else:
                h = np.zeros_like(h)
            h = h.reshape(terrain.SIZE, terrain.SIZE) + geoid.undulation(lon, lat).reshape(terrain.SIZE, terrain.SIZE)
            mask = ((2 * x, 2 * y) in children) | ((2 * x + 1, 2 * y) in children) << 1 \
                | ((2 * x, 2 * y + 1) in children) << 2 | ((2 * x + 1, 2 * y + 1) in children) << 3
            path = out / str(level) / str(x) / f"{y}.terrain"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(terrain.encode(h, mask))
            lo, hi, count = min(lo, float(h.min())), max(hi, float(h.max())), count + 1
    available = []
    for tiles in present:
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
    layer = {"tilejson": "2.1.0", "name": "world", "version": "1.0.0", "format": "heightmap-1.0", "scheme": "tms",
             "projection": "EPSG:4326", "tiles": ["{z}/{x}/{y}.terrain"], "minzoom": 0, "maxzoom": top,
             "bounds": [-180, -90, 180, 90], "attribution": ATTRIBUTION, "available": available,
             "description": f"ETOPO 2022 15 arc-second, WGS84 ellipsoidal heights (EGM2008); levels 0-{max_level} "
                            f"over land" + (f", {detail_level} inside {list(detail_bbox)}" if top > max_level else "")}
    (out / "layer.json").write_text(json.dumps(layer), encoding="utf-8")
    terrain.check(out)
    return {"tiles": count, "levels": top, "per_level": [len(t) for t in present], "height_range_m": [lo, hi]}
