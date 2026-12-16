"""Data packs: datasets copied into data/bundled one folder at a time (docs/DATA_PACKS.md).

Each test names the failure it prevents. The rule throughout is that a damaged or half-copied pack
costs that pack only - never start-up, and never another pack.
"""

from __future__ import annotations

import gzip
import json
import sqlite3
from pathlib import Path

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import geodata, packs
from app.core.config import Settings
from app.models.entities import MapSource


@pytest.fixture()
def db():
    engine = create_engine("sqlite://")
    MapSource.__table__.create(engine)
    with sessionmaker(bind=engine)() as session:
        yield session


@pytest.fixture()
def root(tmp_path, monkeypatch):
    monkeypatch.setattr(packs, "BUNDLED_DIR", tmp_path)
    packs.reset()
    yield tmp_path
    packs.reset()


def pack(root: Path, folder: str, layers: list[dict], **extra) -> Path:
    (root / folder).mkdir()
    (root / folder / "pack.json").write_text(json.dumps(
        {"format": packs.PACK_FORMAT, "id": folder, "version": "1", "layers": layers, **extra}))
    return root / folder


def shard(path: Path, tiles: dict[tuple[int, int, int], bytes]) -> None:
    with sqlite3.connect(path) as con:
        con.execute("CREATE TABLE tiles (zoom_level INT, tile_column INT, tile_row INT, tile_data BLOB)")
        con.executemany("INSERT INTO tiles VALUES (?,?,?,?)", [(*k, v) for k, v in tiles.items()])
    con.close()


TERRAIN = {"key": "terrain-cop30", "name": "Terrain - Copernicus planet", "kind": "terrain", "path": "",
           "priority": 20, "provenance": {"attribution": "Copernicus DEM"}}


def test_a_copied_pack_becomes_a_base_maps_row(db, root):
    pack(root, "terrain-cop30", [TERRAIN])
    geodata.seed_bundled(db, Settings(_env_file=None), root=root)
    row = next(r for r in db.query(MapSource).all() if r.config["bundled"] == "terrain-cop30")
    assert row.url == "/bundled/terrain-cop30/" and row.config["priority"] == 20
    assert row.config["provenance"]["pack"] == "terrain-cop30"


def test_a_site_path_layer_is_not_put_under_bundled(db, root):
    """The street map is drawn by a tile server at /streetmap; prefixing it with /bundled/<pack>/
    would send every tile request to a folder that has no tiles, and the layer would stay blank."""
    pack(root, "osm-planet", [{"key": "streetmap-liberty", "name": "Street map", "kind": "xyz",
                               "path": "/streetmap/styles/liberty/{z}/{x}/{y}.png"}])
    geodata.seed_bundled(db, Settings(_env_file=None), root=root)
    row = next(r for r in db.query(MapSource).all() if r.config["bundled"] == "streetmap-liberty")
    assert row.url == "/streetmap/styles/liberty/{z}/{x}/{y}.png"


def test_an_upgraded_pack_replaces_the_built_in_row_and_keeps_operator_choices(db, root):
    geodata.seed_bundled(db, Settings(_env_file=None), root=root)
    world = next(r for r in db.query(MapSource).all() if r.config["bundled"] == "terrain-world")
    world.visible, world.opacity = False, 0.5
    db.commit()
    pack(root, "terrain-world-v2", [{**TERRAIN, "key": "terrain-world", "name": "Terrain - World v2"}])
    geodata.seed_bundled(db, Settings(_env_file=None), root=root)
    assert world.url == "/bundled/terrain-world-v2/" and world.visible is False and world.opacity == 0.5


def test_a_broken_manifest_costs_that_pack_only(db, root):
    pack(root, "good", [TERRAIN])
    (root / "half-copied").mkdir()
    (root / "half-copied" / "pack.json").write_text('{"format": "geoworkstation-pack/1", "layers": [')
    pack(root, "no-name", [{"key": "x", "kind": "xyz", "path": ""}])
    assert [p["folder"] for p in packs.manifests(root)] == ["good"]


def test_shard_tiles_are_found_by_the_row_in_the_url(root):
    folder = pack(root, "sat", [])
    shard(folder / "a-world.mbtiles", {(0, 0, 0): b"world"})
    shard(folder / "b-detail.mbtiles", {(0, 0, 0): b"detail", (5, 3, 9): b"deep"})
    assert packs.shard_tile(folder, 5, 3, 9) == b"deep"
    assert packs.shard_tile(folder, 0, 0, 0) == b"detail"  # the detail shard wins where both have it
    assert packs.shard_tile(folder, 5, 3, 8) is None


def test_gzipped_terrain_is_sent_with_content_encoding(root):
    folder = pack(root, "terrain", [])
    shard(folder / "t.mbtiles", {(1, 2, 3): gzip.compress(b"heightmap")})
    response = packs.bundled_file("terrain", "1/2/3.terrain")
    assert response.headers["content-encoding"] == "gzip" and gzip.decompress(response.body) == b"heightmap"


def test_a_corrupt_shard_is_skipped_and_the_others_still_answer(root):
    folder = pack(root, "sat", [])
    (folder / "z-broken.mbtiles").write_bytes(b"this is not sqlite" * 100)
    shard(folder / "a-good.mbtiles", {(2, 1, 1): b"tile"})
    assert packs.shard_tile(folder, 2, 1, 1) == b"tile"


def test_loose_tiles_still_work_and_nothing_outside_the_pack_is_served(root):
    folder = pack(root, "bluemarble", [])
    (folder / "0" / "0").mkdir(parents=True)
    (folder / "0" / "0" / "0.jpg").write_bytes(b"jpeg")
    (root / "secret.txt").write_text("no")
    assert packs.bundled_file("bluemarble", "0/0/0.jpg").path.name == "0.jpg"
    for args in (("..", "secret.txt"), ("bluemarble", "../secret.txt"), ("bluemarble", "../../secret.txt"), ("nope", "0/0/0.jpg")):
        with pytest.raises(HTTPException):
            packs.bundled_file(*args)


def test_a_3d_tileset_is_served_from_a_file_shard_with_its_b3dm_gzipped(root):
    """A planet-sized buildings pack is one .mbtiles file, not millions of loose b3dm files."""
    folder = pack(root, "buildings-arabia", [])
    with sqlite3.connect(folder / "buildings.mbtiles") as con:
        con.execute("CREATE TABLE files (path TEXT PRIMARY KEY, data BLOB)")
        con.execute("INSERT INTO files VALUES (?, ?)", ("N24E054/tileset.json", b'{"asset":{}}'))
        con.execute("INSERT INTO files VALUES (?, ?)", ("N24E054/5433_2446.b3dm", gzip.compress(b"b3dm....")))
    con.close()
    shard(folder / "a-tiles.mbtiles", {(0, 0, 0): b"tile"})  # a tile shard alongside must not break it
    assert packs.bundled_file("buildings-arabia", "N24E054/tileset.json").body == b'{"asset":{}}'
    b3dm = packs.bundled_file("buildings-arabia", "N24E054/5433_2446.b3dm")
    assert b3dm.headers["content-encoding"] == "gzip" and gzip.decompress(b3dm.body) == b"b3dm...."
    with pytest.raises(HTTPException):
        packs.bundled_file("buildings-arabia", "N24E054/missing.b3dm")
