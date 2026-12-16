# Feature walkthrough

A tour of the workstation's map, search, scenario and data features, in the order they are worth
trying. Each entry says where the feature is, what should happen, and — where it matters — what it
does when the thing it depends on is missing.

Nothing here needs the internet. The place index is the only optional piece, and everything
degrades gracefully without it.

---

## Before you start

```powershell
.\scripts\dev.ps1 start        # backend on :8000, frontend on :5173
```

Two things make the walkthrough much more interesting, and both are optional:

**Terrain.** With `default_terrain_provider: ellipsoid` in `config/config.yaml` the globe is
perfectly smooth — every elevation reads 0 m and nothing can block a line of sight. Set it to
`cesium` with a token, point `local_terrain_url` at your own tile server, or install the bundled
world terrain (`docs/GEODATA.md`), and the analysis and trail features have something to work with.

**The place index.** Put its address in `config/config.yaml`:

```yaml
geocoder:
  url: "http://192.0.2.10:8080"
  country_codes: "ch,at"
```

Restart the backend, then open `http://<host>:8000/api/geocode/status`. It says whether the index
answered, **which configuration files were actually read**, and shows one real record. If you set
the address and nothing happened, that endpoint tells you why — usually the value went in a file
nothing reads.

---

## 1. Search — the box at the top left of the map

Press <kbd>Ctrl</kbd>+<kbd>K</kbd> from anywhere, or click the box.

| Type this | What should happen |
|---|---|
| `matter` | Places appear as you type, grouped under **PLACES**, with the administrative context underneath each one and a type badge on the right. Click one and the camera flies there and drops a pin. |
| `46.9480, 7.4474` | A **COORDINATE** result appears *first*, with "Read as Decimal" underneath. |
| `32T LT 81849 00555` | Same, reading "Read as MGRS". No request is sent to the place index — a grid reference is never a place name. |
| `46 56 53 N 7 26 51 E` | "Read as DMS". |
| `375MK23` | "Read as GARS". |
| `EPSG:32632 E 381849 N 5200555` | "Read as UTM". |
| the name of a layer or bookmark | It appears under **LAYERS** or **BOOKMARKS**. |

Arrow keys move through the list; Enter goes to the highlighted result; Escape closes.

**Worth checking deliberately:** the line under a coordinate result says *how the text was read*.
That is there so a wrong reading is visible before you act on it.

**Putting the box away.** The magnifier at the left of the box is a toggle at any window width:
press it and the box folds to an icon; press the icon and it comes back, focused and ready to type.
On a wide window clicking the map only closes the results list; below about 1000px the box is an
overlay on the map, so Escape and clicking the map close it too.

**Without a place index** the Places group simply does not appear, a line at the bottom of the
dropdown says so once, and layers, bookmarks and coordinates all still work. If the index is
configured but down, a muted line says so under the box and nothing else changes.

## 2. Coordinates, six ways

**Rail → the compass icon.**

- Paste a position in any of the five notations into the top field and press **Use**. The line
  underneath says which notation matched.
- The conversion card shows the same position as decimal, DMS, MGRS, GARS, UTM and Web Mercator.
  Every row has a copy button.
- **Pick on map** closes the dialog, waits for a click, and comes back with that position filled in.
- **What is here** asks the place index what is at the position. Over open ground it may correctly
  say "nothing is named at this position" — that is an answer, not a failure.

**Settings → Coordinate display** changes what the status strip at the bottom shows. Set it to
MGRS and hover over the map: the readout becomes a grid reference.

**Round-trip check worth doing once:** copy the status strip's own text and paste it into the
search box. It should land where you were hovering. Decimal degrees are printed and read latitude
first everywhere, because in many regions both numbers are legal latitudes and a swapped pair would
move the camera a long way without any error.

## 3. The map grid

**Rail → the grid icon.** One button, three states: off → latitude/longitude → MGRS → off. The
tooltip says what the next press does.

Zoom in and out and watch the spacing change. At operational scale the MGRS grid draws 100 km
squares labelled with their zone, band and square (`32T LT`); closer in it subdivides to 10 km and
1 km and the labels become the digits you would write in a reference.

Above about 6° of view the MGRS grid hides itself — at continental scale it is a solid block of
colour over the map.

Grid lines are drawn with a black casing either side, the way a printed map's grid is, so they hold
up over pale rock and dark water alike.

> **Why not Cesium's own grid.** Cesium ships `GridImageryProvider`, and it is not a graticule — it
> draws the *tile* grid, at whatever level each tile happens to have loaded, so the cell size
> visibly changes across one screen. There are no labels, no round degree values and no MGRS. It
> is a tile-loading debug tool, which is why `GraticuleManager` exists.

## 4. Range and bearing lines

**Rail → the ruler icon → Draw a line** (under *Range & bearing lines*).

