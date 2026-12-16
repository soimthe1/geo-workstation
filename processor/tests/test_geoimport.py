"""The geodata processor: what must be true before a transfer bundle may change what operators see.

Each test names the failure it prevents. Bundles here are built in-process with the same
Ed25519 / manifest rules as geodata-aggregator, so no network and no aggregator are needed.
"""
from __future__ import annotations

import base64
import hashlib
import json
import struct
import tarfile
import uuid
from pathlib import Path

import numpy as np
import pytest
import rasterio
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from rasterio.transform import from_origin

from geoimport import buildings, terrain
from geoimport.config import GEOID_GRID, Settings
from geoimport.heights import Dem, Geoid, HeightError, ellipsoidal
from geoimport.importer import import_bundle
from geoimport.verify import BundleRejected, verify_and_extract

needs_grid = pytest.mark.skipif(not GEOID_GRID.is_file(), reason="EGM2008 grid not installed (dev.ps1 geodata-setup)")


# --------------------------------------------------------------------------- geoid
@needs_grid
def test_geoid_matches_the_nga_check_point():
    """EGM2008 at 37 N, 119 W is -26.151 m (NGA test value). A silently skipped vertical shift
    - PROJ's ballpark fallback when a grid is missing - would put terrain metres to tens of metres off."""
    g = Geoid(GEOID_GRID)
    assert g.undulation(np.array([-119.0]), np.array([37.0]))[0] == pytest.approx(-26.151, abs=0.01)


@needs_grid
def test_geoid_matches_proj_with_only_best_transforms():
    pyproj = pytest.importorskip("pyproj")
    pyproj.datadir.append_data_dir(str(GEOID_GRID.parent))
    t = pyproj.Transformer.from_crs("EPSG:4326+3855", "EPSG:4979", always_xy=True, only_best=True)
    g = Geoid(GEOID_GRID)
    for lon, lat in [(7.4474, 46.948), (139.7, 35.7), (0.0, 0.0), (-70.5, -33.4)]:
        assert g.undulation(np.array([lon]), np.array([lat]))[0] == pytest.approx(t.transform(lon, lat, 0.0)[2], abs=0.005)


def test_a_missing_geoid_grid_is_an_error_not_a_no_op(tmp_path):
    with pytest.raises(HeightError, match="geoid grid"):
        Geoid(tmp_path / "missing.tif")


# --------------------------------------------------------------------------- fixtures
def _dem_tile(path: Path, value_at=lambda lon, lat: 10.0) -> Path:
    """A 1°×1° 1-arc-second-ish DEM tile N46E007 (coarser grid, same georeferencing as Copernicus)."""
    n = 361
    lon = 7 + (np.arange(n) + 0.5) / n
    lat = 47 - (np.arange(n) + 0.5) / n
    data = np.vectorize(value_at)(*np.meshgrid(lon, lat)).astype("float32")
    with rasterio.open(path, "w", driver="GTiff", width=n, height=n, count=1, dtype="float32",
                       crs="EPSG:4326", transform=from_origin(7, 47, 1 / n, 1 / n)) as ds:
        ds.write(data, 1)
    return path


class FlatGeoid:
    """N = +50 m everywhere (about right for the Alps): enough to prove the conversion happens and in which direction."""
    def undulation(self, lon, lat):
        return np.full(np.asarray(lon).shape, 50.0)


# --------------------------------------------------------------------------- terrain
def test_heightmap_encoding_round_trips_to_the_format_resolution():
    h = np.linspace(-500, 8800, 65 * 65).reshape(65, 65)
    back, mask = terrain.decode(terrain.encode(h, 0b1010))
    assert mask == 0b1010 and np.abs(back - h).max() <= 0.1 + 1e-9   # 1/5 m steps: at most half a step off


