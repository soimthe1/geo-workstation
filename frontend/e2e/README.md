# End-to-end map tests

These drive the real application in a browser: they click the canvas at screen coordinates the
way a user does, rather than calling manager methods, so a passing result means the behaviour is
genuinely reachable through the UI.

## Running

Start the stack first, then run a suite:

```powershell
.\scripts\dev.ps1 start          # backend on :8000, frontend on :5173
cd frontend
npm install --no-save playwright # test-only, not an application dependency
node e2e/smoke.mjs               # confirms WebGL, picking and the scene render
node e2e/geometry.mjs            # the full geometry matrix
node e2e/measure.mjs             # distance, area and bearing readouts
node e2e/analysis.mjs            # every control in every Analysis tab
node e2e/symbology.mjs           # the MIL-STD-2525C cascade and map placement
node e2e/scenario.mjs            # playback, speed, CZML editing, clearing
```

Run them one at a time. They drive a live browser against the dev server, so editing source while
a suite is running lets Vite hot-reload the page mid-test and produces failures that have nothing
to do with the code.

Point at a different origin with `APP_URL=http://host:port`, and at a specific Chromium build
with `PLAYWRIGHT_CHROMIUM=/path/to/chrome`.

### Against the quick start (a built image)

Every suite also runs against the production image, which is how a release is checked. The image
only exposes the test hooks (`window.__cesium`, `__store`, `__modules`) when built with them:

```bash
GW_PORT=8089 GW_TEST_HOOKS=1 docker compose -f docker-compose.quickstart.yaml up -d --build
cd frontend && APP_URL=http://localhost:8089 node e2e/smoke.mjs     # and so on, one at a time
```

Run `layers.mjs` against a fresh install: it counts and reorders saved map sources, so it skips
where any already exist rather than reorder real base maps, and deletes the two it creates.
`geodata.mjs` needs a published geodata bundle and skips where there is none.

## What `geometry.mjs` covers

Drawing all eight primitives; preview cost versus an idle scene; automatic selection of a new
shape; click-to-select; clearing the selection; one-highlight-at-a-time; dragging a shape to move
it; undoing a move; one handle per vertex; reshaping by dragging a handle; handles surviving a
drag; delete by keyboard; undo and redo of a delete; undo of a draw; and Escape cancelling.

Each section clears the scene first, so failures are independent rather than cascading.

## What the other suites cover

`measure.mjs` — the live readout following the cursor, distance, area and bearing results, the
label pinned to the geometry, and cleanup of the live label.

`analysis.mjs` — elevation profile, line of sight, viewshed, slope and trafficability shading,
dead ground, multi-observer coverage, terrain-aware routing and route exposure, plus the per-tool
guidance text and the check that every marker is anchored to the terrain. Terrain sampling is
replaced with a synthetic 400 m ridge, so the expected answers are arithmetic rather than
"whatever the tiles happen to say" while the real UI and rendering are still exercised.

`scenario.mjs` — the clock and transport controls, the speed selector at 0.5x through 10x,
pressing play after the scenario has already run to its end, turning a drawn polyline into a
route with arrival times spread by distance, hand-editing the CZML and applying it, refusing
invalid CZML without breaking the globe, and clearing everything back to an empty map with the
clock released. The CZML is written in the test rather than fetched, so the suite needs neither a
backend nor an LLM and the expected clock behaviour is arithmetic.

`symbology.mjs` — building a code through the cascading dropdowns, each dropdown writing its own
position of the fifteen-character SIDC, manual function-id entry, placing a symbol on the globe,
and the builder state surviving a panel switch. It serves a small stand-in symbol package from
memory through the browser's request routing, so the package-driven path is covered without the
licensed artwork, and nothing is written to (or deleted from) `public/symbology`.

## Notes

The container used during development renders with SwiftShader, where absolute frame times are
meaningless — roughly a second per frame even on an empty scene. The performance check therefore
compares drawing against an idle baseline instead of asserting a millisecond budget.

Cesium builds ground-clamped geometry asynchronously, so a freshly drawn polygon is not pickable
for a moment. The suite waits for the shape to answer a pick before clicking it.

The container renders a smooth ellipsoid rather than real terrain, so marker *drift* — the bug
that height references fix — cannot be reproduced here: clamped and unclamped positions coincide
on a sphere. `analysis.mjs` therefore checks that every marker asks Cesium to clamp it, and the
arithmetic behind it is covered by `src/__tests__/markers.test.ts`.