Click two points on the map. A line appears with a live label: distance, true bearing, and the
height difference between the ends. The panel also shows the reciprocal bearing.

**The part worth trying:** load a scenario first, then click a *mover* for one of the ends. The
line anchors to it and re-reads on every frame of playback — press play and watch the distance and
bearing change. The row gets an **anchored** badge.

Lines are named, can be renamed, hidden and removed. They are not features: they do not appear in
the layer tree, Delete does not remove them, and they are not saved with the workspace.

## 5. Place names in scenarios

In the Scenario Studio, give a mover a `move_to` with a **place name** instead of coordinates —
"Matterhorn" — and preview the plan.

With a place index configured, the name is resolved before the plan compiles, and the diagnostics
panel gets a note naming *exactly* what it matched: its type, its administrative context and its
position. A mountain name may well match an **alpine hut** first, with a warning listing the hotel
and the peak that scored comparably.

That is deliberate. Nothing guesses which one you meant — the match is stated so you can see it is
wrong and click the right place on the map instead.

**Without a place index** the name comes back unresolved, as a question for the operator.

---

## 6. Watch areas — what the plan does to ground you care about

**Scenario Studio → Watch areas.**

1. Load or build a scenario with at least one mover.
2. Press **Draw an area** and draw a polygon across its route. It is named `NAI 1` and the name
   appears on the map in amber.
3. The **Activity** list underneath fills in: *"BRAVO enters NAI-1 · 06:47 – 07:12 · 25 min inside"*.
4. **Click an event.** The clock moves to a minute before it, playback pauses, and the camera flies
   to where the crossing happens.

Things worth trying, because each is a case that had to be got right:

- **Drag a corner of the polygon.** The events recompute — the area *is* the drawing, and the ring
  is read back off it every time.
- **Give a mover a hold inside the area.** The dwell includes the time parked, not just the transit.
- **Make a patrol cross the area four times.** You get four visits, not one long one.
- **Start a mover inside the area.** It is counted from the beginning of the plan, not from a
  crossing that never happens.
- **End the plan with a mover still inside.** The event says "still inside when the plan ends" and
  carries a **no exit** badge, rather than inventing an exit time.
- **Delete the shape.** The area says its shape is gone instead of silently reporting no events.

You can also adopt a shape you already drew, from the dropdown.

## 7. Trails — where a mover has been

**Scenario Studio → Trails.** Off, 5 min, 20 min, 1 hour, All.

Press play. Ground movers leave a dashed trail in their force colour, draped over the terrain.
Tilt the camera: the trail follows the ground rather than cutting through hills.

This is the ground equivalent of the path an aircraft leaves. It has to be drawn separately
because a CZML path runs through the entity's own coordinates, so a correctly ground-clamped
vehicle would trail a line buried under the hill it is driving over.

Scrub the clock backwards and the trail shortens. On a long plan, "All" is deliberately available
but will be a solid line — which is why the control is a duration rather than a switch.

## 8. Image overlays — a scanned map on the ground

**Rail → the image icon.**

1. Zoom to roughly the right area first.
2. **Import an image** — a scanned map sheet, a screenshot, a photo of a whiteboard. Any PNG, JPEG,
   WebP, GIF or BMP.
3. It appears over the middle of your view at 75% opacity.
4. Press the **pencil** on its row, or click the picture on the map. The image gets orange corner
   handles — the same handles as every other drawn shape — and the inspector switches to
   **Properties**, which lists the editing gestures. Drag the corners onto the right ground.
5. While selected, the picture is tinted rather than covered, at whatever opacity you set, so you
   can still see what you are aligning.
6. A bar at the bottom of the map says you are editing; press **Done** (or <kbd>Esc</kbd>) to finish.
7. Back in the dialog, **Opacity** lets you see the real map through it to check the alignment, and
   **Rotation** turns the picture inside its extent for a sheet that is not north-up.

Image overlays are kept out of workspaces and are never offered as watch areas.

**What it deliberately does not do:** an arbitrary four-corner warp. That needs a projective
transform this build does not have. What you get is a rotatable image inside a north-aligned
extent, which is right for a map sheet at an angle and visibly *not* a general quadrilateral — an
image that looked placed but was wrong by an amount you could not see would be worse.

If you have a properly georeferenced raster, serve it as WMS or XYZ and use **Add Data** instead:
that will place it exactly.

The file never leaves the machine.

## 9. Identify a position

**Inspector → Properties**, with nothing selected. Press **Identify a position** and click the
ground. You get the coordinate in your chosen notation and, with a place index, what is there.

Select any symbol or model and the same panel shows *where it is*, in the notation you work in.

---

## 10. Saved map sources — the layers this installation always has

**Left rail → Map sources.**