def test_terrain_is_ellipsoidal_and_tiles_are_complete(tmp_path):
    dem = Dem({"N46E007": _dem_tile(tmp_path / "dem.tif")})
    out = tmp_path / "t"
    info = terrain.build(dem, FlatGeoid(), out, 9, "test", "r1")
    terrain.check(out)
    level = 9
    x, y = terrain.tiles_over((7.5, 46.5, 7.5, 46.5), level)[0]
    heights, _ = terrain.decode((out / str(level) / str(x) / f"{y}.terrain").read_bytes())
    # DEM 10 m above the geoid, geoid 50 m above the ellipsoid: 60 m, not +10 (or -40) and never 0
    assert np.allclose(heights, 60.0, atol=0.2)
    layer = json.loads((out / "layer.json").read_text())
    assert layer["format"] == "heightmap-1.0" and len(layer["available"]) == level + 1
    assert info["bounds"] == [7, 46, 8, 47]


def test_outside_the_dem_is_sea_level_not_altitude_zero(tmp_path):
    dem = Dem({"N46E007": _dem_tile(tmp_path / "dem.tif")})
    h = ellipsoidal(dem, FlatGeoid(), np.array([10.0]), np.array([10.0]))
    assert h[0] == pytest.approx(50.0)


# --------------------------------------------------------------------------- buildings
def test_heights_are_classified_never_invented():
    assert buildings.classify(25.0, None, [{"dataset": "OpenStreetMap"}], 3.0)[1] == "reported"
    assert buildings.classify(25.0, None, [{"dataset": "Microsoft ML Buildings"}], 3.0)[1] == "modelled"
    h, status, _ = buildings.classify(None, 4, [{"dataset": "OpenStreetMap"}], 3.0)
    assert (h, status) == (12.0, "estimated_from_floors")
    assert buildings.classify(None, None, [], 3.0)[:2] == (3.0, "unknown")
    assert buildings.classify(None, None, [], 0)[0] is None            # "skip" mode


def test_b3dm_tables_end_on_8_byte_boundaries():
    """3D Tiles 1.0: misaligned tables make Cesium reject the tile with an opaque error."""
    pos = np.zeros((3, 3), dtype=np.float32)
    blob = buildings.b3dm(pos, pos, np.zeros(3), {"id": ["a"]}, 1)
    magic, version, total, ftj, ftb, btj, btb = struct.unpack("<4sIIIIII", blob[:28])
    assert magic == b"b3dm" and total == len(blob)
    assert (28 + ftj) % 8 == 0 and (28 + ftj + btj) % 8 == 0
    assert blob[28 + ftj + btj: 28 + ftj + btj + 4] == b"glTF"


# --------------------------------------------------------------------------- bundles
class Producer:
    """Just enough of geodata-aggregator to make signed contract bundles."""

    def __init__(self, key_id="test-key"):
        self.key = Ed25519PrivateKey.generate()
        self.key_id = key_id

    def trust_store(self, path: Path, **extra) -> Path:
        pub = self.key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
        path.write_text(json.dumps({"keys": [{"key_id": self.key_id, "algorithm": "Ed25519",
                                              "public_key": base64.b64encode(pub).decode(), "status": "active",
                                              "not_before": "2020-01-01T00:00:00Z", **extra}]}))
        return path

    def bundle(self, out_dir: Path, dem: Path, sequence=1, tamper=False) -> Path:
        report = b"# report\n"
        data = dem.read_bytes()
        manifest = {
            "contract": "geodata-bundle", "contract_version": "1.0", "bundle_id": str(uuid.uuid4()),
            "bundle_type": "baseline", "sequence": sequence, "previous_sequence": None,
            "baseline": {"baseline_id": "x", "baseline_sequence": sequence}, "created_at": "2026-10-14T06:00:00Z",
            "producer": {"id": "agg-test", "name": "geodata-aggregator", "version": "1.0.0"},
            "aoi": {"name": "t", "bbox": [7.4, 46.9, 7.5, 47.0], "global": False},
            "providers": {"copdem": {
                "required": True, "source": "s3", "coverage": "tiles", "dataset_version": "test",
                "from_state": None, "to_state": {"tiles": {}}, "crs": "EPSG:4326", "vertical_datum": "EGM2008",
                "vertical_crs": "EPSG:3855", "units": "metre", "surface_model": "DSM",
                "license": {"id": "x", "name": "x", "url": "x", "attribution": "x"},
                "tiles": {"requested": ["N46E007"], "included": ["N46E007"], "unchanged": [], "unavailable": [], "fallback": []},
                "record_counts": {"total": 1}}},
            "files": [{"path": "data/copdem/dem.tif", "provider": "copdem", "role": "data", "unit": "N46E007",
                       "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), "records": 1,
                       "media_type": "image/tiff", "upstream": {"last_modified": "x", "etag": "e", "product": "GLO-30"}}],
            "report_sha256": hashlib.sha256(report).hexdigest(),
        }
        mbytes = (json.dumps(manifest, indent=2) + "\n").encode()
        sig = json.dumps({"algorithm": "Ed25519", "key_id": self.key_id, "signed_file": "manifest.json",
                          "manifest_sha256": hashlib.sha256(mbytes).hexdigest(),
                          "signature": base64.b64encode(self.key.sign(mbytes)).decode()}).encode()
        if tamper:
            data = data[:-1] + bytes([data[-1] ^ 1])
        path = out_dir / f"geobundle-20261014-{sequence:06d}-baseline-c1.tar"
        with tarfile.open(path, "w") as tar:
            for name, blob in (("manifest.json", mbytes), ("manifest.sig", sig), ("REPORT.md", report),
                               ("data/copdem/dem.tif", data)):
                (out_dir / "src").mkdir(exist_ok=True)
                src = out_dir / "src" / name.replace("/", "_")
                src.write_bytes(blob)
                tar.add(src, arcname=name)
        return path


