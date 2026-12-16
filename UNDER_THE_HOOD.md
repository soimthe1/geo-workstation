# Under the hood

The techniques that make Geo Workstation behave the way it does: where each one lives, why it was
chosen, and what the obvious alternative would have cost.

## Tasks, not waypoints: a deterministic scenario compiler

**Where:** `backend/app/services/task_compiler.py`, `backend/app/schemas/scenario.py`

An entity is described by intentions (`start_at`, `move_to`, `hold`, `orbit`, `patrol`) and the
server compiles them into timed waypoints. Diagnostics come back *per task, next to the compiled
plan*: five good tasks compile while the sixth explains itself.

**Why:** a twelve-point orbit with timestamps is a page of arithmetic, any digit of which can be
wrong. `orbit(centre, 3 km, 20 min)` is three parameters and no arithmetic.
**Alternative:** asking people (or a language model) for waypoint lists, and rejecting the whole
plan when one timestamp is off.

## The language model supplies intent, never geometry

**Where:** `backend/app/services/llm_service.py`, `backend/app/services/ai_providers.py`

A typed description becomes *tasks* validated against the schema; everything downstream (waypoints,
CZML, the globe) is ordinary tested code. The model never writes CZML and its raw JSON is never
loaded. Thinking blocks and code fences are stripped, common JSON faults repaired, and validation
errors turned into plain English.

**Why:** a 30B local model's JSON discipline is not something to build a system on; every step
taken away from it is a step that can no longer go wrong. **Alternative:** have the model emit CZML
directly - impressive in a demo, unreviewable in use.

## Names are looked up, never guessed

**Where:** `backend/app/services/place_resolver.py`, `backend/app/services/geocoder.py`

Place names in a plan are resolved against a local place index *before* compiling, and every
match is recorded as a diagnostic - including a warning when several places share the name. With no
index installed, a name comes back as a question.

**Why:** a lookup with provenance is reviewable ("Matterhorn" resolved to a hotel - wrong, fix it); a
guessed coordinate is not. **Alternative:** nearest-sounding match, which is right often enough to be
trusted and wrong often enough to matter.

## Deterministic CZML and an application-owned clock

**Where:** `backend/app/services/czml_generator.py`, `frontend/src/cesium/ScenarioManager.ts`

The same scenario always produces the same CZML. The Cesium viewer is built with
`automaticallyTrackDataSourceClocks: false`, so the playback speed the operator picks is the one
used. **Why:** Cesium otherwise copies the last data source's clock, multiplier included, over the
viewer's - a scenario then plays at 60x while the selector says 1x. **Alternative:** letting Cesium
track it, and chasing speed bugs forever.

## Ground is not altitude zero

**Where:** `frontend/src/cesium/markers.ts`, `backend/app/services/czml_generator.py`

Heights are on the WGS84 ellipsoid, which differs from sea level by up to about 100 m (in the Alps
sea level is about 50 m above it). Ground movers use `CLAMP_TO_GROUND`; only things in the air keep
an absolute height. **Why:** `Math.max(0, height)` puts vehicles inside hills or floating above
valleys depending on where you are. **Alternative:** per-region fudge factors.

## Coordinates in six notations, from one formatter and one parser

**Where:** `frontend/src/utils/coordinates.ts`, `utils/mgrs.ts`, `utils/coordinateParse.ts`

Decimal, DMS, MGRS, GARS, UTM and Web Mercator, written and read by the same code, with a test that
round-trips every displayed format back through the parser. MGRS is built on the `proj4` already
present, including the latitude-band table that tells which 2,000 km repetition of the row letters
a reference belongs to. **Why:** a position copied from one part of the screen must paste correctly
into another. **Alternative:** an MGRS package - another dependency on an air-gapped install.

## Watch areas are names on drawings

**Where:** `frontend/src/cesium/WatchAreaManager.ts`, `frontend/src/cesium/geofence.ts`

A watch area reads its ring back off the drawn shape every time; entry, exit and dwell are computed
from the compiled plan with a pure function (`geofence.ts`, no Cesium, no network). **Why:** reshaping,
deleting, undoing and saving the area then need no code - the drawing tools already do them.
**Alternative:** a copied ring that goes stale at the first dragged corner.

## Offline data as plain packs

**Where:** `backend/app/packs.py`, `backend/app/pack_server.py`, `processor/geoimport/`

Every dataset is a folder with a `pack.json` naming its layer rows; tiles are served from
`.mbtiles` shards (SQLite) or loose files, gzip allowed. A rescan picks up new packs without a
restart. Terrain is written as heightmap-1.0 by `terrain.py`, buildings as b3dm by `buildings.py`,
with heights made ellipsoidal from the EGM2008 grid read directly. **Why:** a pack can be copied
with any file tool onto a machine that has never seen the internet. **Alternative:** a tile-server
stack per data type, or a terrain toolchain that silently "ballparks" the geoid shift away.

## Signed transfer bundles

**Where:** `processor/geoimport/verify.py`, `docs/contracts/geodata-bundle-v1.md`

Data from an internet-side aggregator arrives as a bundle whose manifest is signed with Ed25519;
trusted public keys are raw keys in a JSON file. Verification runs in a fixed order and rejects
with a stable code and an operator hint. **Why:** no certificate authority on an air-gapped network,
and one key-handling routine is easy to audit. **Alternative:** X.509 chains nobody can renew offline.

## One configuration, several layers

**Where:** `backend/app/core/yaml_config.py`, `backend/app/api/routes/settings.py`

`config/config.yaml` (committed, neutral) -> `config.<env>.yaml` -> `config/local/` (this
installation, git-ignored) -> what was saved in **Settings > Connections**. Secrets live only in
`.env`, `*_FILE` or the UI's secrets file; the loader refuses a secret-looking key in YAML and an
unknown key anywhere. **Why:** one codebase can be public while each installation keeps its own
hosts. **Alternative:** forks per site.

## A release check that knows nothing

**Where:** `scripts/release_check.py`, `.githooks/pre-push`

Every file that would be committed - text and binary - is scanned for private paths, e-mail and IP
addresses, key and token formats, and every word in a git-ignored list. The public script contains
no word it protects. **Why:** a leak cannot be undone once pushed. **Alternative:** remembering.
