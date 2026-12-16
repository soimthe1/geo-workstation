# AI scenarios: what works, what does not, and where this should go

Written after fixing the playback-speed and under-ground defects, in answer to three questions:
how do I put more than one thing in motion, can I keep adding to a scenario, and how far can this
actually be pushed.

The first half is an honest account of the current build. The second half is a proposal.

---

# Part 1 — What the build does today

## Multiple movers: supported everywhere except the panel

`ScenarioSchema` holds a list of entities. `generate_czml()` loops over that list and emits a
packet, a label, a symbol and a draped route for each one. The parser is asked for a list. Ask for
*"two vehicles leave Lucerne, one by the lake road and one inland"* and two vehicles will animate
on the globe, each with its own symbol and its own route.

**The Scenario Studio panel then shows you only the first one.** Look at
`ScenarioStudio.tsx`: `const entity = scenario.entities[0]`, and `patchEntity` writes to index 0
and preserves the rest. The waypoint table, the "Add on map" button, the row count badge and the
route-from-drawn-line button all operate on entity zero and nothing else. So the second vehicle
exists, moves, and is completely uneditable — and there is no visible sign it is there at all
except the second symbol crossing the map.

This is the single largest gap in the feature, and it is a UI gap, not an architectural one.
Everything underneath already handles N movers correctly.

## Adding to an existing scenario: not possible

`parseAi()` does `setScenario(result.scenario)` — it **replaces**. Type *"add a car which moves
from here to there"* on top of a finished two-vehicle plan and you get a scenario containing one
car and nothing else. The two vehicles are gone.

There is no way to say "and also", because the model is asked to author a whole scenario every
time and its answer overwrites the document. Everything else in the request — the incremental
workflow, building a plan up piece by piece — follows from removing that single assumption.

## The real limits

These are the ones that matter, in the order they will bite:

**1. There is no geocoder, so place names are guesses.** This is the hardest limit and the cause
of "Port Rashid resolved to the wrong place". Names are resolved against
`frontend/public/gazetteer.json`, which is nearly empty; anything not in it is the model recalling
a coordinate from training data. The result is flagged as assumed and a warning is raised, but a
warning is not a fix. In an air-gapped installation this cannot be solved by calling a service.

**2. The AI draws straight lines.** The terrain-aware router in Analysis → Routes follows the
ground, avoids slopes over a threshold, and produces a real trafficable path. The AI path cannot
reach it. A model asked to move a tank across a valley produces a two-point straight line through
the valley.

**3. Nothing checks whether the movement is physically possible.** Validation covers coordinate
ranges, chronological order and the scenario window. It does not check that a dismounted section
is not covering 40 km in twenty minutes. The plan validates and plays back at 900 km/h on foot.

**4. One prompt, one scenario, no conversation.** The model gets a single shot with no memory of
the last exchange and no way to be corrected. When it gets something wrong the only recourse is to
rewrite the whole prompt and lose everything else that was right.

**5. Failures are opaque.** "LLM output could not be validated" tells the operator nothing about
which of six waypoints was wrong or what to do about it. A repair pass and a plain-English error
describer exist, but the underlying problem is that the unit of work is *the entire scenario*, so
one bad field discards a good plan.

**6. Context is capped** at 40 symbols, 60 models, 150 places and 20 drawn lines, prioritising
named symbols and those nearest the camera. Beyond that the model is not told the object exists.

**7. Model choice matters more than it should.** Instruction-tuned coder models fill a fixed JSON
schema far more reliably than general chat models — which is why Qwen3-Coder worked where Qwen3
did not. A design that depends on a 30B model's JSON discipline is a design with a fragile floor.

---

# Part 2 — Proposal

## The one change everything else follows from

**Stop asking the model for a scenario. Ask it for an edit.**

Today: prompt → whole scenario → replaces the document.
Proposed: prompt → a short list of *operations* → applied to the document.

```
add_entity(name, symbol|model, from, to, start, speed|arrive_by)
add_waypoint(entity, at, arrive)
hold(entity, at, minutes)
retime(entity, start|arrive_by|speed)
reroute(entity, via[])
remove_entity(entity)
set_window(start, end)
```

That is the whole vocabulary. It is small enough that a 30B model fills it reliably, and small
enough to enumerate in a system prompt with an example each.

What this buys, all from one change:

- *"Add a car which moves from this to this"* is one `add_entity` against the existing document.
  **Incremental building works by construction**, not as a feature bolted on.
- *"Make BRAVO arrive half an hour earlier"* is one `retime`. Today it is a full re-author that
  risks losing everything else.
- A failed operation costs one operation. Five out of six apply; the sixth reports precisely what
  it could not do. No more discarding a good plan over one bad field.
- **Undo is free.** The operation log *is* the undo stack. Every step is reversible and
  inspectable, which is what turns "the AI did something to my plan" into "here is exactly what it
  did".
