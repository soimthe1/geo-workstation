"""Planet terrain pack sources: Copernicus DEM GLO-30, with GLO-90 where 30 m is not public.

    python -m geoimport planet-terrain-fetch <dir>    download (parallel, resumable, MD5-checked)

The buckets are public (AWS Open Data, no account). GLO-30 is 26,450 tiles, ~590 GB; a few countries'
30 m tiles are withheld by the Copernicus programme, and GLO-90 fills exactly those. Ocean has no
tiles - the pack takes the seabed from ETOPO 2022.

The listing is saved as listing.json on the first run, so a resumed fetch downloads the same set
even if the bucket changes underneath it, and every file is checked against the listed size and,
where the bucket gives one, the MD5 in its ETag. A mismatch deletes the file so the next run fetches
it again: a corrupt tile here would become a cliff in every installation's terrain.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .bundled import _download

BUCKETS = {"30m": "copernicus-dem-30m", "90m": "copernicus-dem-90m"}
TILE_ID = re.compile(r"Copernicus_DSM_COG_\d+_(?P<id>[NS]\d\d_00_[EW]\d{3}_00)_DEM\.tif$")


def _list(bucket: str) -> dict[str, dict]:
    """tile id -> {key, size, etag} for every DEM GeoTIFF in a public bucket."""
    out, token = {}, None
    while True:
        query = {"list-type": "2", "max-keys": "1000", **({"continuation-token": token} if token else {})}
        for attempt in range(5):
            try:
                xml = urllib.request.urlopen(
                    f"https://{bucket}.s3.amazonaws.com/?{urllib.parse.urlencode(query)}", timeout=120).read().decode()
                break
            except OSError:
                if attempt == 4:
                    raise
        for key, etag, size in re.findall(r"<Key>([^<]+)</Key>.*?<ETag>([^<]+)</ETag>.*?<Size>(\d+)</Size>", xml, re.S):
            m = TILE_ID.search(key)
            if m:
                out[m["id"]] = {"key": key, "size": int(size), "etag": etag.replace("&quot;", "").strip('"')}
        token = (re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", xml) or [None, None])[1]
        if not token:
            return out


def sync_listing(src: Path, list_files) -> dict[str, dict]:
    """Re-list the source on every run and make the local copy match it (the monthly refresh).

    Files whose ETag changed, or which the source no longer has, are deleted here so that
    _fetch_one - which trusts any file of the right size - fetches the new version. Listing is a
    few dozen requests even for the planet, so doing it every time costs nothing. Offline, the
    last saved listing is used and nothing is deleted.
    """
    path = src / "listing.json"
    old = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    try:
        files = list_files()
    except OSError as exc:
        if not old:
            raise
        print(f"listing failed ({exc}); using the saved one", flush=True)
        return old
    if not files:
        raise RuntimeError("the source listed nothing; refusing to treat that as 'delete everything'")
    stale = [rel for rel, e in old.items() if rel not in files or files[rel]["etag"] != e["etag"]]
    for rel in stale:
        (src / rel).unlink(missing_ok=True)
    print(f"{len(files)} files listed, {len(set(files) - set(old))} new, {len(stale)} changed or withdrawn", flush=True)
    src.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(files, indent=0), encoding="utf-8")
    os.replace(tmp, path)
    return files


def listing(src: Path) -> dict[str, dict]:
    """The download set: every GLO-30 tile, plus GLO-90 for tile ids GLO-30 lacks."""
    def list_files():
        glo30, glo90 = _list(BUCKETS["30m"]), _list(BUCKETS["90m"])
        files = {f"30m/{i}.tif": {**v, "bucket": BUCKETS["30m"]} for i, v in glo30.items()}
        return files | {f"90m/{i}.tif": {**v, "bucket": BUCKETS["90m"]} for i, v in glo90.items() if i not in glo30}
    return sync_listing(src, list_files)


def s3_list(bucket: str, prefix: str) -> dict[str, dict]:
    """path below prefix -> {bucket, key, size, etag} for every object under a public bucket prefix."""
    files, token = {}, None
    while True:
        query = {"list-type": "2", "prefix": prefix, **({"continuation-token": token} if token else {})}
        xml = urllib.request.urlopen(
            f"https://{bucket}.s3.amazonaws.com/?{urllib.parse.urlencode(query)}", timeout=120).read().decode()
        for key, etag, size in re.findall(r"<Key>([^<]+)</Key>.*?<ETag>([^<]+)</ETag>.*?<Size>(\d+)</Size>", xml, re.S):
            if not key.endswith("/"):
                files[key[len(prefix):]] = {"bucket": bucket, "key": key, "size": int(size),
                                            "etag": etag.replace("&quot;", "").strip('"')}
        token = (re.search(r"<NextContinuationToken>([^<]+)</NextContinuationToken>", xml) or [None, None])[1]
        if not token:
            return files


def mirror(bucket: str, prefix: str, dest: Path, workers: int = 8) -> dict:
    """Every object under a public bucket prefix into dest/<path below prefix> (resumable, size/MD5-checked).

    For the datasets that are just "the published files, all of them" (Overture divisions, the ESA
    WorldCover map). Re-run = incremental update: only new or changed files are fetched.
    """
    files = sync_listing(dest, lambda: s3_list(bucket, prefix))
    print(f"s3://{bucket}/{prefix}: {len(files)} files, {sum(f['size'] for f in files.values()) / 1e9:.1f} GB", flush=True)
    with ThreadPoolExecutor(workers) as pool:
        failed = [e for e in pool.map(lambda item: _fetch_one(dest, *item), files.items()) if e]
    for e in failed:
        print(f"FAILED {e}", flush=True)
    return {"files": len(files), "failed": failed}


def _md5(path: Path) -> str:
    h = hashlib.md5()
    with path.open("rb") as fh:
        for block in iter(lambda: fh.read(1 << 22), b""):
            h.update(block)
    return h.hexdigest()


def _fetch_one(src: Path, rel: str, entry: dict) -> str | None:
    dest = src / rel
    try:
        if dest.is_file() and dest.stat().st_size == entry["size"]:
            return None  # verified when it was downloaded
        dest.parent.mkdir(parents=True, exist_ok=True)
        _download(f"https://{entry['bucket']}.s3.amazonaws.com/{entry['key']}", dest)
        # A multipart ETag ("...-N") is not an MD5 of the file; size is all we can check then.
        if dest.stat().st_size != entry["size"] or ("-" not in entry["etag"] and _md5(dest) != entry["etag"]):
            dest.unlink()
            return f"{rel}: size or MD5 differs from the bucket listing (removed, re-run to fetch again)"
        return None
    except Exception as exc:  # network: report and carry on, a re-run resumes
        return f"{rel}: {exc}"


def fetch(src: Path, workers: int = 8) -> dict:
    files = listing(src)
    total_gb = sum(e["size"] for e in files.values()) / 1e9
    print(f"{len(files)} tiles, {total_gb:.1f} GB", flush=True)
    failed, done = [], 0
    with ThreadPoolExecutor(workers) as pool:
        for error in pool.map(lambda item: _fetch_one(src, *item), files.items()):
            done += 1
            if error:
                failed.append(error)
                print(f"FAILED {error}", flush=True)
            if done % 250 == 0:
                print(f"{done}/{len(files)} checked, {len(failed)} failed", flush=True)
    return {"tiles": len(files), "gb": round(total_gb, 1), "failed": failed}
