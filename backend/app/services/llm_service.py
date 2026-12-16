from __future__ import annotations

import asyncio
import json
import re
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException

from app.core.config import get_settings
from app.services import ai_providers
from app.schemas.scenario import ScenarioParseRequest, ScenarioSchema

SYSTEM_PROMPT = """You are a scenario parser for a geospatial visualization workstation.

Return ONLY a JSON object. No prose, no explanation, no markdown fences, no reasoning.

Shape:
  name, description, start_time, end_time, status="draft", metadata, entities[]
  entity: id, name, model_id=null, model_url=null, symbol, start_time,
          orientation_mode="velocity", path_settings, waypoints[]
  waypoint: longitude, latitude, altitude, arrival_time, departure_time, speed, metadata

Hard rules, all of which are enforced by a validator that will reject your output:
1. Times are ISO-8601 with an explicit UTC offset, e.g. "2026-08-11T08:00:00Z".
2. end_time must be at or after the LAST time mentioned by ANY waypoint, including a
   departure_time. If something arrives at 08:40 and then holds for 15 minutes, its
   departure_time is 08:55 and end_time must therefore be 08:55 or later.
3. start_time must be at or before the FIRST arrival_time.
4. waypoints must be listed in ascending arrival_time order.
5. departure_time, when present, must be at or after that waypoint's arrival_time.
6. Every entity needs at least one waypoint, and the scenario needs at least one entity.
7. Coordinates are WGS84 decimal degrees; longitude first in prose, but the fields are named.
8. symbol, when set, is a 15-character MIL-STD-2525C code, e.g. "SFGPUCI---AF---".

USING THE CONTEXT

The user message ends with a JSON "Context:" object describing what is already on the operator's
map. Prefer it over anything you invent. It may contain:

  symbols[]  tactical symbols the operator has already placed, each with an id, a designation
             (the name they call it, such as "A" or "2 PARA"), a 15-character sidc, and a
             longitude and latitude.
  models[]   3D models available in this workspace, each with an id, name and category.
  places[]   known place names with coordinates.
  view       the centre of the operator's current map view.

Rules:

1. If the user refers to something by a designation that appears in symbols[], that IS the object.
   Start its route at that symbol's current longitude and latitude unless told otherwise, and copy
   its sidc into the entity's "symbol" field so it keeps its appearance. Put the symbol's id in
   the entity's metadata as "fromSymbol".
2. If the thing being described matches an entry in models[] — a car, a tank, a helicopter, a ship
   — set "model_id" to that model's id. Match on name and category, and prefer an exact word match
   over a loose one. If nothing matches, leave model_id null; do not invent an id.
3. If a place name appears in places[], use those coordinates exactly. They are authoritative.
4. Only if a place is in neither places[] nor the prompt do you not know where it is. Still produce
   a plan, but put "assumed": true and "assumedPlace": "<the name>" in that waypoint's metadata so
   the operator is warned the position is a guess.
5. Never invent an id of any kind. Ids either come from the context or are your own new
   entity ids such as "entity-1".

Never invent weapon targeting, firing, strike selection, or lethal engagement logic. This is
visualization and decision support only.

Example of a correct response for "a tank moves from 7.40,46.90 to 7.52,46.95 over 40 minutes
starting 08:00, then holds 15 minutes":
{"name":"Tank move","description":"...","start_time":"2026-08-11T08:00:00Z",
 "end_time":"2026-08-11T08:55:00Z","status":"draft","metadata":{},
 "entities":[{"id":"tank-1","name":"Tank","model_id":null,"model_url":null,
 "symbol":"SFGPUCA---E----","start_time":"2026-08-11T08:00:00Z","orientation_mode":"velocity",
 "path_settings":{"show":true,"width":3},"waypoints":[
   {"longitude":7.40,"latitude":46.90,"altitude":0,"arrival_time":"2026-08-11T08:00:00Z",
    "departure_time":"2026-08-11T08:00:00Z","speed":null,"metadata":{}},
   {"longitude":7.52,"latitude":46.95,"altitude":0,"arrival_time":"2026-08-11T08:40:00Z",
    "departure_time":"2026-08-11T08:55:00Z","speed":null,"metadata":{}}]}]}"""


_THINK_BLOCK = re.compile(r"<think>.*?</think>", re.DOTALL | re.IGNORECASE)
_FENCE = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL)


