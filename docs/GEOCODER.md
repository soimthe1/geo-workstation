# Place search

The workstation talks to a place-name index running on the installation's own network — an
OpenStreetMap extract, served by a Nominatim-compatible geocoder service. Nothing leaves the network, and
an installation without one keeps working exactly as it did before.

This document is the shortest path from "search does nothing" to "search works", followed by the
design decisions that are not obvious from the code.

---

## Turning it on

Edit `config/config.yaml` at the repository root:

```yaml
geocoder:
  url: "http://192.0.2.10:8080"
  country_codes: "ae,om"
  limit: 8
  timeout_seconds: 6
```

Restart the backend. That is the whole procedure.

To check it took effect, open `http://<host>:8000/api/geocode/status`. It reports whether the
index is configured, whether it answered, **which configuration files were actually read**, and
one real record so you can see the shape the index is returning.

That last part exists because with a base file and a production overlay, the commonest failure
is not a broken address — it is a correct address written in a file nothing reads.

### Where a setting can live

| Source | When to use it |
|---|---|
| `config/config.prod.yaml` | The production site's addresses. Read only when `APP_ENV` is `prod` (set by `docker-compose.prod.yaml`), and applied **as an overlay** — it repeats every key of `config.yaml` with the production value. |
| `config/config.yaml` | The committed base, with the documentation. |
| Built-in defaults | Everything unset. |

Geocoder settings are not secrets, so they never come from the environment or `.env`.

---

## What it is wired into

**The search box** (leading corner of the map, or <kbd>Ctrl</kbd>+<kbd>K</kbd>). One box for four
kinds of answer —
places, layers, bookmarks, and a coordinate typed in any of five notations. Suggestions appear as
you type; the request is debounced and a superseded one is cancelled outright.

**Identify and the Properties panel.** Any selected feature shows its position in the chosen
format, and "What is here" asks the index what is at it. With nothing selected, Identify can pick
a position on the globe and do the same — previously it could only report things that were
already features, so clicking open ground did nothing.

**Coordinate tools.** A reverse lookup beside the conversions.

**Scenario place names.** This is the one that compounds. `move_to "Matterhorn"` used to come
back as a question for the operator, because there was no geocoder and the compiler refuses to
guess. `app/services/place_resolver.py` now resolves names against the index *before* the plan is
compiled, and records what it matched as a diagnostic beside the compiler's own notes.

---

## Design decisions worth knowing

### Why the browser never calls the index directly

Two reasons, both of which have already cost this project a debugging session.

A `VITE_` variable is compiled into the JavaScript bundle at build time. Pointing the frontend at
the index that way would mean **rebuilding and redeploying the frontend every time the address
changes**. Read by the backend, it is configuration an operator edits and restarts.

And a page served from `:5173` calling `http://<index>:8080` is a cross-origin request. Same-origin
compares host strings literally — the exact rule that made the model catalogue report "0 models"
with no other symptom — so it would need CORS headers on a service nobody wants to reconfigure.
Proxied through `/api/geocode`, the browser only ever talks to its own origin.

### Why the endpoints answer 200 when the index is down

`/search` is called on every burst of typing. A control that throws an exception while someone is
mid-word produces a console full of noise, and in a component that does not catch it, an error
boundary — for a condition the operator can do nothing about and that will very likely have
resolved by the next keystroke. The failure belongs *under the search box*, in a sentence.

`/status` reports honestly, and is what anything testing availability should call.

### Why nothing is silently substituted in a plan

An index asked for "Matterhorn" will happily return a hotel, a laundry in Zermatt, and a
peak in California, in that order of confidence. There is no heuristic here that prefers
whichever result looks more mountainous, because a heuristic that is right nine times in ten is
exactly the thing that puts an entity in the wrong canton on the tenth.

Instead every resolution produces an `info` diagnostic naming the record in full — its type, its
administrative context, its position — and a `warning` when a runner-up scores comparably. An
operator reading the panel can see at a glance that a mountain resolved to an alpine hut, and fix
it by clicking the right place on the map.

### Why resolution happens before compilation, not inside it

`compile_scenario` stays pure arithmetic with no network in it: deterministic, instantly testable,
and identical to what it was. `resolve_places` hands it a document in which the names are already
coordinates. Diagnostics from both arrive in the same list, in the same shape, so the panel needs
no second notion of what a note about a plan looks like.

### The bounding box axis order

The index reports `boundingbox` as `[south, north, west, east]`, following Nominatim. Cesium's
`Rectangle.fromDegrees` takes `west, south, east, north`. Passing the array through unchanged is
not a crash — 8.54 is a legal latitude — so the only symptom is the camera flying to the wrong
part of the world with nothing logged anywhere.

It is reordered exactly once, in `app/services/geocoder.py`, and there is a test for it.

A record describing a single point has all four values equal. That is a rectangle of zero area,
which `zoomTo` accepts and then does nothing with, so it is reported as no extent and the client
flies to the point at an altitude chosen from the place's significance instead.

---

## When it is not installed

Every one of these is a normal state, not a fault, and none of them produces an error:

- The **search box** drops its Places section and searches layers, bookmarks and coordinates. It
  says so once, at the bottom, where it explains the shape of the dialog.
- **"What is here"** renders nothing at all, in every panel that offers it.
- **Scenario place names** come back unresolved with the same sentence they always did — "click it
  on the map once and it is known from then on".
- **Coordinate conversion, the grid overlay and range-and-bearing lines** are unaffected. None of
  them touches the index.

When it is installed but unreachable, the same controls stay usable and a muted line says the
index could not be reached. A plan gets one `geocoder_unreachable` warning, not one per name.

---

## Endpoints

```
GET /api/geocode/search?q=<text>&limit=<n>&country_codes=<codes>
GET /api/geocode/reverse?lat=<lat>&lon=<lon>&zoom=<0-18>
GET /api/geocode/status
```

All three answer `200` with `{results, query, detail, configured}`. `detail` is the explanation
when there is nothing to return; `configured: false` means the installation has no index.

Identical queries are answered from a 60-second in-process cache, because typeahead re-asks
constantly — every backspace re-sends a prefix that was just searched.
