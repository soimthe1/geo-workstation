"""The monthly refresh must fetch what changed and nothing else - and never empty the disk."""
import pytest

from geoimport.planet_terrain import sync_listing


def entry(etag, size=3):
    return {"bucket": "b", "key": "k", "size": size, "etag": etag}


def test_changed_and_withdrawn_files_are_removed_unchanged_ones_kept(tmp_path):
    for name in ("same.tif", "changed.tif", "gone.tif"):
        (tmp_path / name).write_bytes(b"old")
    sync_listing(tmp_path, lambda: {"same.tif": entry("a"), "changed.tif": entry("b"), "gone.tif": entry("c")})

    sync_listing(tmp_path, lambda: {"same.tif": entry("a"), "changed.tif": entry("B2"), "new.tif": entry("d")})

    # A file of the right size is trusted by _fetch_one, so a changed one must be deleted to be refetched.
    assert sorted(p.name for p in tmp_path.glob("*.tif")) == ["same.tif"]


def test_an_empty_or_failed_listing_never_deletes_anything(tmp_path):
    (tmp_path / "a.tif").write_bytes(b"old")
    sync_listing(tmp_path, lambda: {"a.tif": entry("a")})

    with pytest.raises(RuntimeError):
        sync_listing(tmp_path, lambda: {})

    def offline():
        raise OSError("no network")
    assert sync_listing(tmp_path, offline) == {"a.tif": entry("a")}
    assert (tmp_path / "a.tif").exists()
