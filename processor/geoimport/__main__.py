"""python -m geoimport <command>

  import <bundle.tar> ...   verify and process bundles (resumes an interrupted import)
  import-intake             every .tar in data/geodata/intake not yet imported, oldest sequence first
  status                    every import and its state
  bundled-fetch <dir>       download the pinned sources of the bundled data (resumable, hash-checked)
  bundled-lock <dir>        record their sizes + SHA-256 in processor/bundled-sources.lock.json (once)
  bundled-build <dir> <out> build terrain-world/ + bluemarble/ into <out> (data/bundled)
  planet-terrain-fetch <dir>  Copernicus DEM GLO-30 (+ GLO-90 fill) for the planet terrain pack, ~590 GB
  overture-fetch <dir> [--release R]   the Overture buildings theme (default latest), ~280 GB, resumable
  overture-extract <dir> --bbox w,s,e,n   just one region of it, as one local file (a regional pack)
  s3-mirror <bucket> <prefix> <dir>      every file under a public S3 prefix (resumable, size/MD5-checked)
  terrain-pack <out> [--dem dir] [--world dir] [--first w,s,e,n] [--workers 3]
                            planet terrain: Copernicus 30 m levels 9-13 over ETOPO 0-8, one resumable pack
  buildings-pack <out> [--src dir] [--bbox w,s,e,n] [--first w,s,e,n] [--workers 4] [--dem dir]
                            Overture buildings as one resumable 3D Tiles pack (default: the planet)
  imagery-planet <out> [--workers 16] [--max-level 13] [--bbox w,s,e,n]
                            planet satellite pack streamed from ESA WorldCover S2 (9.2 TB read, ~0.8 TB kept)
  world-terrain-etopo <nc dir> <land.geojson> <out> [--max-level 8] [--detail-level 9 --detail-bbox w,s,e,n]
                            just the world terrain, with other levels / detail box (bundled-build uses 8 + 9)

Publishing is the backend's job (python -m app.geodata publish): this program never touches the
database or what operators currently see.
"""
from __future__ import annotations

import json
import logging
import sys
from pathlib import Path

