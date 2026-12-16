# UI redesign — what was adopted, and what is deliberately not built yet

Source: `geospatial-ui-redesign` package — four wireframes, a design-token sheet, an icon sprite
and an implementation guide.

The wireframes are visual direction from a designer, not a specification of this build. They show
a product with live tracks, sensor models, threat scoring and an intelligence feed. **This pass
changed only the look, feel and layout. No functionality was added, removed or faked.** The good
ideas that need new capability are recorded at the bottom so they are not lost.

---

## Adopted

### The token system

`design-tokens.css` is now the palette, spacing and radius scale, re-declared inside
`src/index.css` so the light theme, focus rings and component classes live in one file. A second
stylesheet defining half the variables is how a theme ends up half-applied.

The supplied tokens are dark-only. The light theme keeps the same *roles* — one shell, one panel,
one raised panel, one border — so every component works unchanged in both.

Two rules from the guide are treated as load-bearing rather than cosmetic:

- **Force colours are semantic.** `--friendly`, `--hostile`, `--neutral`, `--unknown` mean
  affiliation and nothing else. A destructive button uses `--danger`. On a tactical display a red
  border that does not mean "hostile" is a hazard, so the two are separate variables even though
  they currently resolve to the same hex.
- **State is never carried by colour alone.** The active rail button has a bar on its leading edge
  and `aria-pressed`; the active tab has an underline as well as a fill.

### The shell is a grid, not a stack of overlays

Everything used to be absolutely positioned over a full-bleed map, so each panel carried knowledge
of the others' sizes — the inspector's height was literally `bottom: timelineVisible ? 80 : 28`.
The regions are now grid tracks:

| Region | Size | Was |
|---|---|---|
| Header | 56px | 48px, floating, 18 buttons scrolling sideways |
| Tool rail | 52px | a floating column of unlabelled icons over the map |
| Map | whatever is left | full-bleed, with everything else on top of it |
| Inspector | 360px, collapsible | a translucent sheet with hand-computed offsets |
| Timeline | 56px, under the map | absolutely positioned, overlapping the status bar |
| Status strip | 32px | 28px |

The map is an inset surface with its own border and radius, which is what lets the panels be
opaque and docked instead of translucent sheets over the globe.

**This is why `MapViewport` now owns a `ResizeObserver`.** The container resizes independently of
the window — opening the inspector changes the canvas while the window stays still — and Cesium
only listens for *window* resize events. Without it the scene renders stretched until something
else triggers a reflow.

### Navigation split in two

The guide's model is a header for global actions and a leading rail for context. Previously both
lived in one header row that grouped nothing and repeated four of the rail's own buttons.

- **Header** — actions on the document: New, Open, Save, Save As, Add Data, Import, Export,
  Search. Then identity on the left and settings/help/theme on the right.
- **Rail** — three groups separated by rules: *navigate* (camera and pointer mode), *create* (draw,
  measure, coordinates, bookmarks, heatmap), *panels* (the seven workspace panels).

Every rail button has a tooltip and an `aria-label`. The rail is compact and the operators of this
application are not GIS specialists, so nothing is expected to be recognised from its glyph alone.
The inspector's text tabs remain as the discoverable route to the same panels.

One duplicate was removed on the way: "Place 3D Model" and the Models panel were the same action.

### Typography and density

The guide sets a 13px floor for body text and 32px for controls. The panels were built on
Tailwind's default `xs` (12px) with `text-[10px]` for metadata, which is not readable on an
operations display at arm's length. The scale is redefined once in `tailwind.config.js` — `xs` is
13px, `sm` is 14px, and a new `2xs` at 11px gives genuinely secondary metadata somewhere to go.
Every `text-[10px]` became `text-2xs`.

### Smaller things

- Nine inspector tabs **wrap** instead of scrolling sideways. A horizontal scroller hid the last
  three behind a gesture nobody discovers — the panel looked as though it had six tabs.
