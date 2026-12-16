# Windows quick start

Everything runs through `scripts\dev.ps1`. Every command below is safe to re-run.

---

## 1. Prerequisites

| Requirement | Notes |
|---|---|
| **Node.js 20+** | `node --version` |
| **Python 3.11** | `py -3.11 --version`. `.\scripts\dev.ps1 setup` creates `backend\.venv` with it. |
| **PostgreSQL with PostGIS** | A server you already run (see §2), or the bundled container, which needs Docker Desktop. |

Check everything at once:

```powershell
cd E:\Workbench\Python\geo-workstation
.\scripts\dev.ps1 setup
.\scripts\dev.ps1 doctor
```

`doctor` reports what is present, what is missing, and whether the database is reachable. It
changes nothing. If PowerShell blocks the script, run it as:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\dev.ps1 doctor
```

---

## 2. The database

**PostGIS is an extension of PostgreSQL, not a separate database.** If you already run a
PostgreSQL server for other applications, use it — you do not need a second instance.

The connection is set in two places: host, port, database name and user under `database:` in
`config\config.yaml`, and the password as `POSTGRES_PASSWORD` in `.env`.

### Using your existing PostgreSQL

1. **Install the PostGIS extension into that server**, if it isn't there already. On Windows the
   usual route is *Stack Builder* (shipped with the EDB PostgreSQL installer) →
   **Spatial Extensions → PostGIS**. Pick the build matching your PostgreSQL major version.
   Installing it does not alter existing databases; it only makes `CREATE EXTENSION postgis`
   available.

2. **Point `database:` in `config\config.yaml` at that server** and choose a password for the
   application role in `.env`:

   ```yaml
   database:
     host: localhost
     port: 5432
     name: geoworkstation
     user: geoworkstation
   ```

   ```env
   POSTGRES_PASSWORD=choose-a-password
   ```

3. **Create the role, database and extension**:

   ```powershell
   .\scripts\dev.ps1 db-init
   ```

   It prompts for a PostgreSQL administrator password (`postgres` by default; use
   `-AdminUser someone` to change it) and then creates the role and database named in
   `config\config.yaml`, enables PostGIS inside it, and grants the necessary privileges.
   Re-running it is safe — everything it does is idempotent.

4. **Confirm**:

   ```powershell
   .\scripts\dev.ps1 doctor
   ```

   `doctor` opens a real connection and reports the server version, which database and role it
   reached, and whether PostGIS is installed.

The application only ever touches its own database. It does not read or modify anything belonging
to your other applications.

### If you have no PostgreSQL at all

A containerised one is included behind a Compose profile in `docker-compose.yaml`. With the
default settings (`database.host: localhost`, port 5432) `.\scripts\dev.ps1 start` starts it
automatically when nothing is listening on port 5432. To start it by hand:

```powershell
.\scripts\dev.ps1 db     # docker compose --profile bundled-db up -d
```

It is created with user and database `geoworkstation` and the password from `POSTGRES_PASSWORD` in `.env`
(`geoworkstation` in the template).

---

## 3. First run

```powershell
.\scripts\dev.ps1 start
```

This stops anything left over on ports 8000 and 5173, starts the bundled database if needed, runs
the backend and the frontend together in this window, waits until both answer and opens
<http://localhost:5173>. One Ctrl+C stops both. To run them in separate windows use
`.\scripts\dev.ps1 backend` and `.\scripts\dev.ps1 frontend` instead.

Then **Open Workspace → Load Geo Workstation Demo Workspace** to get layers, bookmarks, a model catalog and
an animated scenario.

Backend API docs are at <http://localhost:8000/docs>.

---

## 4. All commands

```powershell
.\scripts\dev.ps1 setup      # create the venv (Python 3.11), install packages, create .env
.\scripts\dev.ps1 start      # database if needed + backend + frontend in this window, browser
.\scripts\dev.ps1 stop       # stop the dev servers
.\scripts\dev.ps1 status     # what is running on 8000, 5173 and the database port
.\scripts\dev.ps1 logs       # follow the bundled database container's logs
.\scripts\dev.ps1 test       # backend pytest + frontend vitest
.\scripts\dev.ps1 build      # production images -> dist\geo-workstation-<timestamp>.tar
.\scripts\dev.ps1 doctor     # check prerequisites, connect to the database, change nothing
.\scripts\dev.ps1 db-init    # prepare YOUR PostgreSQL: role + database + postgis extension
.\scripts\dev.ps1 db         # start the bundled PostGIS container
.\scripts\dev.ps1 db-stop    # stop that container (data is kept in a named volume)
.\scripts\dev.ps1 backend    # FastAPI with hot reload only
.\scripts\dev.ps1 frontend   # Vite dev server only
.\scripts\dev.ps1 symbology  # install the MIL-STD-2525 artwork (downloads NASA's zip if not in the root)
.\scripts\dev.ps1 clean      # remove dist, caches and build info
```

---

## 5. Configuration

Settings live in `config\config.yaml`; `.env` holds secrets only (`POSTGRES_PASSWORD`,
`CESIUM_ION_TOKEN`, `LLM_API_KEY`). The environment never overrides the YAML file. The frontend
reads its map settings from the backend at start-up, so nothing needs a rebuild.

Two entries worth checking:

- `database:` — must name the PostgreSQL server you intend to use. Port **5432** is the
  standard PostgreSQL port and is also what the bundled container publishes.
- `ai.default` — the model server for **Scenario Studio → Parse to structured scenario**. If it
  is unreachable, everything else works and parsing returns an error. Set `enabled: false` to get
  the deterministic fallback draft instead.

---

## 6. Deploying with Docker

Production deployment is described step by step in `FIRST_DEPLOYMENT.md` in the repository root:
`.\scripts\dev.ps1 build` produces one `.tar` with all images, and `docker-compose.prod.yaml` runs
them on the target.

## 7. Notes on the database schema

The `features.geometry` column is **3D** (`geometry(GeometryZ, 4326)`).

The workstation serialises every drawing and placed model as `[longitude, latitude, height]`,
and a 2D column rejects that outright, so saving a workspace containing any drawing or model
previously failed. Writes are normalised with `ST_Force3D`, so both 2D and 3D input are accepted
and altitude survives the round trip.

Tables are created by `Base.metadata.create_all` on startup; there is no migration tool in the
project yet. **If you have a `geoworkstation` database created before this change**, the old 2D column will
still be there and saves will keep failing. A fresh database needs nothing; an existing one needs
the table dropped so it can be recreated:

```powershell
# Against your own PostgreSQL — only touches this application's table.
psql -U postgres -d geoworkstation -c "DROP TABLE IF EXISTS features CASCADE"

