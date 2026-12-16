# Implementation status

This file distinguishes implemented development-build behavior from deliberate extension points. It is not a mock-feature list.

## Implemented and wired

- React/TypeScript/Vite full-screen Cesium workstation shell; dark/light and English/Arabic i18n structure.
- Configurable public/offline imagery and terrain adapters; OSM/XYZ/TMS/WMS/WMTS/ArcGIS imagery and URL-based/ion/ellipsoid terrain.
- WMS/WFS/WMTS capability discovery through FastAPI; WFS GeoJSON loading.
- GeoJSON, KML/KMZ, CZML, GPX and CSV import; 3D Tiles loading; GLB/gltf catalog upload and local serving.
- Layer groups, visibility, opacity, rename, duplicate, remove, zoom and ordering controls.
- Point/multipoint/polyline/route/polygon/rectangle/circle/ellipse drawing with undo/redo.
- Interactive editing for created polylines/polygons, rectangle bounds, circle/ellipse handles and whole-feature movement.
- Coordinate display/conversion for WGS84, DMS, Web Mercator and UTM.
- Geodesic/straight-distance calculation library, area, bearing and terrain height/profile sampling.
- Terrain analysis suite, all driven from one shared sampled elevation grid so a single terrain
  fetch serves every tool:
  - elevation profile with climb, descent and steepest grade;
  - point-to-point line of sight with 4/3-Earth refraction, the correct mid-span Earth bulge, the
    first obstruction, and the observer height needed to clear it;
  - 360-degree viewshed by radial sweep;
  - slope and trafficability shading in five classes (easy going / passable / difficult / severe /
    impassable) with the share of the area in each;
  - dead ground: every cell no observer can see;
  - multi-observer coverage: how many observers see each cell, so single-observer ground and gaps
    are visible;
  - terrain-aware routing (A* with a slope penalty and a hard slope limit) that can additionally be
    weighted to stay out of sight of the placed observers;
  - route visibility: a planned or drawn route coloured by exposure, with exposed distance and
    longest concealed run.
- Every analysis tool carries in-panel guidance: the question it answers, numbered steps, a colour
  key for reading the result, and the caveats that would otherwise make the output misleading.
- MIL-STD-2525C symbology: a cascading builder that assembles any fifteen-character SIDC by
  choosing what a thing is one level at a time; a built-in vector renderer for frames, fills,
  status, echelon marks and headquarters/task-force/feint decoration; an offline loader for the
  standard symbol artwork package, which also supplies the complete function-id hierarchy to the
  dropdowns; placement on the globe; and symbols carried through CZML so they animate along a
  scenario route. See `docs/SYMBOLOGY.md`.
- Every marker on the globe — sight lines, viewshed and route endpoints, observers, range-ring
  labels, measurement labels, edit handles and tactical symbols — is anchored to the terrain with
  a Cesium height reference, so it stays on the ground it marks when the camera tilts or rotates.
- Bookmarks, model placement/transforms, clustering and derived globe heatmap imagery.
- First-class Cesium clock/timeline playback, visual waypoint editor and scenario entity model assignment.
- Strong Pydantic scenario schema -> validation -> deterministic CZML; AI output cannot bypass schema validation.
- OpenAI-compatible and Ollama-compatible LLM clients with LLM-disabled fallback. The scenario
  parser is given a description of the workspace — the tactical symbols already placed and the
  names the operator calls them by, the 3D model catalogue, the lines drawn on the map, the
  current view and today's date — so a request like "move A to the coast" or "send the helicopter
  to the airfield" binds to real objects instead of being invented. Every id the model returns is
  checked against that context before use: a model URL is taken from the catalogue rather than
  from the model, and an unrecognised id is dropped rather than rendered.
- Scenario alternatives metric comparison and planned-vs-actual GPX/GeoJSON/CSV route comparison.
- Relational PostgreSQL/PostGIS model for workspaces, overlays, layers, features, styles, bookmarks, sources, models, scenarios/entities/waypoints/versions/settings.
- Workspace save/restore plus PostGIS snapshot persistence for user drawings and placed models.
- Spatial bbox feature API and typed REST-to-WebSocket map control.
- Demo workspace/data/models/scenario; Docker Compose; nginx; air-gap image transfer/configuration docs.

## Deliberate extension points

These are architected but are not claimed as full specialist-GIS implementations in this version:

- topology validation and editing of complex multi-geometries/holes;
- full server-side WMS style preview/legend editing and arbitrary SLD authoring;
- downloadable EPSG registry / arbitrary projection-definition management beyond the included coordinate modes;
- production-scale heatmap/vector tiling for millions of records (use server-side tiles/primitives rather than entity mode);
- hydrology (watershed, flow accumulation, flood fill) and terrain corridor-width analysis;
- surface-feature modelling: vegetation, buildings and other above-ground clutter are not
  represented, so visibility results are bare-earth only;
- radio-frequency propagation beyond bare line of sight (no Fresnel-zone or diffraction modelling);
- statistical track-matching beyond the included route length/checkpoint-deviation comparison;
- enterprise authentication (GIS remains decoupled; AUTH_ENABLED is false for development);
- production geocoder integration (designed to be an adapter, but no public geocoder is required by the build).

## Validation performed

- Backend unit tests: **43 passed**.
- Live PostGIS CRUD/spatial test: present but skipped unless `TEST_DATABASE_URL` points to a
  disposable PostGIS database.
- Frontend unit tests (`npx vitest run`): **111 passed**. These include the visibility and routing
  maths checked against synthetic surfaces whose answers are known by hand — a flat plane, a
  triangular ridge, a vertical wall and a sealed cliff — rather than against whatever a terrain
  server happens to return, plus SIDC composition, parsing, validation and the cascading
  hierarchy, and the marker-anchoring geometry.
- Frontend production build (`npm run build`): clean.
- Browser end-to-end suites, run against a real CesiumJS scene in headless Chromium with
  SwiftShader software rendering:
  - `e2e/geometry.mjs` — 25 passed (draw, select, move, reshape, delete, undo/redo);
  - `e2e/measure.mjs` — 6 passed;
  - `e2e/analysis.mjs` — 52 passed (every control in every Analysis tab);
  - `e2e/symbology.mjs` — 42 passed (the SIDC cascade, search, artwork composition including a
    pixel-level check that the white stencils are tinted, placement, selection and moving);
  - `e2e/scenario.mjs` — 34 passed (playback, speed, CZML editing, route from a drawing, clearing,
    and the workspace context handed to the scenario parser).

The end-to-end suites drive the application through screen coordinates on the canvas, so they
exercise the same picking, rendering and event paths a user does.
