# Architecture

## Runtime

```text
Browser / React UI
  ├─ Zustand workspace/UI state
  ├─ CesiumManager
  │   ├─ CameraManager / CoordinateManager / TerrainManager
  │   ├─ LayerManager / FeatureManager / SelectionManager
  │   ├─ DrawingManager / MeasurementManager / HeatmapManager
  │   ├─ ModelManager / ScenarioManager / TimelineManager
  │   └─ Provider adapters + importer adapters
  ├─ TanStack Query → FastAPI REST
  └─ WebSocket /ws/map ← broadcast map commands

FastAPI
  ├─ workspace / feature / model / scenario APIs
  ├─ GIS WMS/WFS/WMTS capabilities proxy
  ├─ deterministic CZML generator
  ├─ optional OpenAI-compatible/Ollama parser
  ├─ REST-to-WebSocket control hub
  └─ SQLAlchemy → PostgreSQL/PostGIS
```

## Module boundaries

Cesium managers own Cesium objects and browser interaction. React components only invoke manager APIs and maintain presentation state. Backend scenario code owns validation and CZML generation. The LLM only produces an intermediate scenario schema. Database models keep workspaces, layers, overlays, bookmarks, features, model assets and scenario hierarchy separate rather than storing the system as one JSON blob.

## Data model

`workspaces` owns `overlays`, `layers`, `bookmarks`, and `scenarios`. `features` references workspace/layer/overlay and stores SRID 4326 PostGIS `geometry`, JSONB properties/style, and temporal columns. `scenarios` own `scenario_entities`; entities own ordered `scenario_waypoints`. `scenario_versions` stores validated schema/CZML snapshots for replay/audit. `model_assets` is a reusable global catalog. `data_sources`, `styles`, `workspace_settings`, and `users` are independent extension points.

## Performance

Use imagery providers for raster services, DataSources/Entities for normal interactive vector data, entity clustering for dense points, 3D Tiles for streamed 3D, and PostGIS bbox queries for server-side spatial filtering. Large future datasets should use primitives or server-generated tiles rather than one React component per feature.
