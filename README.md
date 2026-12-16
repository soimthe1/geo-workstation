<div align="center">

<img src="branding/brand.example/logo.png" width="96" alt="Geo Workstation logo">

# Geo Workstation

**Plan it on the ground it will happen on. Draw, measure and analyse terrain, place tactical
symbols, and play timed movement plans on a 3D globe, in the browser, on your own servers, with or
without the internet.**

An open-source, self-hosted **3D mission-planning and geospatial analysis workstation** built on
**CesiumJS, React, TypeScript, FastAPI and PostGIS**: line of sight, dead ground and terrain-aware
routes, MIL-STD-2525C symbology, MGRS and five other coordinate notations, scenarios compiled from
plain tasks into CZML, and offline data packs for planet-scale terrain, imagery and 3D buildings.
An optional local LLM (Ollama or any OpenAI-compatible server) drafts plans; tested code does the
arithmetic.

![License](https://img.shields.io/badge/license-Apache--2.0-14304A)
[![CI](https://github.com/soimthe1/geo-workstation/actions/workflows/ci.yml/badge.svg)](https://github.com/soimthe1/geo-workstation/actions/workflows/ci.yml)
![CesiumJS](https://img.shields.io/badge/CesiumJS-3D%20globe-36D6B8)
![React](https://img.shields.io/badge/react-TypeScript-36D6B8)
![FastAPI](https://img.shields.io/badge/FastAPI-PostGIS-36D6B8)
![Air-gapped](https://img.shields.io/badge/air--gapped-ready-22c55e)
![Languages](https://img.shields.io/badge/UI-English%20%7C%20Arabic-22c55e)
![Tests](https://img.shields.io/badge/tests-570%2B%20unit%20%2B%2011%20browser%20suites-22c55e)

[Why](#why-it-exists) · [What sets it apart](#what-sets-it-apart) · [How it works](#how-it-works) ·
[What you get](#what-you-get) · [You stay in charge](#you-stay-in-charge) · [Quick start](#quick-start) ·
[Reference](docs/REFERENCE.md)

<img src="docs/images/hero.png" alt="Geo Workstation: the demo workspace over Zurich with the Layers panel open" width="900">

</div>

---

## Why it exists

Desktop GIS can do everything but needs a specialist at every seat. Web map viewers look good but
cannot be trusted with a plan. Geo Workstation sits between them: one browser application anyone on
the network can open, every tool explaining itself in the panel, every coordinate and timestamp
worked out by tested code instead of by hand, and still working on a network that has never seen the
internet.

## What sets it apart

| | Geo Workstation | QGIS | Google Earth Pro | TerriaJS | ATAK / WinTAK |
|---|---|---|---|---|---|
| In the browser, nothing installed per user | ✅ | desktop | desktop | ✅ | Android / Windows |
| Self-hosted, fully offline | ✅ data packs | ✅ | cache only | ✅ | ✅ |
| 3D terrain and buildings | ✅ CesiumJS | 3D view | ✅ | ✅ CesiumJS | partly |
| Timed scenarios from tasks (`move_to`, `orbit`, `patrol`) | ✅ | – | – | – | – |
| Line of sight, dead ground, terrain-aware routes | ✅ | processing tools | profile only | – | viewshed |
| MIL-STD-2525C symbols | ✅ | plugins | – | – | ✅ |
| Licence | Apache-2.0 | GPL | proprietary | Apache-2.0 | government |

Each is excellent at its own job: QGIS for analysis and cartography, Google Earth for exploring,
TerriaJS for data catalogues, TAK for live team awareness. Geo Workstation is for building and
reviewing a plan.

## How it works

```mermaid
flowchart LR
    A[Sentence or<br/>Scenario Studio] -->|optional LLM:<br/>intent only| T[Tasks<br/>start_at · move_to · hold<br/>orbit · patrol]
    T --> R[Place names resolved<br/>against a local index]
    R --> C[Deterministic compiler<br/>timed waypoints +<br/>per-task diagnostics]
    C --> Z[CZML generator]
    Z --> G[CesiumJS globe<br/>timeline playback]
    G --> H([A person reviews])
```

**The model proposes intent; code does the geometry.** A language model never writes coordinates or
CZML. Five good tasks compile while a sixth explains what is wrong with it, and an unknown place
name comes back as a question, never a guessed position. More: [UNDER_THE_HOOD.md](UNDER_THE_HOOD.md).

## What you get

| | |
|---|---|
| **Scenarios from tasks** | Say what each mover should do; the server derives every waypoint and time. Drag a timeline bar to retime; watch areas report entry, exit and dwell |
| **Terrain analysis** | Elevation profile, line of sight, viewshed, slope bands, dead ground from many observers, route exposure and terrain-aware routing |
| **Tactical symbology** | Cascading MIL-STD-2525C builder with edit-in-place; built-in renderer, licensed artwork optional |
| **Coordinates** | Decimal, DMS, MGRS, GARS, UTM, Web Mercator, read and written by one formatter and one parser; lat/lon or MGRS grid on the globe |
| **Your data** | WMS, WMTS, WFS, XYZ/TMS, ArcGIS, GeoJSON, KML/KMZ, GPX, CSV, CZML, glTF, 3D Tiles; image overlays draped on terrain |
| **Offline** | Copy-in data packs (terrain, imagery, street map, buildings) and signed transfer bundles across an air gap; a Blue Marble floor so the globe is never blank |
| **Connections** | AI server and place index set in **Settings → Connections**, tested and applied without a restart |

| Scenario playback | Coordinates and MGRS grid |
|---|---|
| <img src="docs/images/scenario.png" alt="Alpine rescue scenario playing below the Matterhorn"> | <img src="docs/images/coordinates.png" alt="MGRS grid and coordinate tools"> |
| **Terrain analysis** | **Settings → Connections** |
| <img src="docs/images/analysis.png" alt="Analysis panel"> | <img src="docs/images/connections.png" alt="AI server and place index connections with Test buttons"> |

## You stay in charge

| Concern | How it is handled |
|---|---|
| Scope | **Decision support and simulation only.** No targeting, engagement or effects logic, and none will be added |
| AI | Optional and local. It drafts tasks; you see the compiled plan before anything is drawn |
| Guessing | None. Unresolved places, impossible timings and bad tasks come back as plain-English diagnostics |
| Data | No telemetry, no CDN, no calls except to services you configure |
| Accounts | Least privilege everywhere: [FIRST_DEPLOYMENT.md](FIRST_DEPLOYMENT.md#accounts-the-least-each-system-needs) |

## Quick start

Docker with Compose. About ten minutes the first time.

```bash
git clone https://github.com/soimthe1/geo-workstation.git
cd geo-workstation
docker compose -f docker-compose.quickstart.yaml up -d --build
```

Open **http://localhost:8080**: the demo workspace is loaded. Then load the
[alpine rescue example](examples/README.md) and press play.

The build also fetches NASA WorldWind's MIL-STD-2525C symbol artwork (hash-checked).
To skip it, start with `GW_SYMBOLOGY_URL= docker compose ...` and symbols use the built-in
renderer; see [Symbology](docs/SYMBOLOGY.md#installing-the-artwork).

## Documents

| | |
|---|---|
| [docs/REFERENCE.md](docs/REFERENCE.md) | Operator manual: architecture, configuration, security, API, tests |
| [UNDER_THE_HOOD.md](UNDER_THE_HOOD.md) | Each key technique: where, why, and the alternative |
| [FIRST_DEPLOYMENT.md](FIRST_DEPLOYMENT.md) | Server installation, online or air-gapped |
| [docs/WHATS_NEW.md](docs/WHATS_NEW.md) | Feature walkthrough |
| [docs/DATA_PACKS.md](docs/DATA_PACKS.md) · [docs/GEODATA.md](docs/GEODATA.md) | Offline data |
| [docs/AI_SCENARIOS.md](docs/AI_SCENARIOS.md) · [docs/SYMBOLOGY.md](docs/SYMBOLOGY.md) | Plans from a sentence · MIL-STD-2525C |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) · [branding/](branding/README.md) | Development setup · rebranding |
| [SECURITY.md](SECURITY.md) | Reporting a vulnerability |

[Apache-2.0](LICENSE) · third-party terms in [NOTICE](NOTICE)
