"""The pack server must serve the packs with nothing else running: no database, no config file."""
import json
import sqlite3

from fastapi.testclient import TestClient

from app import pack_server, packs


def test_serves_a_shard_tile_and_lists_the_pack_without_a_database(tmp_path, monkeypatch):
    pack = tmp_path / "satellite-test"
    pack.mkdir()
    (pack / "pack.json").write_text(json.dumps({"format": "geoworkstation-pack/1", "layers": [
        {"key": "satellite-test", "name": "Satellite", "kind": "xyz", "path": "{z}/{x}/{y}.jpg"}]}))
    db = sqlite3.connect(pack / "imagery.mbtiles")
    db.execute("CREATE TABLE tiles (zoom_level, tile_column, tile_row, tile_data)")
    db.execute("INSERT INTO tiles VALUES (3, 4, 2, ?)", (b"\xff\xd8jpeg",))
    db.commit()
    db.close()
    monkeypatch.setattr(packs, "BUNDLED_DIR", tmp_path)
    packs.reset()
    client = TestClient(pack_server.app)

    tile = client.get("/bundled/satellite-test/3/4/2.jpg")
    assert tile.status_code == 200 and tile.content == b"\xff\xd8jpeg" and tile.headers["content-type"] == "image/jpeg"
    assert client.get("/bundled/satellite-test/3/4/9.jpg").status_code == 404
    assert [p["folder"] for p in client.get("/packs").json()] == ["satellite-test"]
    assert client.get("/healthz").json() == {"status": "ok"}
