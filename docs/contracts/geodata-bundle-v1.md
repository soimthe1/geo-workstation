# Offline geodata bundle contract - version 1.0

Status: **stable** (contract_version `1.0`)
Producer: `geodata-aggregator` (internet side)
Consumer: `geo-workstation` (air-gapped production side)

This document is the only interface between the two applications. They share no code, no
database and no network path. The same file is copied, unchanged, into both repositories
(`docs/contracts/geodata-bundle-v1.md` and `docs/contracts/geodata-bundle-v1.schema.json`).
A change to either copy must be made to both, and any incompatible change needs a new major version.

The signing scheme is deliberately plain - Ed25519 over the exact manifest bytes, raw public keys,
no certificates - so one operator procedure and one key-handling routine can serve any other offline
transfer that uses it.

## 1. Transport

- One bundle = one uncompressed POSIX `.tar` file. Nothing else needs to travel with it.
  The payload (Cloud-Optimized GeoTIFF, zstd GeoParquet) is already compressed; a second
  compression layer costs hours on a baseline and saves almost nothing.
- The transfer mechanism is outside the contract. The producer writes finished bundles to its
  dispatch directory; the consumer reads them from its intake directory.
- `<bundle>.tar.sha256` sidecar (one line, `sha256sum` format) is written for operators to
  compare copies. The consumer never relies on it: authenticity comes from the signature inside.

## 2. File name

```
geobundle-<YYYYMMDD>-<sequence:6 digits>-<type>-c<contract major>.tar

geobundle-20261014-000001-baseline-c1.tar
geobundle-20261115-000002-delta-c1.tar
```

`YYYYMMDD` is the UTC creation date. The file name is informational: the consumer trusts only the
signed manifest and rejects a bundle whose manifest disagrees with its file name in sequence or type.

## 3. Archive layout

```
manifest.json                   signed description of everything in the bundle
manifest.sig                    detached Ed25519 signature over the exact bytes of manifest.json
checksums.sha256                sha256sum-format list of manifest.json and every data file (operator aid)
REPORT.md                       human-readable coverage / change / licence report (also in the manifest)
data/overture/overture-buildings-building.parquet
data/overture/NOTICE.txt
data/copdem/Copernicus_DSM_COG_10_N24_00_E054_00_DEM.tif
data/copdem/NOTICE.txt
data/worldcover/ESA_WorldCover_10m_2021_v200_N24E054_Map.tif
data/worldcover/NOTICE.txt
```

Rules (the consumer enforces all of them and rejects the bundle otherwise):

- Allowed entry paths: `manifest.json`, `manifest.sig`, `checksums.sha256`, `REPORT.md` and
  `data/<provider>/<file>` where `<provider>` matches `[a-z0-9_]{1,32}` and `<file>` matches
  `[A-Za-z0-9._-]{1,128}` and does not start with `.`. Directory entries `data` and
  `data/<provider>` are allowed. No other directories, no absolute paths, no `..`, no
  backslashes, no symbolic or hard links, no device files, no empty names, no duplicates.
- Every file under `data/` is listed in `manifest.files`, and every listed file is present. Exactly once.
- No entry exceeds the consumer's configured size limits.

## 4. Providers and data files

Source files are shipped **as published upstream** (or, for Overture, as an attribute-preserving
extract of the published files). The producer never reprojects, resamples, retiles or converts:
terrain and 3D Tiles are produced by the consumer.

| Provider | Files | Coverage | Unit key |
|---|---|---|---|
| `overture` | `overture-<theme>-<type>.parquet`: GeoParquet, every upstream column kept (GERS `id`, `sources[]` with per-feature `dataset`/`license`/`record_id`, `bbox`, `geometry` WKB) for features whose `bbox` intersects the AOI | `snapshot` | `<theme>/<type>` |
| `copdem` | Copernicus DEM COG tiles exactly as published (`Copernicus_DSM_COG_10_*` = GLO-30, `Copernicus_DSM_COG_30_*` = GLO-90 fallback) | `tiles` | 1°×1° tile name `N24E054` |
| `worldcover` | ESA WorldCover map COG tiles exactly as published | `tiles` | 3°×3° tile name `N24E054` |
| `gba` | GlobalBuildingAtlas LoD1 - **only** when the producer's configuration records an explicit licence approval | `tiles` | upstream tile name |

Every provider directory also carries `NOTICE.txt` (`role: "notice"`): the licence and
attribution text exactly as the consumer must display it.

## 5. Manifest (`manifest.json`)