This is the answer to "there is no internet, so where does the map come from". A saved source is a
tile server, a WMS, a served GeoJSON file or a terrain set that **this workstation** is configured
against. It is stored on the server, and it is loaded every time the application starts, *before*
any workspace is opened.

That is the whole difference from **Add Data**, which puts something on the map for this session
only. A workspace is one operator's picture and can be deleted or replaced by somebody
experimenting; the list of things that make the globe show ground must not depend on that.

**Try it.**

1. Open **Map sources** from the rail and press **Add a source**.
2. Change the **Type** and watch the form change with it. XYZ asks for a tile template and a
   maximum zoom; WMS asks for layer names, a format and a style; WMTS adds the tile matrix set;
   TMS asks only for the root directory. Each note under the form says the one thing that kind
   usually gets wrong.
3. Give it a name — that name is what you will see in the Layers panel, so call it what your team
   calls it, not what the server calls it.
4. **Save source.** Nothing is checked against the network: an integrator configures an
   installation before the network it runs on exists, and a momentary outage should not cost you
   the configuration.
5. **Apply** puts it on the map immediately, without a restart.
6. Restart the workstation. It is still there, and it loaded before anything else.

**Then open the Layers panel.** Saved sources appear in their own group, **Base maps**, each with a
small padlock — that is the mark saying "this one outlives the workspace". Everything you do to
that row is written straight back to the server:

| In the Layers panel | What is stored |
|---|---|
| The eye | `visible` |
| The opacity slider | `opacity`, written once when you let go, not once per pixel of travel |
| Up / down | the order of the saved sources, relative to each other |
| Double-click the name | `name` |
| The bin | deletes the **source**, permanently, after asking — because removing it any other way would put it back at the next start-up |
| Duplicate | a session-only copy, deliberately **not** linked to the source |

If a write fails, a red line appears at the top of the panel and the map is left as you set it. The
layer you just switched off stays off; you are told it did not save rather than having it switched
back on in front of you.

**One row per kind of data.** Installed data packs (`docs/DATA_PACKS.md`) add their own rows —
terrain, satellite, street map, buildings, boundaries, towns — one row each, with no duplicates or
style variants. The refresh button at the top of **Layers** picks up a pack copied in while the
application is running.

**The floor.** NASA Blue Marble imagery is always the bottom layer and is not listed, because it
cannot be switched off. Where nothing else reaches — outside a regional satellite pack, or on the
sea — Blue Marble shows instead of black. Behind it, as a last resort, is the low-resolution
Natural Earth imagery bundled inside Cesium: a fresh install looks unconfigured rather than broken.

**A source that fails to load** stays in the Layers panel, switched off, and a message names it
once. Silently dropping it makes a configured layer look like it was never configured, and people
go and add it again.

**Terrain** is the one kind that is not a layer. Cesium draws one terrain at a time, so terrain rows
are mutually exclusive: switching one on switches the others off.

> The `map_sources` table is created by `.\scripts\dev.ps1 db-init`.

## 11. The sketch pad — a sheet of acetate over the map

**Left rail → Sketch.** Draw with a stylus, a finger or the mouse.

This is for talking over a map: circle a thing, draw an arrow, wipe it. It is *not* drawing on the
map, which produces a feature with coordinates that gets selected, edited, saved and exported.
Conflating the two would mean every scribble became data somebody has to clean up later.

So it is aggressively temporary, and the panel says so out loud:

- nothing here is a feature, a layer, an entity or a drawing
- nothing enters the undo stack, the layer tree, a workspace or any export
- closing the application loses it

Four ink colours — deliberately **not** the affiliation colours, because a scribble does not mean
a side — and three widths. A stylus that reports pressure varies the line width along the stroke,
so it feels like a pen on hardware that has one and like a marker on hardware that does not. Every
stroke has a dark halo under it, because yellow on pale imagery and yellow on a dark sea are very
different amounts of readable.

**Undo** takes back the last stroke; **Clear** wipes the lot; <kbd>Esc</kbd> puts the pen down and
gives the map back. Leaving sketch mode keeps what you drew.

One honest limitation, stated rather than papered over: **strokes are drawn on the screen, not on
the ground**, so they stay put when you pan the map underneath them. Georeferencing every scribble
is the feature this one exists not to be.

## 12. The compass — which way is north, and how to get back to it

**Top right of the map.**

On a north-up map a compass is decoration. The moment somebody drags with the right mouse button,
or tilts to look along a valley, north is no longer up — and there is nothing on screen saying so,
so every bearing read off the map by eye from then on is wrong. This is the thing that says which
way is north, and the thing that puts it back.

- **The dial** turns with the map. The red arrow and the letter N always point at true north.
- **Press it** to turn the map back to north-up. It eases round over about a third of a second, and
  it turns the short way — from 350° it goes forward ten degrees, not backwards three hundred and
  fifty.
