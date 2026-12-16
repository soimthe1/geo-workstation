# Reference

The operator manual: what runs where, how it is configured and secured, the commands, the API,
the layout of the repository and the tests. Each section links to the detailed guide.

## Architecture

```
Browser (React + CesiumJS)
   |  /api  /ws  /assets/models  /bundled  /geodata  /streetmap
   v
nginx (frontend container) ---> FastAPI backend ---> PostgreSQL + PostGIS
   |                                  |
   |                                  +--> WMS / WFS / WMTS servers, place index, LLM server
   +--> data packs (/bundled), published layers (/geodata), optional street-map tile server
```

- **Frontend** (`frontend/`): React 18, TypeScript, Vite, CesiumJS, Zustand, Tailwind, i18next.
  One Cesium manager class per concern under `src/cesium/`, all owned by `CesiumManager`.
- **Backend** (`backend/`): FastAPI, Pydantic, SQLAlchemy/GeoAlchemy2. The schema is created at
  start-up; the model catalogue, data-pack rows and (optionally) the demo workspace are seeded.
- **Processor** (`processor/`): a separate image with no network and no database that verifies
  transfer bundles and builds terrain, imagery and building packs.

Details: [ARCHITECTURE.md](ARCHITECTURE.md), [CZML_SCENARIOS.md](CZML_SCENARIOS.md),
[../UNDER_THE_HOOD.md](../UNDER_THE_HOOD.md).

## Configuration

Applied in this order, later wins:

| Layer | Holds |
|---|---|
| `config/config.yaml` | every non-secret setting, with neutral defaults |
| `config/config.<APP_ENV>.yaml` | `prod` (`docker-compose.prod.yaml`) or `quickstart` overlay |
| `config/local/` (git-ignored) | this installation's hosts and companion apps, same file names |
| `data/settings/runtime.yaml` | what was saved in **Settings > Connections** in the UI |

Secrets never sit in YAML: `POSTGRES_PASSWORD` (or `POSTGRES_PASSWORD_FILE`), `CESIUM_ION_TOKEN`
and `LLM_API_KEY` come from `.env` / `.env.prod` or the environment; an API key typed into the UI is
kept in `data/settings/secrets.json`. The loader refuses secret-looking keys and unknown keys in
YAML, naming the key. Key-by-key list: [CONFIGURATION.md](CONFIGURATION.md).

Branding (name, Arabic name, tagline, logo, favicon, companion-app icons) comes from
`branding/brand.example/`, or `branding/brand.local/` when present: [../branding/README.md](../branding/README.md).

## Security

- **No sign-in.** Anybody who can open the application can edit map sources and connections. Run
  it on a network you trust, behind your own reverse proxy and authentication if needed.
- **Least privilege for the database:** the application needs one role that owns one database with
  the PostGIS extension; `scripts/init_db.py` creates exactly that. It needs no superuser at run time.
- **Outbound calls** go only to addresses an operator configured (map services, the place index,
  the LLM server); the browser reaches them through the backend's own origin.
- **Offline bundles** are verified against Ed25519 public keys before anything is extracted
  ([GEODATA.md](GEODATA.md)).
- Report a vulnerability privately: [../SECURITY.md](../SECURITY.md).

## Commands

| Command | Does |
|---|---|
| `docker compose -f docker-compose.quickstart.yaml up -d --build` | everything, from source, with demo data |
| `.\scripts\dev.ps1 setup` / `start` / `stop` / `status` / `test` | development on Windows ([DEVELOPMENT.md](DEVELOPMENT.md)) |
| `.\scripts\dev.ps1 db-init` | role, database and PostGIS extension on an existing server |
| `.\scripts\dev.ps1 build` | images for an offline install, saved to `dist\*.tar` |
| `.\scripts\dev.ps1 symbology` | expand a licensed MIL-STD-2525 artwork package ([SYMBOLOGY.md](SYMBOLOGY.md)) |
| `.\scripts\dev.ps1 geodata-bundled` | rebuild the bundled world terrain and Blue Marble from pinned sources |
| `python -m app.geodata publish` (backend) | make imported layers visible |
| `python scripts/release_check.py` | is this tree safe to publish |

## API

Mounted at `/api`; interactive documentation at `/docs` on the backend. Groups:
`/health`, `/config`, `/settings`, `/workspaces`, `/features`, `/models`, `/gis`, `/geocode`,
`/map-sources`, `/geodata`, `/scenarios`, `/map` (external control, mirrored to browsers on
`/ws/map`), `/demo`. Details and examples: [API.md](API.md).

## Repository layout

```
backend/      FastAPI application and pytest suite
frontend/     React + CesiumJS application, unit tests (src/__tests__) and browser suites (e2e/)
processor/    geodata processor image and its tests
config/       config.yaml and its overlays (config/local/ is yours and git-ignored)
branding/     brand.example (public) and brand.local (yours, git-ignored)
data/         demo data, bundled 3D models and thumbnails; packs and imports at run time
deployment/   nginx configuration of the frontend image
docs/         guides; docs/local/ is git-ignored
scripts/      dev.ps1, database set-up, model generation, release check, publish
```

## Tests

| Suite | Run | Notes |
|---|---|---|
| Backend | `cd backend && python -m pytest -q` | the PostGIS test runs only with `TEST_DATABASE_URL` |
| Processor | `cd processor && python -m pytest -q` | |
| Frontend unit | `cd frontend && npx vitest --run` | plus `npx tsc -p tsconfig.app.json --noEmit` |
| Browser | `cd frontend && node e2e/<suite>.mjs` | one at a time, against a running app (`APP_URL=...`); see [../frontend/e2e/README.md](../frontend/e2e/README.md) |

No test reads or writes a real database, server or network service: external services are
replaced by fixtures, and configuration tests use a temporary folder.
