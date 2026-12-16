"""Publishing imported geodata: the switch that decides what every operator sees.

Each test names the failure it prevents. SQLite stands in for PostGIS: map_sources has no
geometry, and the rules under test are about which row points where, not about the database.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import geodata
from app.core.config import Settings
from app.models.entities import MapSource


@pytest.fixture()
def db():
    engine = create_engine("sqlite://")
    MapSource.__table__.create(engine)
    with sessionmaker(bind=engine)() as session:
        yield session


def settings(**overrides) -> Settings:
    return Settings(_env_file=None, **overrides)


def release(root: Path, layer: str, name: str, kind: str = "terrain", complete: bool = True) -> None:
    base = root / "layers" / layer / name
    base.mkdir(parents=True)
    if kind == "terrain":
        (base / "layer.json").write_text(json.dumps({"available": [[{"startX": 0}]]}))
    else:
        (base / "cells").mkdir()
        (base / "cells" / "0_0.b3dm").write_bytes(b"b3dm")
        (base / "tileset.json").write_text(json.dumps({"root": {"children": [{"content": {"uri": "cells/0_0.b3dm"}}]}}))
    (base / "release.json").write_text(json.dumps({
        "layer": layer, "release": name, "kind": kind, "name": f"{layer} layer", "path": f"{layer}/{name}/",
        "provenance": {"attribution": "x", "style": {"color": "color('#fff')"}} if kind == "3dtiles" else {"attribution": "x"}}))
    if complete:
        (base / ".complete").write_text("done")


def test_a_half_built_release_is_never_published(db, tmp_path):
    """No .complete marker = the processor stopped part-way. Publishing it would show holes."""
    release(tmp_path, "terrain-copdem", "000001-aaaa")
    release(tmp_path, "terrain-copdem", "000002-bbbb", complete=False)
    geodata.publish(db, settings(), root=tmp_path)
    row = db.query(MapSource).one()
    assert row.url == "/geodata/terrain-copdem/000001-aaaa/"


def test_publishing_switches_the_address_and_keeps_the_operators_choices(db, tmp_path):
    release(tmp_path, "buildings-overture", "000001-aaaa", kind="3dtiles")
    geodata.publish(db, settings(), root=tmp_path)
    row = db.query(MapSource).one()
    row.visible, row.opacity, row.name = False, 0.4, "My buildings"
    db.commit()
    release(tmp_path, "buildings-overture", "000002-bbbb", kind="3dtiles")
    result = geodata.publish(db, settings(), root=tmp_path)
    row = db.query(MapSource).one()
    assert result["buildings-overture"].startswith("switched")
    assert row.url.endswith("000002-bbbb/tileset.json") and row.config["style"]
    assert (row.visible, row.opacity, row.name) == (False, 0.4, "My buildings")


def test_a_release_missing_files_on_disk_fails_and_changes_nothing(db, tmp_path):
    release(tmp_path, "buildings-overture", "000001-aaaa", kind="3dtiles")
    geodata.publish(db, settings(), root=tmp_path)
    release(tmp_path, "buildings-overture", "000002-bbbb", kind="3dtiles")
    (tmp_path / "layers/buildings-overture/000002-bbbb/cells/0_0.b3dm").unlink()
    with pytest.raises(geodata.PublishError):
        geodata.publish(db, settings(), root=tmp_path)
    assert db.query(MapSource).one().url.endswith("000001-aaaa/tileset.json")


def test_activate_goes_back_to_an_earlier_release(db, tmp_path):
    release(tmp_path, "terrain-copdem", "000001-aaaa")
    release(tmp_path, "terrain-copdem", "000002-bbbb")
    geodata.publish(db, settings(), root=tmp_path)
    geodata.publish(db, settings(), root=tmp_path, pin={"terrain-copdem": "000001-aaaa"})
    assert db.query(MapSource).one().url.endswith("000001-aaaa/")


def test_the_public_base_url_is_configuration(db, tmp_path):
    """Production may serve layers from an object store: the address must not be hard-coded."""
    release(tmp_path, "terrain-copdem", "000001-aaaa")
    geodata.publish(db, settings(geodata_public_base_url="http://tiles.internal/geo/"), root=tmp_path)
    assert db.query(MapSource).one().url == "http://tiles.internal/geo/terrain-copdem/000001-aaaa/"


def test_bundled_rows_are_seeded_once_and_keep_operator_choices(db, tmp_path):
    # An empty folder, not the real data/bundled: whatever packs this machine holds would be rows too.
    geodata.seed_bundled(db, settings(geodata_bundled_blue_marble=True), root=tmp_path)
    rows = db.query(MapSource).all()
    assert {r.config["bundled"] for r in rows} == {"terrain-world", "bluemarble-world", "bluemarble-detail"}
    world = next(r for r in rows if r.config["bundled"] == "terrain-world")
    world.visible = False
    db.commit()
    geodata.seed_bundled(db, settings(geodata_bundled_blue_marble=True), root=tmp_path)
    assert db.query(MapSource).count() == 3 and world.visible is False


def test_bundled_rows_can_be_switched_off_in_config(db, tmp_path):
    geodata.seed_bundled(db, settings(geodata_bundled_blue_marble=False), root=tmp_path)
    assert [r.config["bundled"] for r in db.query(MapSource).all()] == ["terrain-world"]
