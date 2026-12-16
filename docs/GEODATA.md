# Offline geodata: transfer bundles, terrain, buildings

How approved geospatial data gets into the air-gapped workstation, becomes Cesium layers, and is
switched on in **Layers → Base maps**. Nothing here needs the internet, Cesium ion, Google or any
public service at run time.

```
outside the air gap                         approved transfer         inside the air gap
geodata-aggregator  ──►  geobundle-…-c1.tar (signed)  ──►  data/geodata/intake/
                                                                     │  processor image (geoimport)
                                                                     │   verify signature + checksums
                                                                     │   store verified source files
                                                                     │   build terrain + 3D Tiles
                                                                     ▼
                                                     data/geodata/layers/<layer>/<release>/
                                                                     │  backend: python -m app.geodata publish
                                                                     ▼   (one transaction: map_sources.url)
                                                     Layers → Base maps (nginx serves /geodata/ from disk)
```

The only interface with the aggregator is the contract `docs/contracts/geodata-bundle-v1.md`
(identical copy in both repositories).

## What you get

| Base-maps row | From | Format | Notes |
|---|---|---|---|
| Terrain - World (ETOPO 2022, bundled) | delivered with the installation (`data/bundled/terrain-world`) | heightmap-1.0 | kilometre-scale relief everywhere, for orientation |
| Imagery - Blue Marble (NASA, bundled) | delivered with the installation (`data/bundled/bluemarble`) | geographic XYZ JPEG, levels 0-7 | world imagery with no server at all |
| Imagery - Blue Marble detail (optional) | same files, level 8, inside `BUNDLED_DETAIL_BBOX` | | only built when that region is set (below) |
| Terrain - Copernicus DEM (DSM, ellipsoidal) | a bundle (`copdem`) | heightmap-1.0, levels 0-13 (~43 m) | **DSM**: includes buildings and trees |
| Buildings LoD1 - Overture | a bundle (`overture` + `copdem` for the ground) | 3D Tiles 1.0 (b3dm), ~1 km tiles | coloured by how each height is known |

**Terrain rows are mutually exclusive.** Cesium draws one terrain; switching one row on switches the
others off (also on the server). Switching the last one off gives the globe back its configured
default (`default_terrain_provider`). Any terrain server you add in **Map sources** joins the same rule.

