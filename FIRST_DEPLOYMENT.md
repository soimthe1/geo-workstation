# geo-workstation - first deployment

This guide installs geo-workstation (shown in the browser as "Geo Workstation") on a new server, step by step. You do not need to know the project. Follow the
sections in order and check the "Expected" result after each step.

Some words used below:
- **Image**: a packaged copy of a program. All images arrive together in one `.tar` file.
- **Container**: a running program, started from an image.
- **Volume**: a storage area Docker keeps for a container, so data survives a restart or upgrade.
- **Build PC**: the development computer that has the source code and internet access.
- **Target server**: the (possibly air-gapped) server where the application will run.
- **PostGIS**: the map extension of the PostgreSQL database. The application stores its
  workspaces, drawings and map sources there.

## 0. Before you start

First choose where the database will live:

- **Option A - bundled database.** A PostGIS container runs next to the application on the target
  server. Simplest; choose this if you have no PostgreSQL server.
- **Option B - existing database server.** The application uses a PostgreSQL server you already
  operate. Choose this if your organisation runs and backs up PostgreSQL centrally.

Collect these values. You will enter them in steps 3 and 4.

| Placeholder | What it is | Where to get it |
|---|---|---|
| `<SERVER>` | Hostname or IP of the target server | Your server administrator |
| `<DB_PASSWORD>` | A new password for the application's database user `geoworkstation`. Letters and digits only make the SQL in step 3 simplest | You choose it; keep it with the server's other secrets |
| `<DB_HOST>` | Option B only: hostname or IP of the PostgreSQL server, as seen from the target server | Your database administrator |
| `<DB_ADMIN>` | Option B only: a PostgreSQL administrator login (usually `postgres`) | Your database administrator |
| `<LLM_URL>` | Optional: address of the language-model server for Scenario Studio, e.g. `http://<host>:11434` (Ollama) | The team that runs the LLM server |
| `<LLM_MODEL>` | Optional: exact model name on that server, e.g. `qwen3-coder:30b` | Same team; Ollama lists them at `<LLM_URL>/api/tags` |
| `<timestamp>` | The date and time in the name of the `.tar` file, e.g. `20261007-1400` | Created by step 1 |

You need:
- On the build PC: Docker Desktop running, and this project folder.
- On the target server: Docker with the `docker compose` command, and a user allowed to run Docker
  (on Linux: member of the `docker` group, or put `sudo` in front of every `docker` command).
- Option B: a person who can run SQL as `<DB_ADMIN>` on the database server.
- Time: about 30 minutes, plus the image build (about 10 minutes on the build PC).

## 1. Build (on the build PC)

Open PowerShell in the project folder and run (the first command once per build PC: it fetches the
EGM2008 geoid grid the geodata processor image needs, and checks its SHA-256):

```powershell
.\scripts\dev.ps1 geodata-setup
.\scripts\dev.ps1 build
```

Expected: the last lines say `Done: ...\dist\geo-workstation-<timestamp>.tar` (it now
also holds the geodata processor image). If it stops with `data\bundled\... missing`, build the world
terrain and imagery once on this PC - several hours, only ever needed again when
`processor\bundled-sources.lock.json` changes:

```powershell
.\scripts\dev.ps1 geodata-bundled
```
If it fails with "docker" errors, start Docker Desktop and run the command again.

Copy these to a USB drive (or any approved transfer medium), keeping `config` and `data\models`
as folders:

```
dist\geo-workstation-<timestamp>.tar
docker-compose.prod.yaml
.env.prod.example
config\config.yaml
config\config.prod.yaml
data\models\              (the whole folder: the 3D model catalogue)
config\geodata-trust-store.json   (the aggregator's PUBLIC signing key; see docs/GEODATA.md)
data\bundled\             (the whole folder, ~0.7 GB: world terrain + Blue Marble imagery. Copy it
                           once; later upgrades only need it again if it was rebuilt)
FIRST_DEPLOYMENT.md
```

## 2. Prerequisites (on the target server)

The server needs a 64-bit Linux or Windows Server with Docker, at least 2 CPU cores, 4 GB RAM and
10 GB free disk (more if the bundled database will hold large imports). Users need a browser with
WebGL (any current Chrome, Edge or Firefox).