- `prefers-reduced-motion` is honoured, per the guide's reduced-motion playback note.
- Focus is visible on keyboard focus only, on every control.
- An optional classification marking in the status strip, from `ui.classification` in `config/config.yaml`. **Empty by
  default and hidden when empty** — a display that says SECRET because nobody configured it is
  worse than one that says nothing, because an operator cannot tell a real marking from a
  placeholder.

### Not adopted: the icon sprite

`assets/icons/geospatial-icons.svg` holds 16 symbols. All 16 already exist in lucide-react, which
is used throughout the application and is already in the bundle. Adopting the sprite would mean
two icon systems with two visual weights, which looks worse than one. The identity mark is drawn
inline in `BrandMark.tsx` in the sprite's style, because that one *is* identity rather than a
generic glyph.

---

## Good ideas held back — these need capability we do not have

Recorded so they are not lost. **None of these should be built as chrome before the thing behind
them exists**; a planner who finds one hollow control starts doubting the ones that work.

| Idea | Wireframe | What it needs first |
|---|---|---|
| Live track feed, "LIVE" badge, connection/latency readouts | 1, 3, 4 | A real track source. The WebSocket hub exists but nothing feeds it. Today's badge would assert liveness we cannot deliver. |
| Sensor coverage cones and radar fans | 1, 2, 3 | Honestly buildable as a **line-of-sight volume** from the existing viewshed engine, labelled as that. As "radar coverage" it implies RF propagation, detection probability and RCS. |
| Threat posture gauge, confidence scores, causal links | 4 | An assessment model. Nothing in this build scores threat or confidence. |
| Intelligence source filters (SIGINT/IMINT/HUMINT/OSINT) | 4 | Source-tagged data. We have layers, not multi-source intelligence records. |
| Weather, sea state, tides in the status strip | 1 | A data source. Air-gapped, there is none. |
| Live Events feed | 3 | An event bus with provenance. The scenario compiler's diagnostics are the honest seed for this. |
| Commander Briefing, Export Brief | 4 | A reporting pipeline. Real, valuable, and a project of its own. |
| Layer counts next to every layer group | 1 | Cheap and honest — feature counts per layer. Worth doing. |
| Grouped global nav (Operations / Intelligence / Planning / Assets / Reports) | all | Only earns its place once there are enough screens to group. With one workspace it adds a click. |
| Asset library, mission tree, task inspector, multi-track Gantt | 2, 3 | **Built — see Part 2 below.** |
| Drag a timeline bar to retime an action | 2, 3 | **Built — see Part 3 below.** |
| "Attack" / "Engage" task types | 2, 3 | Out of scope by design. This build is decision-support only. A timed *Action on objective* carries the planning meaning with no effects model. |

---

# Part 2 — Scenario Studio

The second pass, against the Tactical Mission Planner reference. Same rule as above: **presentation
over data that already existed.** Nothing new is computed, no schema changed, no endpoint added.

## The asset library

A grid of sixteen asset templates — air, land, sea, sensors, other — with search and domain
filters. Picking one writes four fields that were already there: `symbol`, `model_url`,
`asset_type` and (only if the mover has never been renamed) `name`.

Two limits are deliberate and worth keeping:

- **Every model in the catalogue is a file already in `frontend/public/models/`.** Nothing is
  downloaded. A catalogue entry naming a file that is not there fails silently at placement time —
  the mover simply has no model and nothing says why — so a test asserts the list against the nine
  shipped files.
- **No speed envelopes, payloads or performance figures.** Those imply a plausibility model this
  build does not have, and a number on screen that nothing checks is worse than no number. That
  belongs with roadmap step 3, which enforces it.

The tile's picture is the *actual* MIL-STD-2525 symbol for that asset on the selected side, drawn
by the renderer the globe uses. It recolours when the side changes, so a red-force asset visibly
becomes red. Changing a mover's side re-composes a template's code — but a **hand-typed code is
left exactly as typed**, because that one is the operator's.

## The mission tree

Collapsible: side, then group, then mover, with the symbol thumbnail, the asset type and a
task/waypoint count on each row. Affiliation is carried by a coloured rule *and* a label, never by
colour alone. Diagnostics roll up to a severity marker per row with the message on hover.

## Actions, with parameters