UTF-8 JSON object. JSON Schema: `geodata-bundle-v1.schema.json`. Example (baseline, abbreviated):

```json
{
  "contract": "geodata-bundle",
  "contract_version": "1.0",
  "bundle_id": "6f1d3c2e-8a51-4c51-9d0a-3f7e9f0a1b22",
  "bundle_type": "baseline",
  "sequence": 1,
  "previous_sequence": null,
  "baseline": {"baseline_id": "6f1d3c2e-8a51-4c51-9d0a-3f7e9f0a1b22", "baseline_sequence": 1},
  "created_at": "2026-10-14T06:00:12Z",
  "producer": {"id": "geoagg-01", "name": "geodata-aggregator", "version": "1.0.0"},
  "aoi": {"name": "bern-pilot", "bbox": [7.40, 46.92, 7.48, 46.97], "global": false},
  "providers": {
    "copdem": {
      "required": true,
      "source": "https://copernicus-dem-30m.s3.amazonaws.com",
      "product": "Copernicus DEM GLO-30 DGED",
      "coverage": "tiles",
      "dataset_version": "s3:copernicus-dem-30m",
      "from_state": null,
      "to_state": {"tiles": {"N24E054": {"product": "GLO-30", "etag": "113e0045e7ead018a05d8009cede5b82"}}},
      "crs": "EPSG:4326",
      "vertical_datum": "EGM2008",
      "vertical_crs": "EPSG:3855",
      "units": "metre",
      "surface_model": "DSM",
      "license": {"id": "Copernicus-DEM", "name": "...", "url": "...", "attribution": "..."},
      "tiles": {"requested": ["N24E054"], "included": ["N24E054"], "unchanged": [],
                "unavailable": [], "fallback": []},
      "record_counts": {"total": 1}
    },
    "overture": {
      "required": true,
      "coverage": "snapshot",
      "to_state": {"release": "2026-09-23.1"},
      "change_summary": {"status": "ok", "previous_release": "2026-08-19.0",
                         "by_type": {"buildings/building": {"added": 12, "removed": 3, "data_changed": 40}}},
      "...": "..."
    }
  },
  "files": [
    {"path": "data/copdem/Copernicus_DSM_COG_10_N24_00_E054_00_DEM.tif", "provider": "copdem",
     "role": "data", "unit": "N24E054", "sha256": "<64 hex>", "size": 28282630, "records": 1,
     "media_type": "image/tiff; application=geotiff; profile=cloud-optimized",
     "upstream": {"url": "https://...", "etag": "113e...", "last_modified": "2022-05-09T14:10:24Z"}},
    {"path": "data/copdem/NOTICE.txt", "provider": "copdem", "role": "notice", "unit": null,
     "sha256": "<64 hex>", "size": 412, "records": 0, "media_type": "text/plain"}
  ],
  "report_sha256": "<64 hex of REPORT.md>"
}
```

### 5.1 Field semantics

| Field | Meaning |
|---|---|
| `contract_version` | `MAJOR.MINOR`. The consumer accepts its own major with any minor; unknown fields are ignored within a major. A different major is rejected. |
| `bundle_id` | UUID, unique per bundle. |
| `bundle_type` | `baseline` (everything current for the AOI; first install, rebuild, disaster recovery) or `delta` (only what changed since the previous bundle). Both go through the same import. |
| `sequence` / `previous_sequence` | Integer >= 1, strictly increasing per `producer.id`, never reused; `previous_sequence` is the bundle dispatched immediately before (null for the first). Used to report missing bundles. |
| `baseline` | The baseline this bundle builds on. A baseline names itself. |
| `aoi` | Area of interest, `bbox` = `[west, south, east, north]` in degrees (EPSG:4326). `global: true` only for a deliberate global baseline. |
| `providers.<p>.coverage` | `snapshot`: the bundle holds the provider's complete dataset for the AOI as of `to_state`; it **replaces** what the consumer holds. `tiles`: the bundle holds only the tiles listed in `tiles.included`; each one **replaces** the consumer's tile with the same unit key, tiles not mentioned are kept. |
| `providers.<p>.required` | A consumer that does not know a provider rejects the bundle only if `required` is true; otherwise it records and skips it. |
| `providers.<p>.license` | `id`, `name`, `url`, `attribution`. Overture adds `per_feature: true`: each feature's own `sources[].license` is authoritative. Sources with incompatible terms are never merged into one provider. |
| `crs`, `vertical_datum`, `vertical_crs`, `units`, `surface_model` | Rasters only. `surface_model` is `DSM` (includes buildings and canopy) or `DTM` (bare earth). Copernicus DEM is a DSM referenced to the EGM2008 geoid: the consumer must convert to ellipsoidal height and must not treat it as bare earth. |
| `tiles` | `requested` (all tiles touching the AOI), `included` (in this bundle), `unchanged` (already sent, same upstream version), `unavailable` (`{tile, reason}`: not published, access-restricted, failed), `fallback` (`{tile, product, reason}`: e.g. GLO-90 used where GLO-30 is unavailable). Nothing is silently skipped. |
| `change_summary` | Overture: counts per `<theme>/<type>` from the published GERS changelog, restricted to the AOI; or `{"status": "unavailable", "reason": ...}`. Informational - the data is always a full AOI snapshot. |
| `files[]` | Every file with `provider`, `role` (`data` / `notice`), `unit`, SHA-256 (lowercase hex), `size`, `records`, `media_type`, and for data files the `upstream` URL / ETag / Last-Modified. |
| `report_sha256` | SHA-256 of `REPORT.md`, so the human report is covered by the signature too. |

