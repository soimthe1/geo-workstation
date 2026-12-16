# Data packs — offline planet data, one copyable unit per dataset

Status: Phase 1 in progress. Goal: full-planet terrain, street map,
satellite and buildings, all free, all offline; each dataset copied separately; the app uses what is
present and falls back safely when something is missing.

## What a pack is

A folder under `data/bundled/` (the existing read-only volume) with a `pack.json` beside the data:

```
data/bundled/<pack-id>/
  pack.json            manifest: what this is, its licence, and the Base-maps rows it provides
  *.mbtiles            tile shards (SQLite), OR loose tiles (z/x/y.ext) — both are served
  layer.json / ...     any entry file the layer needs (terrain availability, 3D tileset)
```

Copying a pack = copying one folder (for planet packs, a handful of large `.mbtiles` files instead of
tens of millions of tiles). Removing it = removing the folder. Nothing else is installed.

`pack.json` (format `geoworkstation-pack/1`):

```json
{
  "format": "geoworkstation-pack/1",
  "id": "terrain-world",
  "version": "ETOPO 2022 v1",
  "layers": [
    { "key": "terrain-world", "name": "Terrain - World (ETOPO 2022, bundled)", "kind": "terrain",
      "path": "", "sort_order": -30, "priority": 10, "config": {},
      "provenance": { "source": "...", "license": {...}, "attribution": "...", "coverage_bbox": [...] } }
  ]
}
```

`key` is the row identity (`map_sources.config.bundled`), so operator choices — visibility, opacity,
order, name — survive pack upgrades. `priority` ranks packs of the same kind for fallback.

## Serving

`/bundled/<pack>/{z}/{x}/{y}.<ext>`: looked up in the pack's `.mbtiles` shards (deepest/most specific
first), else the loose file. Shards are opened read-only; a corrupt shard is logged and skipped,
never fatal. Production nginx sends `/bundled/` to the backend for shard-backed packs (loose-file packs
can stay on nginx).

## One row per kind of data

The Layers panel shows one row for each thing an operator would switch on, with no duplicates and no variants:

| Row | Pack | Notes |
|---|---|---|
| Terrain - World (Copernicus 30 m + ETOPO) | `terrain-planet` | ETOPO everywhere, Copernicus 30 m where built |
| Satellite - <region> (Sentinel-2 cloud-free 2021, 10 m) | `satellite-<region>` | ESA WorldCover median composite (`imagery-pack --product esa-rgb`); water transparent |
| OSM street map (planet) | `osm-planet` | One style (Liberty); the others stay configured in the tile server |
| Buildings - 3D (Overture, <region>) | `buildings-<region>` | |
| Boundaries, Towns | `reference-<region>` | |

**Blue Marble is the floor, not a row.** `addFallbackBaseMap` draws levels 0-5 from the frontend
image and levels 6-8 from `data/bundled/bluemarble` when it is installed (probed once). It cannot be
switched off, so it is not listed; `geodata.bundled_blue_marble: false` stops its two old rows being
seeded. With `map_mode: offline` and no `local_tms_url` there is no `__base__` row either: the
internet OpenStreetMap row drew nothing on an air-gapped machine.

Why there is no Sentinel-2 *recent* row: a mosaic of the least-cloudy scene per tile is over a
hundred photographs from different days. Zoomed out, the haze, sun glint and exposure differences
between them read as a patchwork, while the ESA median composite is one consistent picture. The
analysis products (land cover, false colour, NDVI) can still be built with `imagery-pack --product`,
but are not offered as rows.

A deleted pack row is re-created on the next start while its pack folder holds a `pack.json`, so
remove the folder (or its `pack.json`) as well as the row.

## Fallback (the "resilient and safe" part)

| Kind | Chain, best first | Last resort |
|---|---|---|
| Terrain | Copernicus planet pack → ETOPO world pack | smooth ellipsoid (Analysis says "no terrain") |
| Satellite | Sentinel-2 pack → Blue Marble pack | Natural Earth imagery inside Cesium |
| Street map | tile-server container (if it answers) → online OSM (internet mode only) | row shown unavailable, nothing else changes |
| Buildings | buildings pack(s) where present | none — the row says so |

At start-up a missing pack's rows are listed switched off for the session (saved choice untouched) and
reported once; if the saved terrain is missing, the best present terrain is used for the session.
A pack added while running appears after **Rescan packs** (no restart).

## The datasets

| Pack | Source | Licence | Size (planet) | Build |
|---|---|---|---|---|
| `terrain-planet` | ETOPO 2022 levels 0–8 + Copernicus GLO-30 (GLO-90 fill) levels 9–13 over all land | Copernicus DEM licence, credit | ~300–400 GB, one `terrain.mbtiles` | `python -m geoimport terrain-pack <out>` (needs the complete DEM download) |
| `satellite-s2` | Sentinel-2 cloudless mosaic (source TBD: CDSE quarterly vs WorldCover 2021) | open, credit | z0-11 ~30 GB; z12-14 ~2 TB | processor, shards by zoom band / region |
| `osm-planet` | OpenFreeMap planet MBTiles (OpenMapTiles schema), rendered by tileserver-gl | ODbL | ~100 GB + container | download only |
| `buildings-planet` | Overture buildings → b3dm (same rules as an imported bundle) | ODbL etc. | ~1.5–2 TB, one `buildings.mbtiles` | `python -m geoimport buildings-pack <out> [--first w,s,e,n]` |

### The terrain pack

Its row key is `terrain-world` - the same as the bundled ETOPO world terrain - so it replaces that
row (operator choices kept) and, if the folder is ever missing, the row falls back to ETOPO by
itself. Deep tiles exist wherever they overlap a DEM square; each belongs to the first square it
overlaps, built per square and committed, so the build resumes. `layer.json` lists finished squares
only, as one availability rectangle per run of adjacent squares in a 1° band (a range per tile row
would be a 30 MB file every browser reads at start-up).

### The buildings pack

Built per 1° square, each committed before the next, so the build resumes where it stopped and a
copy taken mid-build is a smaller but consistent pack (`tileset.json` and `pack.json` are rewritten
after every square). Tiles: planet → square (`<square>/tileset.json`, geometricError 1000) → 0.1°
block (150) → 0.01° b3dm (gzip, in the `files` table). A square waits until its Copernicus DEM tile
is downloaded — without it inland bases would fall to sea level and cities would be underground.
Most footprints worldwide carry no height; those are flagged 3 m blocks (`height_status: unknown`),
never presented as surveyed.

## Phases

1. **Framework** — pack.json manifests replace the hard-coded list; shard serving; terrain fallback;
   pack status + rescan. Existing ETOPO and Blue Marble become the first two packs.
2. **Terrain** — Copernicus planet pack, built in shards, replacing nothing until it is complete.
3. **Street map** — tile-server container (optional service) + OSM pack.
4. **Satellite** — Sentinel-2 pack, global z0-11 first, deeper shards after.
5. **Buildings** — Overture buildings per region with the existing builder.