- The model's output shrinks from a document to a few dozen tokens, which is where small local
  models are strongest and where they hallucinate least.

## The foolproof layer: a gate between the model and the globe

Every operation passes a checker before it is applied, and the checker is ordinary deterministic
code. Four rules cover almost everything that currently goes wrong:

**Speed plausibility, by domain.** Derived from the symbol the operator already chose — the SIDC
says whether this is dismounted, wheeled, tracked, rotary-wing, fixed-wing or a surface vessel.
Each has a sane envelope. Outside it the operation is not rejected, it is *questioned*:

> BRAVO would have to average 340 km/h on foot to arrive by 08:00.
> [Arrive 11:40 instead]  [Keep it anyway]  [Cancel]

**Land and water.** A ground vehicle whose route crosses water, or a boat whose route crosses
land, is caught by sampling terrain height along the leg — which this application already does for
every terrain analysis. No new data, no network.

**Route realism.** Where the terrain router can find a path between two AI waypoints, use it.
The straight line becomes a trafficable route with no extra prompting, and the vehicle follows the
ground it would actually drive on.

**Unknown places become one click, not a guess.** This is the important one. When a name is not in
the gazetteer, the model must not invent a coordinate. Instead the operation comes back marked
*unresolved*, and the map asks:

> "Port Rashid" is not in your gazetteer. Click it on the map.

One click. The answer is written to the gazetteer permanently, and every future scenario in every
future session knows it. **The worst limitation in the product becomes a feature that fixes itself
with use** — after a fortnight of planning, the gazetteer is the operator's own verified place
list, which is worth more than any geocoder because it is theirs and it is checked.

## What the operator sees

Three changes to the panel, in order of value:

1. **An entity list, not entity zero.** Every mover as a row: symbol, name, waypoint count,
   average speed, any warnings. Click one to edit its waypoints. This alone unlocks multi-entity
   planning, which already works underneath.
2. **A command strip** above the timeline that accepts plain language continuously — *"add a
   recce det following BRAVO ten minutes behind"* — and shows the operations it intends before it
   applies them.
3. **A preview diff.** `+ CHARLIE (car), Al Quoz → Jebel Ali, 09:00–09:40, 46 km/h` with Apply and
   Discard. Nothing reaches the globe unseen.

## Where this should go for mission planners

The animation is the easy half. The value is what you can *ask* of a plan once it exists in time —
and this build already has the analysis engine to answer:

- **Time-space feasibility.** Can this force actually be where the plan says, at that time, over
  that ground? Answered from the terrain router and the speed envelopes, per leg, automatically.
- **Observation over time.** The viewshed, dead-ground and multi-observer tools are static today.
  Run them along a route, over the clock: *"BRAVO is visible from OP1 between 07:18 and 07:24, and
  in dead ground from 07:24 to 07:41."* That is a genuine planning product, and it is the union of
  two things already built.
- **Course-of-action comparison.** Two or three variants of the same plan, side by side, scored on
  exposure time, total distance, arrival spread and slowest leg. Planners choose between COAs; the
  tool should support the comparison, not just the drawing.
- **A synchronisation matrix.** Export the scenario as the time-phased table planners actually
  brief from — entity down the side, time across the top.
- **Rehearsal playback.** Full-screen, no panels, with bookmarks at decision points, for briefing
  a plan rather than building it. Deterministic frame-stepped video export belongs here too.

## Suggested order

Each step is useful on its own and none of it requires a new dependency.

| # | Step | Why first |
|---|---|---|
| 1 | Entity list in the panel | Unlocks multi-entity planning that already works underneath; smallest change, largest visible gain |
| 2 | Operations vocabulary + apply-to-document | The change everything else depends on; makes "add a car" work |
| 3 | Preview diff and undo | Makes the AI trustworthy — nothing lands unseen, everything reverses |
| 4 | Plausibility gate (speed, land/water) | Turns silent nonsense into an offered correction |
| 5 | Click-to-resolve gazetteer | Removes the single worst failure mode, permanently and offline |
| 6 | Route through the terrain router | Straight lines become trafficable ground |
| 7 | Observation-over-time analysis | The first thing here that no general-purpose tool does |

Steps 1–3 are the "just like butter" request. Steps 4–6 are "foolproof". Step 7 is where this
stops being a viewer and starts being a planning instrument.

---

# Part 3 — The target layout, and the abstraction it implies

A reference layout was proposed: an asset palette and a force tree down the left, the globe in the
centre, a multi-track Gantt timeline along the bottom, and a selected-entity inspector on the
right showing that entity's **actions** with editable parameters — plus Plan / Simulate / Analyze
modes, undo/redo and an event log.

It is the right shape, and it fits the operations model in Part 2 rather than replacing it. It also
supplies one abstraction Part 2 was missing, which turns out to be the important one.

