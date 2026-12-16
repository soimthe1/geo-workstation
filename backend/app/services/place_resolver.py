"""Turns place names in a plan into coordinates, by looking them up rather than guessing.

`TaskPointSchema` has always allowed a name with no coordinate, and the compiler has always
refused to invent one — that refusal is why "Port of Basel" never silently ended up in the wrong
canton. What was missing was anything that could *answer* the question, so every named point came
back as a job for the operator.

With a local index installed there is now an answer, and this is the only place in the backend
that consults it on a scenario's behalf. Three properties are deliberate:

**It runs before the compiler, not inside it.** `compile_scenario` stays pure arithmetic with no
network in it, so it remains deterministic, instantly testable, and identical to what it was. This
step hands it a document in which the names are already coordinates.

**Nothing is silently substituted.** Every resolution produces an `info` diagnostic naming the
record it matched — its type, its administrative context, its position. A lookup is not a
guarantee: an index asked for "Matterhorn" will happily return a laundry of that name in
Bern. Showing the match is what lets an operator notice, which is worth more than a heuristic
that quietly prefers whichever hit looked more mountainous.

**Absence changes nothing.** With no geocoder configured this is a no-op, every name stays
unresolved, and the compiler reports it exactly as it does today.
"""

from __future__ import annotations

from app.core.config import Settings, get_settings
from app.schemas.geocode import GeocodePlace
from app.schemas.scenario import ScenarioSchema
from app.services import geocoder
from app.services.task_compiler import Diagnostic, task_points

#: Distinct names looked up for one scenario. A plan with more named points than this is either a
#: bulk import or a mistake, and either way the index should not be asked to absorb it.
MAX_LOOKUPS = 40

#: How close a runner-up's score has to be for the match to be called ambiguous.
#:
#: Scores from this index are not probabilities — a clear winner runs several times its rivals
#: (39.7 against 4.4 for "matterhorn"). A second place within two thirds of the leader is
#: therefore genuinely a coin toss, and the operator should be told which other places share the
#: name rather than discovering it when the plan runs.
AMBIGUOUS_RATIO = 0.66

#: Alternatives named in an ambiguity warning. Enough to recognise the right one, few enough to
#: read in a panel.
MAX_ALTERNATIVES = 3


def describe(place: GeocodePlace) -> str:
    """One line identifying exactly what was matched, for a diagnostic an operator reads."""
    parts = [place.name]
    if place.label:
        parts.append(f"({place.label})")
    line = " ".join(parts)
    if place.context:
        line = f"{line} — {place.context}"
    return f"{line} at {place.latitude:.4f}, {place.longitude:.4f}"


async def resolve_places(
    scenario: ScenarioSchema, settings: Settings | None = None,
) -> tuple[ScenarioSchema, list[Diagnostic]]:
    """Fills in coordinates for named task points. Returns the document and what to say about it.

    The scenario is copied rather than edited: the caller's object is the request payload, and a
    validator that mutates its input makes every later failure harder to read.
    """
    settings = settings or get_settings()

    # Gather first, look up once per distinct name. A patrol between four places named twice each
    # is four requests, not eight.
    wanted: dict[str, str] = {}
    for entity in scenario.entities:
        for task in entity.tasks:
            for point in task_points(task):
                if not point.resolved and point.place:
                    wanted.setdefault(point.place.casefold(), point.place)

    if not wanted:
        return scenario, []

    if not settings.geocoder_configured:
        # Silent on purpose. The compiler is about to report every unresolved name with a sentence
        # telling the operator what to do about it; repeating "there is no geocoder" once per
        # scenario on an installation that never had one is noise.
        return scenario, []

    notes: list[Diagnostic] = []
    found: dict[str, GeocodePlace] = {}
    alternatives: dict[str, list[GeocodePlace]] = {}
    unreachable: str | None = None

    for index, (key, original) in enumerate(wanted.items()):
        if index >= MAX_LOOKUPS:
            notes.append(Diagnostic(
                "scenario", 0, "warning", "too_many_places",
                f"This plan names more than {MAX_LOOKUPS} distinct places. The rest were not "
                f"looked up — place them on the map by hand, or split the plan.",
            ))
            break

        results, error = await geocoder.search(settings, original, limit=MAX_ALTERNATIVES + 1)
        if error:
            # Reported once, not once per name: an index that is down is down for all of them, and
            # ten copies of the same sentence buries the diagnostics that matter.
            unreachable = error
            break
        if not results:
            continue
        found[key] = results[0]
        alternatives[key] = results[1:]

    if unreachable:
        notes.append(Diagnostic("scenario", 0, "warning", "geocoder_unreachable", unreachable))

    resolved = scenario.model_copy(deep=True)

    for entity in resolved.entities:
        for task_index, task in enumerate(entity.tasks):
            for point in task_points(task):
                if point.resolved or not point.place:
                    continue
                place = found.get(point.place.casefold())
                if place is None:
                    continue

                point.longitude = place.longitude
                point.latitude = place.latitude

                notes.append(Diagnostic(
                    entity.name, task_index, "info", "place_resolved",
                    f"'{point.place}' → {describe(place)}. Looked up in the place index — check "
                    f"it is the one you meant.",
                ))

                near = [
                    other for other in alternatives.get(point.place.casefold(), [])
                    if place.score and other.score and other.score >= place.score * AMBIGUOUS_RATIO
                ][:MAX_ALTERNATIVES]
                if near:
                    listed = "; ".join(describe(other) for other in near)
                    notes.append(Diagnostic(
                        entity.name, task_index, "warning", "place_ambiguous",
                        f"'{point.place}' also matches {listed}. If one of those is the one you "
                        f"mean, click it on the map instead of naming it.",
                    ))

                if place.cross_script:
                    notes.append(Diagnostic(
                        entity.name, task_index, "warning", "place_cross_script",
                        f"'{point.place}' was matched across scripts — the index found an entry "
                        f"written in another alphabet. Worth confirming before the plan is used.",
                    ))

    return resolved, notes
