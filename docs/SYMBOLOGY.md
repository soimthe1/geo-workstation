# Tactical symbology (MIL-STD-2525C)

The Symbology panel builds any 2525C symbol by choosing what a thing *is*, one level at a time,
and shows the resulting fifteen-character symbol identification code (SIDC) as it assembles.

## What a SIDC is

Fifteen characters, each position with a fixed meaning:

| Position | Meaning | Example |
|---|---|---|
| 1 | Coding scheme | `S` warfighting, `G` tactical graphics, `W` weather, `I` SIGINT, `O` stability ops, `E` emergency management |
| 2 | Standard identity (affiliation) | `F` friend, `H` hostile, `N` neutral, `U` unknown, `A` assumed friend, `S` suspect, … |
| 3 | Battle dimension | `G` ground, `A` air, `S` sea surface, `U` subsurface, `F` special operations, `P` space |
| 4 | Status | `P` present, `A` anticipated/planned |
| 5–10 | Function ID | what the thing actually is |
| 11 | HQ / task force / feint-dummy | `A` headquarters, `E` task force, `F` feint, … |
| 12 | Echelon (units) or mobility (equipment) | `F` battalion, `I` division, `MQ` tracked, … |
| 13–14 | Country code | `AE`, `US`, `--` |
| 15 | Order of battle | `G` ground, `A` air, `N` maritime, … |

Unused positions are dashes, never spaces, and the string is always exactly fifteen characters.
`SFGPUCI---AF---` is a friendly, present, ground infantry battalion headquarters.

## How the cascade works

A function ID narrows from left to right: the first character says what broad kind of thing it is,
the second narrows that, and so on. Ground → unit → combat → armour is literally `U`, then `C`,
then `A`.

The dropdowns are therefore **derived from the data**, not hand-written. Each level groups the
available function IDs on one more character. That means the panel is always exactly as complete
as the symbol set behind it, with no hand-maintained list that can drift out of step with the
standard.

Three consequences worth knowing:

- With the artwork package installed, every function it can draw appears in the cascade.
- Without it, only a small starter set of broad categories is offered.
- **The manual function-ID field always works.** Anything the dropdowns do not offer can be typed
  in directly, so no symbol is out of reach either way.

Entries that show a raw code rather than a name have no trusted plain-English label in this build.
The code is still correct; only the name is missing. A wrong label on a military symbol is worse
than no label, so nothing is guessed.

## Installing the artwork

Without artwork, symbols are drawn by the built-in vector renderer. The frame shape, fill colour,
status (solid or dashed), echelon marks, headquarters staff, task-force bracket and feint marker
are all drawn correctly — only the inner function icon is a lettered stand-in.

