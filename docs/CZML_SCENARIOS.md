# CZML Scenario Architecture

```text
Natural language or visual editor
→ tasks (what is intended)
→ deterministic compile_scenario()  ── waypoints (where and when)
→ ScenarioSchema (Pydantic / TypeScript)
→ temporal and coordinate validation
→ deterministic `generate_czml()`
→ validated CZML packet array
→ Cesium CzmlDataSource
→ human review/edit/approval
```

## The task layer

An entity can be described two ways, and the difference matters more than it looks.

`waypoints` is a list of coordinates and timestamps — where something is and when. It is what the
globe plays back, and until recently it was also what the panel edited and what the language model
was asked to produce.

`tasks` is a list of named intentions with parameters: *start at here*, *move to there at 40 km/h*,
*hold fifteen minutes*, *orbit that at three kilometres for twenty minutes*, *patrol between these
two points for three laps*. `app.services.task_compiler` turns those into waypoints, and every
coordinate and timestamp underneath them is arithmetic performed there.

Five task types, each of which computes something real:

| Task | Parameters | Compiles to |
|---|---|---|
| `start_at` | point, optional time | one waypoint |
| `move_to` | point, and *either* `arrive_by` or `speed_kph` | one waypoint; the other of time/speed is derived |
| `hold` | minutes | a departure time on the waypoint already there |
| `orbit` | centre, radius, minutes, optional altitude, direction | 25 waypoints around a closed circle |
| `patrol` | two or more points, laps, and either minutes or speed | a waypoint per leg, out and back per lap |

### Why the inversion is worth it

**A language model can produce this and cannot reliably produce the other.** `orbit(centre, 3 km,
20 min)` is three parameters and no arithmetic. The equivalent waypoint list is twenty-five
coordinate triples with timestamps, every digit of which can be wrong, and — under the old
all-or-nothing validation — any one of which rejected the entire plan.

**Timings stop being asserted and start being derived.** "Arrive by 08:00" and "travel at 40 km/h"
are both just tasks; the compiler works out the other one and says what it came to. It used to be
the model's job to do that division, and it was not good at it.

**Failures acquire a location.** Diagnostics are returned per task with a severity, alongside the
compiled scenario rather than instead of it. So five good tasks compile while the sixth reports
*"task 3: arriving at Lausanne by 07:30 is not possible — the entity is not free until 08:10"*. The
previous behaviour was to reject the document and say `LLM output could not be validated`.

**The scenario window widens to fit the plan** rather than the plan being rejected for falling
outside it. `waypoint for BRAVO is outside scenario time range` was a refusal whose fix was obvious
and mechanical, which is the kind of thing that makes a tool feel hostile.

**A place name is never turned into a guessed coordinate.** A `TaskPointSchema` may carry a name
with no latitude. The compiler refuses to invent one and reports the name back to be placed once by
hand — a guessed position for a harbour name can land in the wrong canton, and asking is the only honest answer in an
air-gapped install with no geocoder.

**Every compiled waypoint records the task that produced it**, in `metadata.task` and
`metadata.source`, so the panel can show which leg came from which intention and an operator can
tell an AI-authored leg from one they drew.

### Compatibility

Entities carrying waypoints and no tasks pass through `compile_scenario()` untouched, byte for
byte. Hand-drawn routes, the route-from-a-drawn-line button and every previously saved scenario
therefore behave exactly as they did. Tasks are additive.

## Force structure

An entity now carries `side` (blue / red / green / neutral / unknown), a free-text `group` and an
`asset_type`. None of it is cosmetic: it is what lets a plan be organised into packages and groups,
what a force tree is drawn from, and what gives a model something to refer to when told about *"the
UAV group"*.

## Every mover, not the first one

The Scenario Studio panel used to read `scenario.entities[0]` and write to index 0. The schema, the
generator and the parser had always handled any number of movers — ask for two vehicles and two
vehicles animated — but only the first could be seen or edited, and there was no sign the second
existed. `EntityList` now lists every mover grouped by side and group, and every control in the
panel acts on the one selected there.

A freshly added mover has neither tasks nor waypoints, which the schema rightly refuses as
something that never moves. The panel excludes such movers from what it sends and merges them back
into the response, so adding a mover cannot break a validate of the ones already finished.