Each action row now shows the intention as a sentence, **the time window the compiler worked out
for it**, and a compiled tick or the compiler's complaint. A chevron opens the action's numeric
parameters for editing — speed, hold length, orbit radius and duration.

That last part is the one behavioural addition in this pass, and it is small: previously a task
could only be deleted and re-added to change a number, which meant re-picking the point on the map
to fix a wrong speed. It changes no schema and no contract.

The row itself is **not a button**. Its text is the task description, and a button wrapping it
would take that text as its accessible name — "Move to Lausanne at 40 km/h" contains "Move to", which
is the name of the control that *adds* one. Two elements answering to the same name is ambiguous
for a screen reader and for a test, so the disclosure lives in its own chevron.

## The mission timeline

One track per mover, one bar per action, a diamond per waypoint, a playhead following the clock,
and an axis that ticks in round numbers chosen from the span rather than a fixed count.

**Read-only, and deliberately so.** Every bar is derived from the compiled waypoints — each carries
`metadata.task`, the index of the action that produced it — so this is a picture of the plan the
compiler produced, not a second place to author it. Dragging a bar to retime an action is real
functionality with real consequences for the schema; it belongs with the step that builds it
properly. `ganttModel.ts` is pure arithmetic with nineteen unit tests, and the action rows read
their time windows from the same derivation so a row and its bar can never disagree.

## On the map

**Waypoint markers, one per action** — `WP1 · start`, `WP2 · move to`, `WP3 · orbit` — numbered so
that "WP3" and "action 3" are the same thing, coloured by affiliation.

Per *action*, not per compiled sample: an orbit compiles to twenty-five waypoints a few hundred
metres apart, and labelling every one drew twenty-five overlapping labels on top of each other,
turning the map into an unreadable smear exactly where the interesting thing was happening.

They live in **their own data source**, never in `viewer.entities` and never in the CZML source, so
clearing cannot leave orphans, the drawing tools' entity counts are unaffected, and the scenario's
packets stay exactly as the generator emitted them. The overlay removes its data source when empty
rather than lingering as an empty one — code and tests all over the application reach for
`viewer.dataSources.get(0)` expecting the scenario, and an always-present extra source silently
shifts that index.

A **scenario clock** chip sits over the map showing the time being played, the date and the speed.
It is on the leading edge so it can never land under the "Open Panel" affordance in the opposite
corner.

## A real bug this uncovered

`ScenarioManager.load()` awaited `viewer.zoomTo()`. `zoomTo` resolves only when the camera flight
finishes, and a flight that is interrupted — or still running on a slow renderer — leaves the
promise pending forever. **`load()` could therefore hang, and anything a caller sequenced after it
silently never ran.** Nothing had ever been sequenced after it before, so the bug was invisible;
adding the waypoint markers made it appear as "the markers just don't show up", with no error
anywhere.

Framing the plan is a courtesy, not part of loading it. The flight is now started and not awaited,
so `load()` resolves as soon as the data is actually on the globe.

## Still held back