The real icons are NASA WorldWind's MIL-STD-2525C package,
[`milstd2525-symbols.zip`](https://worldwind.arc.nasa.gov/milstd2525c/rev1/milstd2525-symbols.zip)
(21 MB, SHA-256 `69c3c6456a4afc69be457785228755ceb1b9430fbd7e06e4c2d87c101df06079`). It is not
part of this repository or the published images; each installation fetches its own copy.

| How you run it | What to do |
|---|---|
| Quick start (`docker-compose.quickstart.yaml`) | Nothing. The image build fetches and checks the zip. Set `GW_SYMBOLOGY_URL=` (empty) to build without it. |
| Development (`dev.ps1`) | `.\scripts\dev.ps1 symbology`, then reload the browser. It downloads the zip into the repository root when it is not already there. |
| Air-gapped | Copy the zip into the repository root by hand, run `.\scripts\dev.ps1 symbology`, then build the images: the frontend image takes the unpacked `frontend/public/symbology/` as it is. |

`dev.ps1 symbology` expands the archive into `frontend/public/symbology/` and runs
`scripts/index_symbology.mjs`, which walks the extracted `icons/`, `fills/`, `frames/` and
`modifiers/` directories and writes `index.json`. The panel reads that index on load.

The index records each file's **path**, not just its name. The package nests its artwork —
`icons/war/`, `fills/tacsym/` — so an index of bare names produces URLs that 404, and the panel
then reports the package as installed while every symbol quietly falls back to the built-in
renderer. If you installed the package before this was fixed, re-run `.\scripts\dev.ps1 symbology`
to regenerate the index.

## How a symbol is composed

With a package installed, a symbol is a stack of the package's own 128×128 images, aligned with
each other:

| Layer | File name | Example |
|---|---|---|
| Fill | `-<affiliation><dimension>-<class>` | `-fg-u----------` |
| Frame | `-<affiliation><dimension><status><class>` | `-fgpu----------` |
| Icon | `<scheme><affiliation><dimension><status><function>` | `sfgpuci--------` |
| Modifier | positions 11–12 | `-f`, `mq` |

**Every image in the package is a pure white stencil.** The shape lives entirely in the alpha
channel; the colour is applied at draw time. That is how one set of artwork serves four
affiliations — and it means drawing the layers as they come stacks white on white on white and
produces a blank box. Each layer is therefore tinted before compositing: the fill takes the
affiliation colour, and the frame, icon and modifiers are drawn in black over it, which is how the
standard renders a filled symbol.

`<class>` is the first character of the function id for ground symbols — `u` unit, `e` equipment,
`i` installation — because those have different frame shapes. It is `-` for every other dimension.

Positions 11 and 12 are one field in the standard but several drawings on screen, and the package
does not ship every combination:

| Mark | Source | Placement |
|---|---|---|
| Echelon | `-a`…`-n` | above the frame |
| Task force (with echelon baked in) | `e-`, `ea`…`en` | above the frame |
| Feint / dummy | `f-` (height variants only) | above the frame |
| Mobility | `mo`…`my` | below the frame |
| Headquarters staff | **no artwork** — drawn as a line from the frame | bottom left |

Joining the two positions into one file name asked for keys like `af`, which match nothing — so
selecting a headquarters silently erased the echelon. They are resolved as separate layers instead,
and the headquarters staff is drawn because the package has no stamp for it.

Echelon marks are drawn above the frame and mobility marks below it. The package ships those marks
with no placement information, so the two offsets come from measuring the alpha bounds of the
ground-unit frame (the frame occupies rows 25–103 of the 128-pixel square).

Against a real installed package these masks resolve **every one of the 6,864 warfighting symbols**
for both fill and frame, and derive 98% of icon names on the first candidate with fallbacks
covering the rest. Tactical graphics, METOC and emergency-management symbols have no frame or fill
artwork, which is correct — those schemes are unframed by definition.

## Finding a symbol

The package ships codes and artwork but **no plain-English names**. There is therefore no way to
label ten thousand functions honestly, and a guessed label on a military symbol is worse than
none. Instead the panel offers two routes:

- the cascading dropdowns, labelled where the level is well known and showing the raw code where
  it is not;
- a search box that filters function ids and draws every match as a thumbnail, so the symbol is
  picked by recognising the picture.

Everything is offline. Nothing is downloaded at any point, and the archive is not committed to the
repository — it has to be placed there by hand, which is what an air-gapped install requires.

If the layout of your package differs, the indexer prints what it found and where; the loader keys
icons on characters 5–10 of each file name, so it does not care whether icons are stored once per
function or once per affiliation.

## Symbols in scenarios and animation

A scenario entity carries an optional `symbol` field holding a SIDC. When set:

- the backend puts the code into the CZML packet's `properties.sidc` — it does **not** render an
  image, because the renderer and the artwork both live in the browser;
- `ScenarioManager` composes the symbol on load and replaces the entity's billboard.

One implementation of symbology therefore serves both symbols placed by hand and symbols moving
along an animated route, and installing the artwork package improves both at once.

This is what makes a request like *"a battalion moves from A to B while a warship moves from B to
C"* produce a correctly-framed infantry battalion symbol tracking one route and a naval symbol
tracking the other.

## Where the code lives

| File | Responsibility |
|---|---|
| `frontend/src/milstd/sidc.ts` | The code itself: field tables, compose, parse, validate, describe |
| `frontend/src/milstd/hierarchy.ts` | Deriving the cascade from available function IDs |
| `frontend/src/milstd/SymbolRenderer.ts` | Built-in vector renderer — frames, echelons, decorations |
| `frontend/src/milstd/SymbolPackage.ts` | Loading and composing the installed artwork |
| `frontend/src/cesium/SymbolManager.ts` | Symbols placed on the globe |
| `frontend/src/components/panels/SymbologyPanel.tsx` | The panel |
| `scripts/index_symbology.mjs` | Writing the package index |

## Verification

- `frontend/src/__tests__/sidc.test.ts` — 29 tests covering composition, round-tripping,
  validation, frame selection, rendering and the cascade.
- `frontend/src/__tests__/symbolPackage.test.ts` — 18 tests checking the fill, frame, icon and
  modifier file names against names taken verbatim from a real installed package. This exists
  because the naming was originally guessed, and a wrong guess fails silently: the panel reports
  the package as installed and every symbol quietly falls back to the drawn frame.
- `frontend/e2e/symbology.mjs` — 42 tests driving the panel in a real browser against a stand-in
  package laid out the way the real one is. It writes real PNG stencils rather than placeholders
  and reads the composed pixels back, asserting that the result is not a white box, that the
  interior carries the affiliation colour and that the frame and icon are drawn in ink over it.
  Those assertions exist because a version shipped that composed the stencils untinted and drew
  every symbol as a blank white rectangle.
- `backend/tests/test_czml_generator.py` — the symbol code reaching the CZML packet.