Create a folder named `geo-workstation` (for example `/opt/geo-workstation`
on Linux or `D:\Apps\geo-workstation` on Windows), copy everything from step 1 into it,
and create an empty `data/imports` folder, so it looks like this:

```
geo-workstation/
  docker-compose.prod.yaml
  .env.prod.example
  FIRST_DEPLOYMENT.md
  geo-workstation-<timestamp>.tar
  config/
    config.yaml
    config.prod.yaml
  data/
    models/
    imports/
```

Open a terminal in that folder (all commands below run there) and check Docker:

```bash
docker --version
docker compose version
```

Expected: both print a version number. If `docker compose` is unknown, install the Docker Compose plugin.

Check that port 8080 is free (the application will use it):

```bash
docker ps --format "{{.Ports}}" | grep 8080
```

Expected: no output. If something is listed, another container uses 8080: change `"8080:80"` in
`docker-compose.prod.yaml` to a free port such as `"8090:80"`, and use that port everywhere below.
Open the port in the server firewall for the users' network.

Option B only: check that the target server reaches the database server on port 5432:

```bash
nc -zv <DB_HOST> 5432                                  # Linux
Test-NetConnection <DB_HOST> -Port 5432                # Windows PowerShell
```

Expected: `succeeded` / `TcpTestSucceeded : True`. If not, ask the network team to open port 5432
from the target server to the database server.

Optional, for Scenario Studio: check the LLM server:

```bash
curl <LLM_URL>/api/tags
```

Expected: a JSON list that contains `<LLM_MODEL>`. Without it everything works except turning a
typed description into a scenario.

## 3. External setup

### Option A - bundled database

Nothing to prepare. On first start the PostGIS container creates the database `geoworkstation`, the user
`geoworkstation` with `<DB_PASSWORD>` from `.env.prod`, and the PostGIS extension is enabled by the
application. The data lives in the Docker volume `geo-workstation_geoworkstation-postgis`.

### Option B - existing PostgreSQL server

Runs on the database server (or any PC with `psql` that can reach it), as `<DB_ADMIN>`.

1. Check that PostGIS is installed on that server:

   ```bash
   psql -h <DB_HOST> -U <DB_ADMIN> -d postgres -c "SELECT name, default_version FROM pg_available_extensions WHERE name = 'postgis';"
   ```

   Expected: one row, `postgis | 3.x.x`. If there are `(0 rows)`, PostGIS must be installed on the
   server first (Linux: the `postgis` package for your PostgreSQL version, e.g.
   `postgresql-16-postgis-3`; Windows: Stack Builder -> Spatial Extensions -> PostGIS). It is an
   extension of the existing server; no second PostgreSQL is needed.

2. Create the user and the database:

   ```bash
   psql -h <DB_HOST> -U <DB_ADMIN> -d postgres
   ```

   ```sql
   CREATE ROLE geoworkstation LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '<DB_PASSWORD>';
   CREATE DATABASE geoworkstation OWNER geoworkstation;
   REVOKE ALL ON DATABASE geoworkstation FROM PUBLIC;
   \c geoworkstation
   CREATE EXTENSION IF NOT EXISTS postgis;
   ALTER SCHEMA public OWNER TO geoworkstation;
   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
   SELECT postgis_full_version();
   \q
   ```

   Expected: `CREATE ROLE`, `CREATE DATABASE`, `REVOKE`, `You are now connected to database
   "geoworkstation"`, `CREATE EXTENSION`, `ALTER SCHEMA`, `REVOKE`, then one line starting with
   `POSTGIS="3.`.

   This is the least the application needs, and no more: it creates and migrates its own tables at
   start-up, so it owns its one database and its `public` schema, and nothing else on the server. It
   is not a superuser, cannot create databases or roles, and other users of the server cannot connect
   to its database. The extension is created here by `<DB_ADMIN>` because `CREATE EXTENSION postgis`
   needs rights the application account deliberately does not have; the application's own
   `CREATE EXTENSION IF NOT EXISTS` at start-up is then a no-op. If `CREATE ROLE` says the
   role already exists, run `ALTER ROLE geoworkstation PASSWORD '<DB_PASSWORD>';` instead and continue.