Everything in the table above stays held back. Specifically **not** built here: sensor coverage
cones (needs a detection model, or honest relabelling as a line-of-sight volume), engagement or
"Attack" actions (outside this build's stated boundary), live tracks, threat scoring, and
drag-to-retime on the timeline.

---

# Part 3 — Drag to retime, and guidance on demand

## Dragging a bar

**The rule that makes this safe: a drag is translated into a change to an action's own parameters,
never into an edit of a compiled waypoint.** Waypoints are derived, so writing one is undone by the
next compile — the bar would spring back and the operator would rightly conclude the feature was
broken. Everything is therefore mapped onto a field the compiler already reads, which is why
drag-to-retime needed **no schema change at all**.

Two gestures, two meanings:

| Gesture | Means | Written as |
|---|---|---|
| Drag the body | when the action starts | a `hold` before it — lengthened, inserted, or removed when dragged away. The first action shifts the whole plan's start time. |
| Drag the trailing edge | how long it takes | `minutes` for a timed action; **speed** for a move, because duration is distance ÷ speed and the drag cannot move where the leg ends |

Scaling a move by the ratio of durations is exact and needs no geodesy in the browser: the distance
cancels. A drag earlier than the previous action can finish is **refused with a message** rather
than silently clamped to zero — a plan that quietly ignores a gesture reads as broken.

The translation lives in `ganttModel.ts` as pure functions (`shiftTaskStart`, `resizeTask`) with
nineteen tests, including one asserting they never mutate their input.

### How the edit reaches the plan

The timeline is part of the shell; the scenario being edited lives in the Scenario Studio's own
state. Rather than hoisting the whole editor into the store, a drag posts its result to
`scenarioEdit` and the studio applies it. Two effects, deliberately separate:

1. fold the new task list into the scenario;
2. recompile — on the *next* render, so `preview` closes over the new tasks.

Collapsing those two into one effect compiles the plan as it was *before* the edit, and the drag
appears to take effect one gesture late. The first effect also must not return a cleanup: clearing
the request re-renders immediately, and a cleanup would cancel the very recompile it just
scheduled. Both of those were real bugs during the build.

### A bug this uncovered

A `move_to` compiles to exactly **one** waypoint — the place it arrives. The bar's start was being
read from that same waypoint, so `startTime` and `endTime` were the same instant and every move's
duration was **zero**. Two consequences: every move read `06:30 – 06:30` in the action list, and
dragging a move's edge divided by that zero and silently did nothing. A bar's times are now read
the same way its drawn span is — from the previous action finishing to this one arriving — and a
test asserts the two can never disagree.

## Guidance on demand

Every panel explained itself in permanent prose: a paragraph under each heading, a numbered list
under each title, a colour key and a caveat list per analysis tool. The instinct was right — the
operator is not a GIS specialist and nothing should be a guess — and the shape was wrong. A 360px
panel filled with explanation pushes its own controls below the fold, and an explanation you have
read twenty times is noise.

**No words were cut.** They moved into `HelpTip`, a question mark that opens a popover, closing on
Escape or a click elsewhere. `PanelIntro` keeps only its title visible; `ToolGuide` keeps its
trigger reading *How to use this* / *Hide guidance*. The scenario panels' inline notes — the task
list, the asset library, the waypoint table, route-from-a-drawn-line, the AI panel's "How this
works" — all moved behind the same control.

Three analysis tools now fit where one and a half did before.

**One thing stayed visible on purpose: `Legend`.** A colour key describes what is on the map *right
now*; hiding it would mean reading a shaded map from memory. Guidance is what you consult once, a
legend is what you read while working.

---

## Verification

Nothing about behaviour changed, and the suites prove it:

| Suite | Result |
|---|---|
| Frontend unit (vitest) | 187 / 187 |
| `e2e/geometry.mjs` | 25 / 25 |
| `e2e/measure.mjs` | 6 / 6 |
| `e2e/analysis.mjs` | 52 / 52 |
| `e2e/symbology.mjs` | 59 / 59 |
| `e2e/scenario.mjs` | 78 / 78 |
| `e2e/smoke.mjs` | WebGL, picking and render all pass |

### Three test coordinates had to move, and why that matters

The map is no longer the whole window — it is a grid cell, 970×794 in the test viewport instead of
1400×900. Three hard-coded click coordinates were therefore *outside the canvas*:

- `clickMap(page, 960, 820)` for "clicking empty space clears the selection" — the click never
  reached Cesium, so the selection was never cleared.
- a polygon with corners at y=820 and y=805 — drawn half outside the canvas, so it could not be
  picked.
- a polygon with corners at x=980 and x=970 — two corners never placed, so there was nothing to
  delete.

The behaviour was correct in all three cases; the tests' assumption about canvas size was not.
The empty-space click is now expressed as a **fraction** of the canvas via a new
`clickMapFraction()` helper, which means the same place on the map whatever the surrounding chrome
does. The two polygons were moved inside the canvas.

Worth remembering: an absolute pixel in a browser test encodes an assumption about layout. When
the layout is the thing being changed, those are the assertions that break first — and they break
by *silently missing the target*, which looks like a behaviour regression rather than a stale
fixture.