**Heights are ellipsoidal everywhere.** Both the DEM and ETOPO are relative to the EGM2008 geoid;
the processor adds the geoid undulation (≈ +49 m at Bern) from `processor/grids/us_nga_egm08_25.tif`.
A missing grid is an error, never a silent no-op (PROJ's "ballpark" fallback would drop the shift).

**DSM, not bare earth.** The Analysis panel says so when the active terrain is the Copernicus DSM:
line of sight and dead ground are computed over roofs and canopy.

**Building heights are never invented.** Each building carries `height_status`:

| status | colour | meaning |
|---|---|---|
| reported | light grey | `height` from OpenStreetMap / Esri Community Maps |
| modelled | blue-grey | `height` from a machine-learning dataset |
| estimated_from_floors | khaki | `num_floors × 3 m` |
| unknown | dark grey | no height data: a nominal block (`buildings_nominal_height_m`), or left out with `buildings_unknown_height: skip` |

and `height_source`, `base_source`, `source_dataset`, `source_record_id`, `license` per feature. The
base is the lowest DSM value on a 5 m ring outside the footprint (inside it the DSM is the roof).

Every row's **Source & licence** (Layers panel) shows source, release, coverage, attribution,
licence, heights, and the bundle it came from with its import status. Attributions also appear in
the map's credit line while the layer is on. **Data imports** at the top of the panel lists recent
bundles, including rejected ones with the reason and what to do.

## Bundled data (not in git)

`data/bundled/` (world terrain + Blue Marble, about 0.7 GB) is git-ignored and is **not baked into any
image**: it is a folder delivered with the installation, mounted read-only into the frontend container
(like `data/models`). Images stay small and fast to build, upgrades do not carry it again, and the data
can be refreshed without rebuilding the application. Git holds everything needed to build it again from
the same sources:

| What | Where |
|---|---|
| every source file: URL, size, SHA-256 (288 ETOPO 2022 15″ tiles, 9 Blue Marble images, Natural Earth land v5.1.2) | `processor/bundled-sources.lock.json` |
| download (resumable, hash-checked) and build | `processor/geoimport/bundled.py`, `world.py` |
| one command | `.\scripts\dev.ps1 geodata-bundled` (sources land in `data/geodata/world-sources`, ~2.5 GB) |

A source whose hash differs from the lock stops the build; the build is staged and swapped in only
when complete. `.\scripts\dev.ps1 build` refuses to produce a deliverable while `data\bundled` is
missing, because the folder is part of what gets copied to the server (FIRST_DEPLOYMENT.md step 1).

If an installation runs without it anyway, the application says so: a red **Bundled data missing**
badge in the status strip, a box at the top of **Layers** naming each missing dataset with the steps
above, and the affected rows listed switched off (for that session only). On a server the fix is to
copy `data/bundled` into the deployment folder and reload - no rebuild, no restart.

What is built, and why it stops where it does: world terrain levels 0-8 over land (~1.2 km), and, only
when `BUNDLED_DETAIL_BBOX="w,s,e,n"` is set in the environment of the build, level 9 (~600 m, the
ETOPO 15″ source resolution) inside that box; Blue Marble levels 0-7 worldwide and 8 in the same box
(level 8 is cut from NASA's 0-90 E / 0-90 N quadrant, so only that part of a box gets imagery detail).
Unset, both stop at the worldwide level. Deeper world levels would only interpolate. Detail comes from
imported Copernicus GLO-30 (or a regional GLO-90 bundle from the aggregator).

## Setup (once)

Development (Windows):

```powershell
.\scripts\dev.ps1 geodata-setup     # processor\.venv + pinned packages + EGM2008 grid (sha256-checked)
```

Trust: put the aggregator's **public** key in `config/geodata-trust-store.json`
(template `config/geodata-trust-store.example.json`; the aggregator prints the entry with
`python -m aggregator keygen`). No certificates are involved. Keys marked `"demo": true` are refused
in production. Rotation and revocation: edit the file (contract section 6.1).

Production: the processor is its own image (`geo-workstation-processor`, built by
`.\scripts\dev.ps1 build` with the others). It has no network (`network_mode: none`), no database
access and no ports; it only reads `config/` and writes `data/geodata/`.

## Importing a bundle

1. Copy the `.tar` from the approved transfer medium into `data/geodata/intake/`.
2. Development: `.\scripts\dev.ps1 geodata-import` (or `... geodata-import <file.tar>`).
   Production (deployment folder):
   ```bash
   docker compose -f docker-compose.prod.yaml --env-file .env.prod run --rm processor import-intake
   docker compose -f docker-compose.prod.yaml --env-file .env.prod exec backend python -m app.geodata publish
   ```
3. Reload the browser. New rows appear in Base maps; an existing row switches to the new release
   and keeps its name, visibility, opacity and position.

`.\scripts\dev.ps1 geodata-status` (or `python -m app.geodata status`) lists releases, which is active,
and every import's state.

Import states: `received` → `processing` → `ready` → `published`; or `rejected` (untrusted or
malformed - nothing kept), `failed` (verified but processing stopped - run the import again, it resumes
from the first unfinished step), `nothing_to_publish` (verified, no layer needed rebuilding).

Guarantees:
- Verification order is contract section 7: archive entries checked before extraction, signature
  against the trust store, manifest schema and file name, every file's size and SHA-256.
- A bundle imported twice is a no-op. A different bundle reusing a producer sequence is rejected.
  An Overture snapshot older than the one held is skipped.
- Nothing is visible until `publish`, which re-checks the release on disk and switches all layers in
  one transaction. A failed import or failed publish leaves the published layers exactly as they were.

**Rollback:** `python -m app.geodata activate <layer> <release>` (releases stay on disk; see `status`).

## Configuration (`config/config.yaml`, `geodata:`)

| Key | Meaning |
|---|---|
| `public_base_url` | URL prefix browsers fetch layers from (`/geodata`; nginx serves it from `data/geodata/layers`). Point it at another internal static/object server without a code change. |
| `trust_store` | file in `config/` with the aggregator's Ed25519 public keys |
| `max_bundle_gb` | larger bundles are refused before extraction |
| `terrain_max_level` | deepest terrain level built (13 ≈ 43 m) |
| `buildings_unknown_height`, `buildings_nominal_height_m` | `nominal` (flagged block) or `skip` |
| `buildings_cell_degrees` | size of one building tile (0.01 ≈ 1 km) |
| `bundled_base_url`, `bundled_world_terrain`, `bundled_blue_marble` | the data shipped inside the app and its Base-maps rows |

## Not in this pilot

- WorldCover, roads, water and boundaries arrive in the bundle and are kept in `data/geodata/store`,
  but are not published yet. The intended route (no vector-tile renderer): roads/water/boundaries
  through the existing PostGIS bbox/GeoJSON path with zoom filtering and simplification;
  WorldCover as pre-rendered geographic XYZ PNG.
- GlobalBuildingAtlas: refused by the aggregator unless a licence approval is recorded; no connector yet.
- Terrain is the 65×65 heightmap format, not quantized-mesh: read natively by Cesium, written without
  an external toolchain. Quantized-mesh would need ctb (unmaintained C++) carried into the air gap.
- An imported DEM terrain and the world terrain are separate rows (one at a time). Merging them into
  one terrain (DEM inside its tiles, ETOPO outside) is a processor change, not a browser one.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `KEY_UNKNOWN` | the aggregator's key is not in the trust store | add its public entry to `config/geodata-trust-store.json` |
| `TRUST_STORE_INVALID ... demo key` | a development key in production | generate a real key on the aggregator, replace the entry |
| `CHECKSUM_MISMATCH` / `SIGNATURE_INVALID` | file damaged or altered in transfer | re-transfer the original from the aggregator's `data/dispatch` |
| `FILENAME_MISMATCH` | the file was renamed | use the original file name |
| `PROCESSING_FAILED ... geoid grid` | processor image built without `processor/grids/us_nga_egm08_25.tif` | run `geodata-setup` on the build PC, rebuild the image |
| Terrain about 33 m too high/low next to other data | a terrain that is not ellipsoidal (made by another tool) | rebuild it through the processor |
| Buildings float or sink a few metres | terrain row is the world terrain (km-scale) while buildings sit on the DEM | switch the Copernicus terrain on |
| New release not visible | `publish` not run, or browser not reloaded | `geodata-status`, then publish and reload |
| `/geodata/...` 404 in production | `data/geodata/layers` not mounted into the frontend container | check `docker-compose.prod.yaml` volumes |