def extract_json(content: str) -> dict:
    """Pulls the JSON object out of whatever the model actually returned.

    Reasoning models emit a ``<think>`` block first, chat-tuned models like to wrap the answer in
    a markdown fence, and some prepend a sentence of commentary. None of that is the model being
    incapable — it is a formatting habit — so it is stripped rather than treated as a failure.
    """
    text = _THINK_BLOCK.sub("", content).strip()

    fenced = _FENCE.search(text)
    if fenced:
        text = fenced.group(1).strip()

    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass

    # Last resort: take the outermost braces. Handles a stray sentence either side of the object.
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        raise ValueError(f"no JSON object found in the model's reply: {text[:200]!r}")
    return json.loads(text[start:end + 1])


def _time(value) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def repair(parsed: dict) -> dict:
    """Corrects the things models reliably get wrong, before validation rejects the whole plan.

    None of this invents intent. It fixes bookkeeping the model was careless about — an
    ``end_time`` that stops before the last waypoint, waypoints listed out of order, a missing id —
    while leaving every position and time the model actually chose untouched. Without it a
    perfectly sensible plan is thrown away over one field, which is what "LLM output could not be
    validated" nearly always meant.
    """
    parsed.setdefault("status", "draft")
    parsed.setdefault("metadata", {})
    parsed.setdefault("name", "Scenario")

    entities = parsed.get("entities")
    if not isinstance(entities, list):
        entities = []
    parsed["entities"] = entities

    moments: list[datetime] = []

    for index, entity in enumerate(entities):
        if not isinstance(entity, dict):
            continue
        entity.setdefault("name", f"Entity {index + 1}")
        entity.setdefault("id", f"entity-{index + 1}")
        entity.setdefault("orientation_mode", "velocity")
        entity.setdefault("path_settings", {"show": True, "width": 3})

        waypoints = [w for w in entity.get("waypoints") or [] if isinstance(w, dict)]
        for waypoint in waypoints:
            waypoint.setdefault("altitude", 0)
            waypoint.setdefault("metadata", {})
            arrival = _time(waypoint.get("arrival_time"))
            departure = _time(waypoint.get("departure_time"))
            # A departure before its own arrival is a transcription slip, not a plan.
            if arrival and departure and departure < arrival:
                waypoint["departure_time"] = waypoint["arrival_time"]
                departure = arrival
            moments.extend(t for t in (arrival, departure) if t)

        # Ordering is a schema requirement and models frequently emit a hold out of sequence.
        waypoints.sort(key=lambda w: _time(w.get("arrival_time")) or datetime.min.replace(tzinfo=timezone.utc))
        entity["waypoints"] = waypoints

        entity_start = _time(entity.get("start_time"))
        if entity_start:
            moments.append(entity_start)

    if moments:
        first, last = min(moments), max(moments)
        start = _time(parsed.get("start_time"))
        end = _time(parsed.get("end_time"))
        # Widen the window to cover what the plan actually contains. This is the single most
        # common rejection: "then holds for 15 minutes" pushes the last departure past an
        # end_time the model computed from the travel leg alone.
        if start is None or start > first:
            parsed["start_time"] = first.isoformat()
        if end is None or end < last:
            parsed["end_time"] = last.isoformat()
        if _time(parsed["end_time"]) <= _time(parsed["start_time"]):
            parsed["end_time"] = (_time(parsed["start_time"]) + timedelta(minutes=1)).isoformat()

    return parsed


def resolve_context(parsed: dict, context: dict) -> dict:
    """Binds what the model referred to onto what the workspace actually contains.

    The model is given ids and told to use them, but a model that picks the wrong id — or invents
    one — would otherwise produce an entity pointing at nothing. So every id it returns is checked
    against the context here, the matching model URL is filled in from the catalogue rather than
    trusted from the model, and an unrecognised id is dropped instead of being rendered.
    """
    models = {str(m.get("id")): m for m in context.get("models", []) if isinstance(m, dict)}
    symbols = {str(s.get("id")): s for s in context.get("symbols", []) if isinstance(s, dict)}
    by_designation = {
        str(s.get("designation", "")).strip().lower(): s
        for s in symbols.values() if s.get("designation")
    }

    for entity in parsed.get("entities", []):
        if not isinstance(entity, dict):
            continue

        model_id = entity.get("model_id")
        if model_id is not None:
            asset = models.get(str(model_id))
            if asset:
                # The URL comes from the catalogue, never from the model's imagination.
                entity["model_url"] = asset.get("file_url")
            else:
                entity["model_id"] = None
                entity["model_url"] = None

        # An entity named after a placed symbol inherits that symbol's appearance, whether or not
        # the model remembered to copy the code across.
        metadata = entity.setdefault("metadata", {}) if isinstance(entity.get("metadata"), dict) else {}
        entity["metadata"] = metadata
        referenced = symbols.get(str(metadata.get("fromSymbol", "")))
        if not referenced:
            referenced = by_designation.get(str(entity.get("name", "")).strip().lower())
            if referenced:
                metadata["fromSymbol"] = referenced.get("id")
        if referenced and not entity.get("symbol"):
            entity["symbol"] = referenced.get("sidc")

    return parsed


