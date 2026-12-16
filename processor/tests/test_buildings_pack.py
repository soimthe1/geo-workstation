"""The planet buildings pack (buildings_pack.py), without the network: Overture rows are synthetic.

Each test names the failure it prevents.
"""
from __future__ import annotations

import gzip
import json
import sqlite3

import numpy as np
import shapely
from shapely.geometry import box

from geoimport import buildings_pack as bp
from geoimport.heights import Dem


class FlatGeoid:
    def undulation(self, lon, lat):
        return np.full(np.asarray(lon).shape, 50.0)


def row(i: int, lon: float, lat: float, height=None) -> dict:
    return {"id": f"b{i}", "geometry": shapely.to_wkb(box(lon, lat, lon + 0.0002, lat + 0.0002)), "height": height,
            "num_floors": None, "is_underground": False, "sources": [{"dataset": "OpenStreetMap"}],
            "names": None, "class": None, "subtype": None,
            "bbox": {"xmin": lon, "xmax": lon + 0.0002, "ymin": lat, "ymax": lat + 0.0002}}


def test_a_square_builds_a_hierarchy_block_by_block(monkeypatch):
    import pyarrow as pa
    rows = [row(1, 7.401, 46.401, 20.0), row(2, 7.951, 46.951), row(3, 7.402, 46.402)]
    monkeypatch.setattr(bp, "_table", lambda lon, lat: pa.Table.from_pylist(rows))
    monkeypatch.setitem(bp._w, "dem", Dem({}))
    monkeypatch.setitem(bp._w, "geoid", FlatGeoid())
    result = bp.build_square(7, 46)
    assert result["key"] == "N46E007"
    paths = dict(result["files"])
    tileset = json.loads(paths["N46E007/tileset.json"])
    blocks = tileset["root"]["children"]
    assert len(blocks) == 2 and all(b["geometricError"] == bp.BLOCK_ERROR for b in blocks)
    leaves = [leaf for b in blocks for leaf in b["children"]]
    # the leaf uri is relative to the square's tileset, and that file is in the pack
    assert all(f"N46E007/{leaf['content']['uri']}" in paths for leaf in leaves)
    assert gzip.decompress(paths[f"N46E007/{leaves[0]['content']['uri']}"])[:4] == b"b3dm"
    assert result["stats"]["reported"] == 1 and result["stats"]["unknown"] == 2


def test_a_building_is_owned_by_exactly_one_cell_by_its_bbox_centre():
    """Square and block filters use the bbox centre; if cells used the polygon centroid instead, a
    building near an edge could be built twice or not at all."""
    from collections import defaultdict
    from shapely.geometry import Polygon
    from geoimport import buildings
    # An L: a block in cell 700 with a thin arm reaching into 701. Centroid is in 5400, but the
    # bbox centre (7.0101) - which the square and block filters use - is in 5401.
    poly = Polygon([(7.0090, 46.0001), (7.0098, 46.0001), (7.0098, 46.0004), (7.0112, 46.0004),
                    (7.0112, 46.0005), (7.0090, 46.0005)])
    assert poly.centroid.x < 7.01
    r = {**row(1, 0, 0, 5.0), "geometry": shapely.to_wkb(poly),
         "bbox": {"xmin": 7.0090, "xmax": 7.0112, "ymin": 46.0001, "ymax": 46.0005}}
    cells = buildings.cell_items([r], cell_deg=0.01, unknown="nominal", nominal_m=3, stats=defaultdict(int))
    assert list(cells) == [(701, 4600)]


def test_a_footprint_whose_ring_splits_in_two_still_gets_a_base(monkeypatch):
    """GEOS can return a MultiPolygon from buffering a real footprint; a real square failed
    on exactly that with "'MultiPolygon' object has no attribute 'exterior'"."""
    from types import SimpleNamespace
    from shapely.geometry import MultiPolygon
    from geoimport import buildings
    split = SimpleNamespace(buffer=lambda *a, **k: MultiPolygon([box(0, 0, 1, 1), box(2, 2, 2.1, 2.1)]))
    x, y = buildings._ring_points(split, 46.0)
    assert len(x) == 12 and x.max() <= 1 and y.max() <= 1  # the ring of the larger piece


def test_the_index_and_manifest_only_appear_once_something_is_built(tmp_path):
    """A pack.json with no tileset behind it would be listed as present and then fail to load."""
    db = bp._open(tmp_path)
    db.execute("INSERT INTO squares VALUES (?, ?, ?)", ("N00E000", "null", json.dumps({"skipped_invalid_geometry": 1})))
    bp.write_index(db, tmp_path, "2026-09-23.1", [-180, -90, 180, 90])
    assert not (tmp_path / "pack.json").exists()
    db.execute("INSERT INTO squares VALUES (?, ?, ?)", ("N46E007", json.dumps([0.9, 0.4, 0.95, 0.43, -40, 200]),
                                                       json.dumps({"reported": 5, "unknown": 7})))
    summary = bp.write_index(db, tmp_path, "2026-09-23.1", [-180, -90, 180, 90])
    pack = json.loads((tmp_path / "pack.json").read_text())
    tileset = json.loads((tmp_path / "tileset.json").read_text())
    assert pack["format"] == "geoworkstation-pack/1" and pack["layers"][0]["path"] == "tileset.json"
    assert pack["layers"][0]["provenance"]["result"]["reported"] == 5
    assert tileset["root"]["children"][0]["content"]["uri"] == "N46E007/tileset.json"
    assert summary["squares_built"] == 1 and summary["squares_done"] == 2
    db.close()


def test_a_finished_square_is_never_rebuilt_on_resume(tmp_path, monkeypatch):
    db = bp._open(tmp_path)
    db.execute("INSERT INTO squares VALUES ('N46E007', 'null', '{}')")
    db.commit()
    db.close()
    monkeypatch.setattr(bp, "local_release", lambda src: ("r1", src))
    monkeypatch.setattr(bp, "dem_state", lambda d: ({}, set()))
    built = []

    class Pool:  # runs inline, records which squares were asked for
        def __init__(self, *a, **k): pass
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def submit(self, fn, lon, lat):
            from concurrent.futures import Future
            built.append(bp.square_key(lon, lat))
            f = Future(); f.set_result({"key": bp.square_key(lon, lat), "files": [], "region": None, "stats": {}})
            return f

    monkeypatch.setattr(bp, "ProcessPoolExecutor", Pool)
    bp.build(tmp_path, src=tmp_path, bbox=[7, 46, 9, 47], first=None, dem_dir=tmp_path, geoid_grid=tmp_path, workers=1)
    assert built == ["N46E008"]
    with sqlite3.connect(tmp_path / "buildings.mbtiles") as con:
        assert con.execute("SELECT value FROM metadata WHERE name='release'").fetchone()[0] == "r1"


def test_a_half_downloaded_release_is_never_built_from(tmp_path):
    """Building from a partial download would silently leave whole countries without buildings."""
    import pytest
    rel = tmp_path / "2026-09-23.1"
    rel.mkdir()
    (rel / "listing.json").write_text(json.dumps({"a.parquet": {"size": 3}, "b.parquet": {"size": 3}}))
    (rel / "a.parquet").write_bytes(b"abc")
    with pytest.raises(SystemExit):
        bp.local_release(tmp_path)
    (rel / "b.parquet").write_bytes(b"abc")
    assert bp.local_release(tmp_path) == ("2026-09-23.1", rel)
