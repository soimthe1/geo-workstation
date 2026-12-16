"""The planet terrain pack (terrain_pack.py). Each test names the failure it prevents."""
from __future__ import annotations

import gzip

import numpy as np
import rasterio
from rasterio.transform import from_origin

from geoimport import terrain, terrain_pack as tp
from geoimport.heights import Dem


class FlatGeoid:
    def undulation(self, lon, lat):
        return np.full(np.asarray(lon).shape, 50.0)


def dem_tile(path, lon, lat, height):
    with rasterio.open(path, "w", driver="GTiff", width=11, height=11, count=1, dtype="float32", crs="EPSG:4326",
                       transform=from_origin(lon, lat + 1, 0.1, 0.1)) as ds:
        ds.write(np.full((1, 11, 11), height, dtype="float32"))


def test_every_deep_tile_has_exactly_one_owner_and_its_parent_exists():
    """Two owners would build a tile twice (and race); none would leave a hole; a missing parent
    would make Cesium never reach the child."""
    units = {(7, 46), (8, 46), (7, 47)}
    owned = [t for u in sorted(units) for t in tp.owned_tiles(*u, units)]
    assert len(owned) == len(set(owned))
    for level in (11, 12, 13):
        for _, x, y in [t for t in owned if t[0] == level][:200]:
            assert (level - 1, x // 2, y // 2) in set(owned)


def test_a_square_builds_ellipsoidal_tiles_with_the_dem_heights(tmp_path):
    dem_tile(tmp_path / "a.tif", 7, 46, 100.0)
    tp._w.update(dem=Dem({"N46E007": tmp_path / "a.tif"}), geoid=FlatGeoid(), units={(7, 46)})
    r = tp.build_square(7, 46)
    assert r["unit"] == "N46E007" and len(r["tiles"]) > 2000
    deep = next(t for t in r["tiles"] if t[0] == 13 and terrain.tile_rect(t[1], t[2], 13)[0] > 7.1
                and terrain.tile_rect(t[1], t[2], 13)[1] > 46.1 and terrain.tile_rect(t[1], t[2], 13)[2] < 7.9)
    h, mask = terrain.decode(gzip.decompress(deep[3]))
    assert abs(h.mean() - 150.0) < 0.5 and mask == 0         # 100 m orthometric + 50 m geoid; no level 14
    shallow = next(t for t in r["tiles"] if t[0] == 9)
    assert terrain.decode(gzip.decompress(shallow[3]))[1] != 0  # level 9 says it has children


def test_availability_lists_finished_squares_as_few_rectangles():
    """A range per tile row would make layer.json tens of MB - read by every browser at start-up."""
    done = [(7, 46), (8, 46), (9, 46), (7, 47)]
    avail = tp.detail_availability(done)
    assert len(avail) == 5 and all(len(level) == 2 for level in avail)   # one run per 1 deg band
    span = 180.0 / (1 << 13)
    r = next(r for r in avail[-1] if r["startY"] <= (46.5 + 90) / span <= r["endY"])
    assert r["startX"] <= (7.01 + 180) / span and r["endX"] >= (9.99 + 180) / span


def test_sea_and_coast_get_a_water_mask_and_land_does_not(tmp_path):
    """Without a mask Cesium draws the sea as flat ground - no waves, no glint. Heights come back from
    a tile in 0.2 m steps, so sea level reads as +-0.1 m; testing for "at or below 0" striped the sea."""
    geoid = FlatGeoid()
    sea = np.full((65, 65), 50.0) + np.where(np.arange(65) % 2, 0.1, -0.1)   # noisy sea level
    assert tp.water(sea, 7, 133, 97, None, geoid) == b"\xff"
    assert tp.water(np.full((65, 65), 150.0), 7, 133, 97, None, geoid) == b"\x00"
    coast = np.full((65, 65), 50.0)
    coast[:, 40:] = 150.0                                                      # land to the east
    mask = np.frombuffer(tp.water(coast, 7, 133, 97, None, geoid), np.uint8).reshape(256, 256)
    assert mask[:, :100].all() and not mask[:, 200:].any()
    assert len(terrain.encode(coast, 0, mask.tobytes())) == 65 * 65 * 2 + 1 + 65536