def describe_validation_error(exc: Exception) -> str:
    """Turns a Pydantic failure into something an operator can act on."""
    errors = getattr(exc, "errors", None)
    if not callable(errors):
        return str(exc) or exc.__class__.__name__
    lines = []
    for error in errors()[:6]:
        where = " -> ".join(str(part) for part in error.get("loc", ())) or "scenario"
        lines.append(f"{where}: {error.get('msg', 'invalid')}")
    return "; ".join(lines) or str(exc)


def assumed_places(scenario: ScenarioSchema) -> list[str]:
    """Named places the model guessed at, so the operator can be warned rather than misled."""
    names = []
    for entity in scenario.entities:
        for waypoint in entity.waypoints:
            place = waypoint.metadata.get("assumedPlace")
            if waypoint.metadata.get("assumed") and place and place not in names:
                names.append(str(place))
    return names


def fallback_scenario(request: ScenarioParseRequest) -> ScenarioSchema:
    now = datetime.now(timezone.utc).replace(microsecond=0)
    start = now + timedelta(minutes=5)
    end = start + timedelta(hours=2)
    coords = request.context.get("defaultCoordinates", [7.4474, 46.9480])
    lon, lat = float(coords[0]), float(coords[1])
    return ScenarioSchema.model_validate({
        "workspace_id": request.workspace_id,
        "name": "Draft from description",
        "description": request.prompt,
        "start_time": start,
        "end_time": end,
        "status": "draft",
        "metadata": {"parser": "deterministic-fallback", "requiresHumanReview": True},
        "entities": [{
            "id": "object-alpha", "name": "Object Alpha", "symbol": "object",
            "start_time": start, "orientation_mode": "velocity", "path_settings": {"show": True, "width": 3},
            "waypoints": [
                {"longitude": lon, "latitude": lat, "altitude": 100, "arrival_time": start,
                 "departure_time": start, "metadata": {"assumed": True}},
                {"longitude": lon + 0.2, "latitude": lat + 0.12, "altitude": 150, "arrival_time": end,
                 "departure_time": end, "metadata": {"assumed": True}},
            ],
        }],
    })


async def parse_scenario(request: ScenarioParseRequest) -> ScenarioSchema:
    settings = get_settings()
    if not settings.llm_enabled:
        return fallback_scenario(request)

    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": request.prompt + "\nContext: " + json.dumps(request.context)},
    ]
    provider = settings.llm_provider
    try:
        # ai_providers is synchronous (standard library only), so it runs in a worker thread.
        # Temperature 0 on OpenAI-compatible servers; Ollama keeps the model's own default.
        content = await asyncio.to_thread(
            ai_providers.chat, messages, "default",
            json_mode=True, temperature=0 if provider == "openai" else None,
        )
        parsed = resolve_context(repair(extract_json(content)), request.context)
        parsed["workspace_id"] = request.workspace_id
        parsed.setdefault("metadata", {})["requiresHumanReview"] = True
        parsed["metadata"]["parser"] = provider
        scenario = ScenarioSchema.model_validate(parsed)
    except ai_providers.AIError as exc:
        raise HTTPException(502, f"Could not reach the LLM at {settings.llm_base_url}: {exc}") from exc
    except (KeyError, ValueError) as exc:
        raise HTTPException(
            422,
            "The model's plan did not fit the scenario schema. "
            f"{describe_validation_error(exc)}. "
            "Try restating the times explicitly, or use a coder-tuned model.",
        ) from exc

    guessed = assumed_places(scenario)
    if guessed:
        # There is no geocoder in this build, so a named place is the model's guess and has to be
        # flagged as one rather than quietly drawn as fact.
        scenario.metadata["assumedPlaces"] = guessed
    return scenario