3. Allow the target server to log in. On the database server, `postgresql.conf` must listen on the
   network (`listen_addresses = '*'` or the server's address) and `pg_hba.conf` needs a line such as:

   ```
   host    geoworkstation    geoworkstation    <target server IP>/32    scram-sha-256
   ```

   Then reload PostgreSQL (`SELECT pg_reload_conf();` as `<DB_ADMIN>`).

4. Check from the target server:

   ```bash
   docker run --rm postgis/postgis:17-3.5 psql "postgresql://geoworkstation:<DB_PASSWORD>@<DB_HOST>:5432/geoworkstation" -c "SELECT 1;"
   ```

   (Run this after `docker load` in step 5 if the server has no internet.) Expected: a column `?column?`
   with the value `1`. `no pg_hba.conf entry` or `timeout` means item 3 is not done yet.

The application creates its own tables on first start.

### Accounts: the least each system needs

| System | Account | Needs |
|---|---|---|
| PostgreSQL | `geoworkstation` (above) | owner of its one database; **not** a superuser, no rights elsewhere |
| Docker host | a service user in the `docker` group | start/stop these containers; no interactive login needed |
| AI model server (optional) | an API key only if the server requires one | permission to list models and run inference - nothing administrative |
| Place index (optional) | none | read-only HTTP search |
| WMS / WMTS / WFS / tile servers | a read-only account if the server requires one | read access to the layers you add |

The application never needs an administrator account at run time. Keys go in `.env.prod` (or
**Settings > Connections** for the AI server), never in `config/*.yaml`.

## 4. Configuration

`config/config.prod.yaml` lists every setting of `config/config.yaml` with its production value;
you only edit the values. Open `config/config.prod.yaml` in a text editor and set the database address:

```yaml
database:
  host: postgis          # Option A (bundled database)
# host: <DB_HOST>        # Option B (existing server); add "port: <port>" if it is not 5432
```

On an air-gapped network also keep `default_terrain_provider: ellipsoid` (already set) and, if you
have internal map services, add for example:

```yaml
map_mode: offline
local_tms_url: "http://<tile-server>/{z}/{x}/{y}.png"
local_terrain_url: "http://<terrain-server>/"
```

For Scenario Studio with a language model, change the `ai:` block:

```yaml
ai:
  default:
    enabled: true
    base_url: <LLM_URL>
    model: <LLM_MODEL>
```

- Never use `localhost` or `127.0.0.1` for a server address: inside a container that is the
  container itself. For PostgreSQL on the Docker host itself use `host.docker.internal`.
- Indentation matters in YAML: use spaces, exactly as shown.

Create the secrets file:

```bash
cp .env.prod.example .env.prod          # Linux
copy .env.prod.example .env.prod        # Windows
```

Open `.env.prod` and replace `<DB_PASSWORD>` after `POSTGRES_PASSWORD=` with the password you chose.
Leave `CESIUM_ION_TOKEN` and `LLM_API_KEY` empty unless you were given values for them. On Windows,
make sure the file is saved as `.env.prod`, not `.env.prod.txt` (check with `dir /a`).

Geodata bundles (offline terrain and buildings from geodata-aggregator): check that
`config/geodata-trust-store.json` holds the aggregator's **production** public key, with no entry marked
`"demo": true` (those are refused in production). Create the intake folder:

```bash
mkdir -p data/geodata/intake            # Linux
mkdir data\geodata\intake               # Windows
```

## 5. First start

Load the images (use the real file name):

```bash
docker load -i geo-workstation-<timestamp>.tar
```

Expected: four lines, `Loaded image: geo-workstation-backend:latest`,
`Loaded image: geo-workstation-frontend:latest`, `Loaded image: postgis/postgis:17-3.5` and
`Loaded image: geo-workstation-processor:latest`.

Start the application.

Option A (bundled database):

```bash
docker compose -f docker-compose.prod.yaml --env-file .env.prod --profile bundled-db up -d
```

Option B (existing server):

```bash
docker compose -f docker-compose.prod.yaml --env-file .env.prod up -d
```

Expected: lines ending in `Started` for `backend` and `frontend` (and `postgis` with option A).
Use the same command every time you start the application again. The backend creates its tables
and loads the demo workspace on first start; there is no separate migration step.

## 6. Verify

Wait 30 seconds, then:

```bash
docker compose -f docker-compose.prod.yaml ps
```

Expected: `backend` and `frontend` (and `postgis`, option A, as `healthy`) with status `Up`.

Check the application and its database connection (on Windows use `curl.exe`):

```bash
curl http://localhost:8080/api/health
```

Expected: `{"status":"ok","database":"ok",...}`. `"database":"unavailable"` means the backend cannot
reach PostgreSQL; see step 7.

Optional, if you enabled the language model:

```bash
curl http://localhost:8080/api/config/llm
```

Expected: `"reachable":true` and `"model_present":true`.

Finally open `http://<SERVER>:8080` in a browser on a user's PC. Expected: the globe with the
toolbar. Choose **Open Workspace -> Load Geo Workstation Demo Workspace**: layers, bookmarks, 3D models and an
animated scenario appear. That confirms the browser, nginx, the backend and the database all work.

**Layers -> Base maps** lists `Terrain - World (ETOPO 2022, bundled)` and two Blue Marble rows: the
globe has terrain and imagery with no server at all.

Optional - import the first geodata bundle (copy `geobundle-...tar` into `data/geodata/intake` first):

```bash
docker compose -f docker-compose.prod.yaml --env-file .env.prod run --rm processor import-intake
docker compose -f docker-compose.prod.yaml --env-file .env.prod exec backend python -m app.geodata publish
```

Expected: `geobundle-...tar: ready`, then `terrain-copdem: created -> ...` and
`buildings-overture: created -> ...`. Reload the browser: both rows appear in Base maps.
A `rejected` line names the problem and the fix (full table: `docs/GEODATA.md`); nothing published changes.

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `docker compose up` tries to download images and fails | The images were not loaded | Run the `docker load` command from step 5 first |
| `couldn't find env file` | `.env.prod` missing or named `.env.prod.txt` | Redo the last part of step 4 |
| `required variable POSTGRES_PASSWORD is missing` / `set POSTGRES_PASSWORD in .env.prod` | The password line in `.env.prod` is empty | Fill it in (step 4) |
| `/api/health` shows `"database":"unavailable"` | Wrong `database.host`, firewall, `pg_hba.conf`, or wrong password | Check `docker compose -f docker-compose.prod.yaml logs backend`; fix `config/config.prod.yaml` or `.env.prod`, then `docker compose -f docker-compose.prod.yaml restart backend` |
| Logs show `password authentication failed` with option A | The `geoworkstation-postgis` volume was created earlier with a different password; the password only applies when the volume is first created | Put the original password in `.env.prod`, or (losing its data) remove the volume: `docker compose -f docker-compose.prod.yaml --profile bundled-db down -v`, then start again |
| Logs show `ConfigError` naming a key | A typo, wrong indentation, or a secret written in `config/*.yaml` | Fix the named key (secrets go in `.env.prod`), then start again |
| Logs show `could not open extension control file ... postgis` | PostGIS is not installed on the existing server | Install it on the database server (step 3, option B, item 1) |
| The browser cannot open `http://<SERVER>:8080` | Firewall or port in use | Open the port in the firewall; check step 2 |
| The globe is blank or grey | `map_mode: internet` without internet access | Set `map_mode: offline` and the `local_*` URLs (step 4), then `docker compose -f docker-compose.prod.yaml restart backend` and reload the browser |
| 3D model catalogue is empty | `data/models` was not copied | Copy the `data\models` folder from the build PC into `data/models` and restart the backend |
| `/api/config/llm` shows `"reachable":false` | The server cannot reach `base_url`, or it says `localhost` | Fix `ai.default.base_url` in `config/config.prod.yaml`, check the firewall, restart the backend |

To see what the application is doing: `docker compose -f docker-compose.prod.yaml logs -f` (Ctrl+C to leave).

Upgrades later: copy the new `.tar`, run `docker load -i <new tar>`, then the start command from step 5 again.
Configuration changes: edit `config/config.prod.yaml` and run `docker compose -f docker-compose.prod.yaml restart backend`.