- **Drag it** to turn the map by hand; the needle stays under your finger, like a bezel.

Underneath it, in one strip: **tilt towards the horizon**, **look straight down**, **zoom in**,
**zoom out**, and **home**. Tilting stops at straight down rather than rolling over the top.

All of it turns the view **about the point in the middle of the screen**, not about the camera.
That distinction is invisible until you are tilted, at which point spinning the camera where it
stands would sweep the ground under the cursor sideways by kilometres — the map appears to jump
rather than to turn.

> **Why it is not the GitHub plugin.** The usual answer is `cesium-navigation`. It fails on three
> counts here, any one of them enough: an air-gapped install takes no new package, the plugin is a
> pre-module bundle written against a CesiumJS from around 2016, and it ships its own markup and
> stylesheet so it would ignore the colour tokens, the type sizes and the right-to-left mirroring
> every other control here obeys.

## 13. The tile grid — for when a map source will not behave

**Map sources → Tile grid → Web Mercator / Geographic.**

This is Cesium's own tile-coordinate overlay, and it is not a map grid: it draws the **tile
pyramid**, labelling every tile with the level, x and y the viewer is asking for, and subdividing
as you zoom. It is in the Map sources dialog because that is where you are standing when you need
it.

Two things it answers, both of which otherwise cost an afternoon:

- **A source is configured and nothing appears.** Read the numbers off the tile you are looking at
  and go and check the server. `/7/83/54.png` either exists or it does not — that turns a guess
  into a lookup.
- **A source loads but the imagery is in the wrong place.** Almost always the tiling scheme. Switch
  between the two buttons: whichever one's tile boundaries line up with the seams in your imagery
  is the scheme your server actually uses. The same check catches a TMS numbering its rows from the
  bottom instead of the top.

It is an instrument, not a layer. It never appears in the Layers panel, is never saved and never
exported — switch it **Off** when you are done.

## 14. The Apps menu

**Header, right.** Companion applications configured under `ui.apps` in `config/config.yaml` are
listed here; each opens in a new tab. An entry's URL can carry the current view (`{lat}`, `{lon}`,
`{west}`, `{south}`, ...), so a companion application can open on the area you are looking at. With
no entries the menu does not appear.

---

## Running the checks

```powershell
cd backend  && pytest -q
cd frontend && npm test -- --run
cd frontend && npx tsc -p tsconfig.app.json --noEmit    # must be silent
cd processor && python -m pytest -q
```

Browser suites, **one at a time** — they share a browser and a dev server, and editing source while
one runs makes Vite hot-reload the page mid-test:

```powershell
cd frontend
node e2e/smoke.mjs
node e2e/search.mjs        # every route into and out of the search box
node e2e/layers.mjs        # saved sources, panel write-back, the sketch pad
node e2e/navigation.mjs    # the compass, tilt/zoom, putting the search box away
node e2e/overlay.mjs       # placing, selecting, editing and deleting an image overlay
node e2e/geometry.mjs
node e2e/measure.mjs
node e2e/analysis.mjs
node e2e/symbology.mjs
node e2e/scenario.mjs
```

---

## If something looks wrong

| Symptom | Where to look |
|---|---|
| Places never appear in search | `http://<host>:8000/api/geocode/status` — it names the files it read |
| A place name in a plan stays unresolved | Same endpoint. Then the diagnostics panel, which says what it matched |
| Watch areas report nothing | Is a scenario loaded? Does the route actually cross the shape? |
| Trails do not appear | They are off by default, and aircraft use the CZML path instead |
| The MGRS grid is blank | Above ~6° of view it hides itself on purpose |
| An image overlay landed in the ocean | It is placed over the *current view* — zoom to the ground first |
| Everything analysis-related reads zero | `default_terrain_provider: ellipsoid` is a perfectly smooth Earth |
| Saved sources do not appear at all | Run `.\scripts\dev.ps1 db-init` to create the `map_sources` table |
| A layer change in the panel does not stick | The red line at the top of the panel says what the server refused |
| A saved source loads nothing | It is left in Layers switched off; check the URL in **Map sources** |
| A data pack's rows are missing | The refresh button at the top of **Layers**; the pack folder needs a `pack.json` |
| The sketch pad draws nothing | Is sketch mode still on? The rail button stays lit while it is |
| The compass is missing | It is hidden below 640px of window; the tilt and zoom buttons stay |
| A saved source shows nothing, or lands in the wrong place | Map sources → Tile grid; see section 13 |
| An image overlay cannot be clicked | Are you still in edit mode? While handles are up, clicks belong to the editor — press Done |
| The grid is faint | Check it is on the lat/lon setting, not MGRS — MGRS hides itself above ~6° of view |
