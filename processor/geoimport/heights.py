"""Heights: DEM sampling and the geoid-to-ellipsoid conversion.

Copernicus DEM heights are orthometric - metres above the EGM2008 geoid. Cesium terrain and 3D Tiles
are positioned in ellipsoidal height (WGS84, EPSG:4979). The two differ by the geoid undulation N,
which is about +50 m in the Alps and ranges from about -106 m to +85 m worldwide: h_ellipsoid = H_orthometric + N(lat, lon).

The conversion reads the EGM2008 grid directly and interpolates it here, deliberately not through a
PROJ pipeline: when PROJ cannot find a vertical grid it may fall back to a "ballpark" transform
that silently drops the vertical shift, which is exactly the "altitude zero is not the ground"
defect this project has shipped before. A missing grid file is an error here, never a no-op.
"""
from __future__ import annotations

import math
from functools import lru_cache
from pathlib import Path

import numpy as np
import rasterio


class HeightError(RuntimeError):
    pass


def _pixel(transform, lon, lat):
    """Fractional (col, row) of pixel CENTRES for a north-up grid (GDAL transforms address corners)."""
    lon = np.asarray(lon, dtype=np.float64)
    lat = np.asarray(lat, dtype=np.float64)
    return (lon - transform.c) / transform.a - 0.5, (lat - transform.f) / transform.e - 0.5


def _bilinear(arr: np.ndarray, col: np.ndarray, row: np.ndarray) -> np.ndarray:
    """Bilinear sample of arr at fractional pixel-centre coordinates (clamped to the array)."""
    h, w = arr.shape
    col = np.clip(col, 0, w - 1)
    row = np.clip(row, 0, h - 1)
    c0 = np.clip(np.floor(col).astype(np.int64), 0, max(w - 2, 0))
    r0 = np.clip(np.floor(row).astype(np.int64), 0, max(h - 2, 0))
    c1, r1 = np.minimum(c0 + 1, w - 1), np.minimum(r0 + 1, h - 1)
    fc, fr = col - c0, row - r0
    top = arr[r0, c0] * (1 - fc) + arr[r0, c1] * fc
    bottom = arr[r1, c0] * (1 - fc) + arr[r1, c1] * fc
    return top * (1 - fr) + bottom * fr


class Geoid:
    """EGM2008 undulation N(lat, lon) in metres, global (the 2.5' grid is ~150 MB as float32)."""

    def __init__(self, grid: Path):
        if not grid.is_file():
            raise HeightError(f"EGM2008 geoid grid {grid} not found - terrain cannot be converted to "
                              "ellipsoidal heights (the image bakes it in; in development run "
                              "`scripts/dev.ps1 geodata-setup`)")
        with rasterio.open(grid) as ds:
            self.data = ds.read(1)
            self.transform = ds.transform

    def undulation(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        return _bilinear(self.data, *_pixel(self.transform, lon, lat))


class Dem:
    """Orthometric heights from a set of 1°×1° DEM tiles (GLO-30 or GLO-90 mixed). NaN where none."""

    def __init__(self, tiles: dict[str, Path]):
        self.tiles = tiles                      # unit name ("N46E007") -> file

    @staticmethod
    def unit_of(lat: float, lon: float) -> str:
        la, lo = math.floor(lat), math.floor(lon)
        return f"{'N' if la >= 0 else 'S'}{abs(la):02d}{'E' if lo >= 0 else 'W'}{abs(lo):03d}"

    @lru_cache(maxsize=6)
    def _load(self, unit: str):
        with rasterio.open(self.tiles[unit]) as ds:
            arr = ds.read(1).astype(np.float64)
            if ds.nodata is not None:
                arr[arr == ds.nodata] = np.nan
            return arr, ds.transform

    def sample(self, lon: np.ndarray, lat: np.ndarray) -> np.ndarray:
        lon = np.asarray(lon, dtype=np.float64).ravel()
        lat = np.asarray(lat, dtype=np.float64).ravel()
        out = np.full(lon.shape, np.nan)
        keys = np.char.add(np.where(lat >= 0, "N", "S"), np.char.zfill(np.abs(np.floor(lat)).astype(int).astype(str), 2))
        keys = np.char.add(keys, np.char.add(np.where(lon >= 0, "E", "W"),
                                             np.char.zfill(np.abs(np.floor(lon)).astype(int).astype(str), 3)))
        for unit in np.unique(keys):
            if unit not in self.tiles:
                continue
            sel = keys == unit
            arr, transform = self._load(str(unit))
            out[sel] = _bilinear(arr, *_pixel(transform, lon[sel], lat[sel]))
        return out

    def bounds(self) -> tuple[float, float, float, float]:
        lats, lons = [], []
        for unit in self.tiles:
            lat = int(unit[1:3]) * (1 if unit[0] == "N" else -1)
            lon = int(unit[4:7]) * (1 if unit[3] == "E" else -1)
            lats.append(lat)
            lons.append(lon)
        return min(lons), min(lats), max(lons) + 1, max(lats) + 1


def ellipsoidal(dem: Dem, geoid: Geoid, lon: np.ndarray, lat: np.ndarray, *, sea_level_outside: bool = True) -> np.ndarray:
    """WGS84 ellipsoidal height. Outside DEM coverage: mean sea level (H = 0), i.e. h = N - never h = 0."""
    lon = np.asarray(lon, dtype=np.float64).ravel()
    lat = np.asarray(lat, dtype=np.float64).ravel()
    h = dem.sample(lon, lat)
    if sea_level_outside:
        h = np.where(np.isnan(h), 0.0, h)
    return h + geoid.undulation(lon, lat)