## The missing abstraction: tasks, not waypoints

Today an entity **is** a list of latitudes, longitudes and timestamps. The panel edits that table
directly, and the model is asked to produce it.

In the reference layout an entity is a list of **named tasks with parameters** — `Takeoff
00:00–00:02`, `Fly to WP2 (Ingress) 00:02–00:10`, `Orbit Target Alpha at 15,000 ft for 20 min`,
`Hold`, `Return to base`. Coordinates and times still exist, but as the *compiled output* of those
tasks rather than the thing the operator maintains.

That inversion is worth more than the layout it comes with:

- **The model gets far easier work.** `orbit(UAV-01, "Target Alpha", 15000 ft, 20 min)` is a
  handful of tokens with three parameters and no arithmetic. A twelve-waypoint ellipse with
  timestamps is a page of numbers, every one of which can be wrong. Small local models are
  reliable at the first and unreliable at the second.
- **Timings become derivable rather than asserted.** `arrive_by 08:00` versus `at 40 km/h` are both
  tasks; the compiler works out the other one and reports when it is impossible. Today the model
  has to do that arithmetic itself, and when it gets it wrong the whole scenario is rejected.
- **The Gantt bar and the task are the same object.** Dragging a bar to retime it *is* the `retime`
  operation. The AI and the mouse write to one representation, which is the only way both can be
  trusted.
- **The task list is the operation log.** Undo, the event log, provenance ("this leg came from the
  model, that one from you") all fall out of it rather than being added.

So the vocabulary from Part 2 becomes a task type each — `move_to`, `orbit`, `hold`, `patrol`,
`takeoff`, `land`, `sensor_on/off` — and the AI's only job is emitting them.

## Assets as types: the plausibility gate, for free

The palette in the reference layout is not decoration. An asset entry — `F-16`, `Tank`, `UH-60`,
`Truck`, `Radar` — carries a speed envelope, an altitude band, a mobility class, a default SIDC and
a glTF model. Choosing "Tank" therefore *supplies* the 60 km/h ceiling, the tracked mobility
modifier, the ground frame and `tank.glb` in one act.

That is exactly the plausibility gate Part 2 proposed, but as a data model instead of a checker
bolted on afterwards. It also removes a class of AI error entirely: the model picks an asset from a
closed list rather than inventing speeds and model URLs. Both halves already exist here — the glTF
catalogue and the 2525 symbol set — so this is largely a join, not new data.

## What maps to what

| Reference layout | Here today |
|---|---|
| Asset palette | glTF catalogue + SIDC presets — exists, needs typing with envelopes |
| Force tree (Blue/Red, packages, groups) | New. `side` and `group` on the entity, plus a tree view |
| Multi-track Gantt | New, and it is what finally forces multi-entity editing |
| Actions list + parameters | New — the task model above |
| Routes, waypoint labels, orbits on the globe | Exists |
| Sensor cones / coverage fans | The viewshed and multi-observer tools exist; they need binding to the clock |
| Plan / Simulate / Analyze modes | Mostly re-arranging panels that exist |
| Undo / redo, event log | The operation log |
| Weather readout | No source in an air-gapped install. Leave it out |

## Two cautions worth stating plainly

**Do not draw capability that is not there.** A concept render can show an `Attack Target Alpha`
task with a red target box and a radar coverage fan; each of those implies an engagement model, a
sensor model and a detection calculation. Chrome that implies capability the build does not have
damages trust far more than a plainer interface does — a planner who finds one hollow control
starts doubting the ones that work. Ship a task only when it computes something.

**"Attack" specifically conflicts with this project's own boundary.** The architecture states this
is decision-support and simulation only, with no targeting or engagement logic. A timed task named
*Action on objective* or *On target* carries the planning meaning with none of that, and stays
inside the stated line. Worth deciding deliberately rather than inheriting a label from a mockup.

## Order

Unchanged in spirit from Part 2, re-cut against this layout. Each step is usable alone.

| # | Step | Result |
|---|---|---|
| 1 | `side` / `group` on the entity; entity list, then force tree | Multi-entity planning becomes visible and editable — it already works underneath |
| 2 | Task layer above waypoints, compiled by deterministic code | The abstraction everything else needs |
| 3 | Typed asset palette (envelope + SIDC + model) | Plausibility for free; AI picks from a closed list |
| 4 | Gantt timeline, drag to retime | Direct manipulation and the AI writing to one representation |
| 5 | AI emits tasks, previewed as a diff, applied to the document | "Add a car which moves from this to this", incrementally, with undo |
| 6 | Click-to-resolve gazetteer | Removes the worst failure mode, permanently and offline |
| 7 | Plan / Simulate / Analyze modes; observation-over-time | Becomes a planning instrument rather than a viewer |

Steps 1 and 2 are where the leverage is. Everything after them is additive; nothing before them is
wasted.