# Or, if you used the bundled container, discard the whole volume:
docker compose --profile bundled-db down -v
```

---

## 8. If something goes wrong

**`doctor` says the role or database is missing** — run `.\scripts\dev.ps1 db-init`.

**`db-init` says PostGIS is not available on this server** — the extension isn't installed into
that PostgreSQL yet. Use Stack Builder (*Spatial Extensions → PostGIS*) for the matching
PostgreSQL major version, then re-run `db-init`.

**Backend starts but every API call returns 500** — the database isn't reachable.
`.\scripts\dev.ps1 doctor` will say so. `/api/health` reports `"database": "unavailable"` rather
than failing outright, which is by design so the API stays inspectable.

**Backend refuses to start with `ConfigError`** — a key in `config\config.yaml` is misspelt or
looks like a secret. The message names the key; secrets go in `.env`.

**Frontend loads but the globe is blank** — `map_mode: internet` needs outbound access to
`tile.openstreetmap.org`. On an isolated network set `map_mode: offline` and `local_tms_url` to
an internal tile service in `config\config.yaml`, then restart the backend and reload.

**Uploaded 3D models don't appear** — model files are served by the backend at
`/assets/models/...`. The Vite dev server proxies that path to `http://localhost:8000`, so the
backend must be running. Files land in `data\models\` in this repository.

**Port already in use** — `.\scripts\dev.ps1 stop` frees ports 8000 and 5173.