@pytest.fixture()
def env(tmp_path):
    producer = Producer()
    settings = Settings(public_base_url="/geodata", trust_store=producer.trust_store(tmp_path / "trust.json"),
                        max_bundle_gb=1, terrain_max_level=8, buildings_unknown_height="nominal",
                        buildings_nominal_height_m=3.0, buildings_cell_degrees=0.01, production=False,
                        root=tmp_path / "geodata")
    return producer, settings, _dem_tile(tmp_path / "dem.tif")


def test_a_signed_bundle_verifies(env, tmp_path):
    producer, settings, dem = env
    out = verify_and_extract(producer.bundle(tmp_path, dem), tmp_path / "x", settings)
    assert out["key_id"] == "test-key" and (tmp_path / "x" / "data/copdem/dem.tif").is_file()


def test_a_flipped_byte_is_rejected_by_checksum(env, tmp_path):
    producer, settings, dem = env
    with pytest.raises(BundleRejected) as exc:
        verify_and_extract(producer.bundle(tmp_path, dem, tamper=True), tmp_path / "x", settings)
    assert exc.value.code == "CHECKSUM_MISMATCH"


def test_a_bundle_from_an_unknown_key_is_rejected(env, tmp_path):
    _, settings, dem = env
    with pytest.raises(BundleRejected) as exc:
        verify_and_extract(Producer("stranger").bundle(tmp_path, dem), tmp_path / "x", settings)
    assert exc.value.code == "KEY_UNKNOWN"


def test_a_demo_key_is_refused_in_production(env, tmp_path):
    producer, settings, dem = env
    producer.trust_store(settings.trust_store, demo=True)
    settings.production = True
    with pytest.raises(BundleRejected) as exc:
        verify_and_extract(producer.bundle(tmp_path, dem), tmp_path / "x", settings)
    assert exc.value.code == "TRUST_STORE_INVALID"


@needs_grid
def test_import_builds_terrain_and_a_rejected_bundle_changes_nothing(env, tmp_path):
    producer, settings, dem = env
    good = import_bundle(settings, producer.bundle(tmp_path, dem, sequence=1))
    assert good["state"] == "ready" and "terrain-copdem" in good["layers"]
    built = sorted(p.name for p in (settings.layers / "terrain-copdem").iterdir())
    store_before = (settings.store / "copdem" / "current.json").read_text()

    bad_dir = tmp_path / "bad"
    bad_dir.mkdir()
    bad = import_bundle(settings, producer.bundle(bad_dir, dem, sequence=2, tamper=True))
    assert bad["state"] == "rejected" and bad["error"]["code"] == "CHECKSUM_MISMATCH" and bad["error"]["hint"]
    assert sorted(p.name for p in (settings.layers / "terrain-copdem").iterdir()) == built
    assert (settings.store / "copdem" / "current.json").read_text() == store_before

    again = import_bundle(settings, producer.bundle(tmp_path, dem, sequence=1))
    assert again["state"] == "ready"          # same file again: a no-op, not a second build
