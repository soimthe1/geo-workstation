# Development

Use Node 20+ and Python 3.11. Everything runs through `scripts/dev.ps1`:

```powershell
.\scripts\dev.ps1 setup     # backend\.venv, npm packages, .env from .env.example
.\scripts\dev.ps1 start     # bundled PostGIS if needed, backend + Vite in this window, browser
.\scripts\dev.ps1 test      # pytest + vitest
```

The bundled PostGIS container is defined in `docker-compose.yaml` behind the `bundled-db`
profile (`.\scripts\dev.ps1 db` / `db-stop`).

The frontend copies Cesium `Workers`, `Assets`, `ThirdParty`, and `Widgets` into `/cesium` during Vite build and defines `CESIUM_BASE_URL=/cesium`. Public imagery is behind `runtimeConfig` and provider adapters. Do not add service URLs directly to React components.

When implementing a new GIS provider, add a provider adapter plus a layer type rather than branching throughout the UI. New file imports go through `src/cesium/importers`.