### 5.2 Idempotency and ordering

- Importing the same bundle (`bundle_id`) twice is a no-op reported as "already imported".
- A different bundle claiming an already-used `(producer.id, sequence)` is rejected as a conflict.
- `snapshot`: a release older than the one already imported (by `to_state`) is recorded and
  skipped, never applied over newer data.
- `tiles`: a tile is replaced only when its upstream version differs; a bundle can therefore arrive
  late or twice without harm. A lost delta is repaired by the next baseline.
- A sequence gap (`previous_sequence` > last imported sequence) is reported so operators can ask for
  the exact missing files; it does not block the import.

## 6. Signature (`manifest.sig`)

```json
{"algorithm": "Ed25519", "key_id": "geoagg-2026-01", "signed_file": "manifest.json",
 "manifest_sha256": "<64 hex of manifest.json>", "signature": "<base64 of 64-byte signature>"}
```

- Ed25519 over the **exact bytes** of `manifest.json` (no re-serialisation). No certificates and no
  certificate authority: trust is a list of raw public keys held by the consumer.
- `manifest.json` lists the SHA-256 of every data file and of `REPORT.md`, so the signature covers
  the whole bundle. SHA-256 is the only digest in the contract.

### 6.1 Keys, rotation and revocation

- The private key exists only on the producer (secret `BUNDLE_SIGNING_KEY`, base64 32-byte Ed25519
  seed, in `.env` / `.env.prod`). It is never written into a bundle.
- The consumer holds a trust store file of public keys (path in its `config.yaml`), provisioned
  separately from any bundle:

```json
{"keys": [
  {"key_id": "geoagg-2026-01", "algorithm": "Ed25519", "public_key": "<base64 32 bytes>",
   "status": "active", "not_before": "2026-01-01T00:00:00Z", "not_after": null, "comment": "primary"}
]}
```

| status | Accepted? |
|---|---|
| `active` | yes, if `created_at` is within `[not_before, not_after]` |
| `retired` | yes, only for bundles whose `created_at` is within `[not_before, not_after]` |
| `revoked` | never |

- Rotation: `keygen` a new key, add its public entry to the consumer trust store as `active`
  *before* switching the producer, switch, then mark the old key `retired` with `not_after`.
- Keys with `"demo": true` are refused by a consumer running in production mode.

## 7. Consumer verification order

1. Archive size within limit; compute archive SHA-256.
2. List entries without extracting; enforce section 3 rules (regular files only, names, limits).
3. Extract only `manifest.json` and `manifest.sig`; verify the signature against the trust store.
4. Validate the manifest (schema, contract version, key validity at `created_at`, file name agreement).
5. Check the manifest file list equals the archive's `data/` entries.
6. Extract the rest into a fresh staging directory; verify every file's size and SHA-256 and
   `REPORT.md` against `report_sha256`.
7. Only then process. Nothing from an unverified bundle reaches the published layers, and a failure
   at any later step leaves the currently published layers untouched.

## 8. Producer obligations

- Download only the configured AOI's tiles / features. A global baseline needs explicit
  configuration (`aoi.global: true`) and an explicit confirmation after the size estimate.
- Verify upstream checksums where the source publishes them (S3 single-part ETag = MD5) and
  compute SHA-256 for every packaged file.
- Never package credentials, keys or producer configuration.
- Report every unavailable tile, access restriction, failed region and licence question in
  `providers.<p>.tiles` / `change_summary` and in `REPORT.md`.
- Keep a ledger of dispatched bundles, releases and tile versions so repeated runs are idempotent.
