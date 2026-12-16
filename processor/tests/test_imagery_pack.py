"""Imagery packs (imagery_pack.py). Each test names the failure it prevents."""
import numpy as np

from geoimport import imagery_pack as ip


def test_a_tile_with_gaps_is_transparent_there_and_a_full_tile_stays_jpeg():
    """Gaps were written as black JPEG: the sea outside ESA's land-only mosaic and the edges of
    satellite passes turned 30-40% of a regional build black instead of showing the base map beneath."""
    full = np.full((4, 256, 256), 120, np.uint8)
    full[3] = 255
    assert ip.encode(full)[:2] == bytes([0xFF, 0xD8])          # JPEG
    gappy = full.copy()
    gappy[3, :, 128:] = 0
    back = ip._decode(ip.encode(gappy))
    assert back[3, :, 200].max() == 0 and back[3, :, 10].min() == 255


def test_a_rebuild_from_new_inputs_drops_the_old_tiles(tmp_path):
    """A rebuild "resumed" over the old file (it could not be moved aside while the server held it
    open) and kept 35,000 old tiles with black edges under the new ones."""
    import sqlite3
    out = tmp_path / "pack"
    ip.build(out, src=tmp_path, bbox=[7, 46, 7.1, 46.1], max_level=3, workers=1)
    db = sqlite3.connect(out / "imagery.mbtiles")
    db.execute("INSERT INTO tiles VALUES (3, 0, 0, x'00')")
    db.commit()
    db.close()
    ip.build(out, src=tmp_path, bbox=[7, 46, 7.1, 46.1], max_level=2, workers=1)   # different inputs
    assert sqlite3.connect(out / "imagery.mbtiles").execute("SELECT COUNT(*) FROM tiles").fetchone()[0] == 0