from .config import load
from .importer import import_bundle


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if argv[:1] in (["bundled-fetch"], ["bundled-lock"]) and len(argv) == 2:
        from . import bundled
        print(json.dumps((bundled.fetch if argv[0] == "bundled-fetch" else bundled.write_lock)(Path(argv[1])), indent=1))
        return 0
    if argv[:1] == ["planet-terrain-fetch"] and len(argv) == 2:
        from . import planet_terrain
        result = planet_terrain.fetch(Path(argv[1]))
        print(json.dumps(result, indent=1))
        return 1 if result["failed"] else 0
    if argv[:1] == ["s3-mirror"] and len(argv) == 4:
        from . import planet_terrain
        result = planet_terrain.mirror(argv[1], argv[2], Path(argv[3]))
        return 1 if result["failed"] else 0
    if argv[:1] == ["overture-fetch"] and len(argv) in (2, 4):
        from .buildings_pack import fetch as fetch_overture
        # --release pins one: a pack is built from exactly one release, so continuing a pack means
        # fetching the release it was started on, not whatever Overture published since.
        result = fetch_overture(Path(argv[1]), release=argv[3] if len(argv) == 4 and argv[2] == "--release" else "latest")
        print(json.dumps(result, indent=1))
        return 1 if result["failed"] else 0
    if argv[:1] == ["terrain-pack"] and len(argv) >= 2:
        from .config import GEOID_GRID, GEODATA_ROOT
        from .terrain_pack import build as build_terrain
        opts = dict(zip(argv[2::2], argv[3::2]))
        print(json.dumps(build_terrain(
            Path(argv[1]), dem_dir=Path(opts.get("--dem", GEODATA_ROOT / "world-sources" / "copernicus-dem")),
            world=Path(opts.get("--world", GEODATA_ROOT.parent / "bundled" / "terrain-world")), geoid_grid=GEOID_GRID,
            first=[float(v) for v in opts["--first"].split(",")] if "--first" in opts else None,
            workers=int(opts.get("--workers", 3)),
        ), indent=1))
        return 0
    if argv[:1] == ["streetmap-config"] and len(argv) == 2:
        from .streetmap import configure
        print(json.dumps(configure(Path(argv[1])), indent=1))
        return 0
    if argv[:1] == ["overture-extract"] and len(argv) == 4 and argv[2] == "--bbox":
        from .buildings_pack import extract
        print(json.dumps(extract(Path(argv[1]), [float(x) for x in argv[3].split(",")]), indent=1))
        return 0
    if argv[:1] == ["buildings-pack"] and len(argv) >= 2:
        from .buildings_pack import build as build_buildings
        from .config import GEOID_GRID, GEODATA_ROOT
        opts = dict(zip(argv[2::2], argv[3::2]))
        box = lambda v: [float(x) for x in v.split(",")]  # noqa: E731
        print(json.dumps(build_buildings(
            Path(argv[1]), src=Path(opts.get("--src", GEODATA_ROOT / "world-sources" / "overture-buildings")),
            bbox=box(opts.get("--bbox", "-180,-90,180,90")),
            first=box(opts["--first"]) if "--first" in opts else None,
            dem_dir=Path(opts.get("--dem", GEODATA_ROOT / "world-sources" / "copernicus-dem")),
            geoid_grid=GEOID_GRID, workers=int(opts.get("--workers", 4)),
        ), indent=1))
        return 0
    if argv[:1] == ["terrain-water"] and len(argv) == 4 and argv[2] == "--bbox":
        from .config import GEOID_GRID, GEODATA_ROOT
        from .terrain_pack import add_water
        print(json.dumps(add_water(Path(argv[1]), bbox=[float(x) for x in argv[3].split(",")],
                                   dem_dir=GEODATA_ROOT / "world-sources" / "copernicus-dem", geoid_grid=GEOID_GRID), indent=1))
        return 0
    if argv[:1] == ["imagery-pack"] and len(argv) >= 2:
        from .imagery_pack import build as build_imagery
        opts = dict(zip(argv[2::2], argv[3::2]))
        print(json.dumps(build_imagery(
            Path(argv[1]), src=Path(opts["--src"]), bbox=[float(x) for x in opts["--bbox"].split(",")],
            max_level=int(opts.get("--max-level", 13)), workers=int(opts.get("--workers", 2)),
            product=opts.get("--product", "s2-visual"), area=opts.get("--area", "Region"),
        ), indent=1))
        return 0
    if argv[:1] == ["imagery-planet"] and len(argv) >= 2:
        from .imagery_pack import build_planet
        opts = dict(zip(argv[2::2], argv[3::2]))
        result = build_planet(Path(argv[1]), max_level=int(opts.get("--max-level", 13)),
                              workers=int(opts.get("--workers", 16)),
                              bbox=[float(v) for v in opts["--bbox"].split(",")] if "--bbox" in opts else None)
        print(json.dumps(result, indent=1))
        return 1 if result["failed"] else 0
    if argv[:1] == ["bundled-build"] and len(argv) == 3:
        from . import bundled
        print(json.dumps(bundled.build(Path(argv[1]), Path(argv[2]))))
        return 0
    if argv[:1] == ["world-terrain-etopo"] and len(argv) >= 4:
        from .config import GEOID_GRID
        from .heights import Geoid
        from .world import build_etopo
        opts = dict(zip(argv[4::2], argv[5::2]))
        bbox = tuple(float(v) for v in opts["--detail-bbox"].split(",")) if "--detail-bbox" in opts else None
        files = sorted(Path(argv[1]).glob("ETOPO_2022_v1_15s_*_surface.nc"))
        if len(files) != 288:
            print(f"warning: {len(files)} of 288 ETOPO tiles present - missing cells become sea level")
        print(json.dumps(build_etopo(files, Path(argv[2]), Path(argv[3]), Geoid(GEOID_GRID),
                                     max_level=int(opts.get("--max-level", 8)),
                                     detail_level=int(opts["--detail-level"]) if "--detail-level" in opts else None,
                                     detail_bbox=bbox)))
        return 0
    if not argv or argv[0] not in ("import", "import-intake", "status"):
        print(__doc__)
        return 1
    settings = load()
    if argv[0] == "status":
        for p in sorted(settings.imports.glob("*/status.json")):
            d = json.loads(p.read_text(encoding="utf-8"))
            err = f" - {d['error']['code']}: {d['error']['message']}" if d.get("error") else ""
            print(f"{d['bundle_file']:<50} {d['state']:<18}{err}")
        return 0
    if argv[0] == "import-intake":
        files = sorted(settings.intake.glob("geobundle-*.tar"), key=lambda p: p.name.split("-")[2])
    else:
        files = [Path(a) for a in argv[1:]]
    worst = 0
    for f in files:
        result = import_bundle(settings, f.resolve())
        print(f"{f.name}: {result['state']}" + (f" - {result['error']['code']}: {result['error']['message']}\n"
                                                f"  hint: {result['error']['hint']}" if result.get("error") else ""))
        for w in result.get("warnings", []):
            print(f"  warning: {w}")
        worst = max(worst, {"rejected": 2, "failed": 3}.get(result["state"], 0))
    return worst


sys.exit(main(sys.argv[1:]))