The LLM never manipulates Cesium and its raw JSON is never loaded directly. `ScenarioSchema`
includes scenario start/end, entities, ordered waypoints, arrival/departure time, model/symbol,
orientation mode and path settings. The generator creates the document/clock packet, sampled
cartographic positions, optional pauses, velocity orientation, models/billboards, labels and
trails.

The application is decision-support/simulation only. No autonomous targeting, firing, strike
selection or lethal decision logic belongs in this module.

## Who owns the clock

The application does, and this is not a detail — it was a defect.

Cesium's `Viewer` tracks whichever time-aware data source was added last and copies that source's
clock into `viewer.clock` whenever it changes. The copy includes the **multiplier**. The generator
suggests a multiplier in the document packet so that a long plan is watchable, so loading a
scenario silently set playback to sixty times real time while the transport bar's speed selector —
which had never been told — still read 1x. Choosing "2x" from that selector then made playback
thirty times *slower*. The reported symptom was "the speed control breaks the animation", and the
speed control was innocent.

The rules now:

- The viewer is constructed with `automaticallyTrackDataSourceClocks: false`, and
  `ScenarioManager.load()` clears `clockTrackedDataSource` as well. Nothing changes the clock
  except this application.
- The document packet's multiplier is a **suggestion**. `ScenarioManager` reads it once, snaps it
  to a speed the selector can display, writes it to the store and sets the clock from that one
  value. The number on screen is therefore always the number the clock is using.
- `suggested_multiplier()` scales with the length of the plan — about a minute of watching,
  whatever the scenario spans — rather than the fixed 60 it used to be, which raced through a
  five-minute move and still took eight minutes to play an eight-hour one.
- The speed list runs from 0.25x to 600x, and every value the loader can adopt is on it. Speeds
  are labelled by what a second of watching buys ("60x (1 min/s)"), because a bare "60x" beside a
  moving map does not tell a planner anything they can use.

`frontend/src/cesium/playbackSpeed.ts` holds the list, the labels and the snapping, so the
transport bar and the loader cannot drift apart.

## Height: on the ground, or genuinely above it

A waypoint altitude of zero is zero **on the WGS84 ellipsoid**, which is not the ground. In
Switzerland mean sea level sits roughly fifty metres above the ellipsoid, and the ground is
hundreds to thousands of metres above that. Rendered literally, every ground vehicle drove through the hills
instead of over them.

The generator therefore classifies each entity by its own waypoints:

| Entity | Height reference | Trail |
|---|---|---|
| Every waypoint at altitude 0 | `CLAMP_TO_GROUND` — altitude ignored, always on the terrain | none |
| Any waypoint above 0 | `NONE` — absolute height, as flown | drawn |

Clamping everything would be wrong in the other direction: an aircraft's altitude is a real
quantity and must not be reinterpreted as height above whatever happens to be underneath it.

The trail follows from that. A CZML `path` is drawn through the entity's own coordinates and has
no way to be draped on terrain, so a correctly-clamped vehicle would trail a line buried under the
ground it is walking over. Ground movers get no trail; the journey is shown by the separate
ground-clamped route polyline the generator already emits for every entity with more than one
waypoint. Aircraft keep the trail, where it reads correctly.

The symbol, the label and the model all take the same height reference, so the name cannot be left
floating underground while the symbol climbs the hill. `ScenarioManager.applySymbols()` preserves
whatever the packet decided when it swaps a tactical symbol in, and sets
`disableDepthTestDistance` so a clamped symbol is not swallowed by the ridge in front of it — which
otherwise reads as the unit vanishing mid-move.

## Verification

- `backend/tests/test_czml_generator.py` — the height rule in both directions, the trail rule, the
  suggested speed, the draped route.
- `backend/tests/test_task_compiler.py` — 25 tests: the geodesy against known separations, every
  task type's arithmetic, the refusals, and that hand-authored waypoints pass through untouched.
- `frontend/src/__tests__/tasks.test.ts` — 19 tests on reading a task back as a sentence and on
  what the panel does with diagnostics.
- `frontend/src/__tests__/playbackSpeed.test.ts` — the speed list, the snapping and the labels.
- `frontend/e2e/scenario.mjs` — playback in a real browser, driven with **CZML shaped exactly like
  the generator's output**, including the suggested multiplier and the height reference. The
  earlier fixture used a convenient multiplier of 1 and no height reference, and so passed
  cheerfully while the shipped application ran every scenario sixty times too fast and drove its
  vehicles underground. A fixture easier than production tests something other than production.
