"""Street-map pack: OpenFreeMap planet MBTiles + its styles, sprites and fonts, made offline for tileserver-gl.

python -m geoimport streetmap-config <dir>     (dir = data/bundled/osm-planet)

The styles as downloaded point at tiles.openfreemap.org for tiles, glyphs and sprites, and carry a
Natural Earth relief layer from the same host. On an air-gapped machine every one of those is a
request that never answers, and MapLibre waits on glyphs before it draws a label. This rewrites
each style to the local files and drops the relief layer (the globe has terrain shading already).
"""
import json
from pathlib import Path

TILESERVER_IMAGE = "maptiler/tileserver-gl:v5.6.0"


def configure(folder: Path) -> dict:
    styles = {}
    for src in sorted((folder / "styles").glob("*.src.json")):
        style = json.loads(src.read_text(encoding="utf-8"))
        name = src.name.removesuffix(".src.json")
        style["sources"] = {"openmaptiles": {"type": "vector", "url": "mbtiles://{openmaptiles}"}}
        style["layers"] = [layer for layer in style["layers"] if layer.get("source") in (None, "openmaptiles")]
        style["sprite"] = "ofm"
        style["glyphs"] = "{fontstack}/{range}.pbf"
        (folder / "styles" / f"{name}.json").write_text(json.dumps(style), encoding="utf-8")
        styles[name] = {"style": f"{name}.json"}
    config = {
        "options": {"paths": {"root": "/data", "styles": "styles", "sprites": "sprites", "fonts": "fonts/ofm", "mbtiles": "."},
                    "serveAllFonts": True},
        "styles": styles,
        "data": {"openmaptiles": {"mbtiles": "tiles.mbtiles"}},
    }
    (folder / "config.json").write_text(json.dumps(config, indent=1), encoding="utf-8")
    date = (folder / "osm_date").read_text(encoding="utf-8").strip() if (folder / "osm_date").is_file() else "unknown"
    pack = {
        "format": "geoworkstation-pack/1", "id": folder.name, "version": f"openfreemap planet, OSM {date}",
        # One row: four rows of the same map in four colour schemes read as four datasets. The other
        # styles stay configured in the tile server; list another here to offer it.
        "layers": [{
            # "/streetmap/..." is the tile server behind the same origin, not a file in this folder.
            "key": f"streetmap-{name}", "name": "OSM street map", "kind": "xyz",
            "path": f"/streetmap/styles/{name}/{{z}}/{{x}}/{{y}}.png", "sort_order": -15, "visible": False,
            "priority": 10, "config": {"maximumLevel": 19},
            "provenance": {"source": f"OpenStreetMap via OpenFreeMap planet tiles, OSM data {date}",
                           "coverage_bbox": [-180, -85, 180, 85],
                           "attribution": "© OpenMapTiles © OpenStreetMap contributors",
                           "license": {"id": "ODbL-1.0", "name": "Open Database License",
                                       "url": "https://www.openstreetmap.org/copyright"},
                           "needs": "the streetmap container (docker compose --profile streetmap up -d)"},
        } for name in ("liberty",) if name in styles],
    }
    (folder / "pack.json").write_text(json.dumps(pack, indent=1), encoding="utf-8")
    return {"styles": sorted(styles), "image": TILESERVER_IMAGE}
