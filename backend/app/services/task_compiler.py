"""Compiles authored tasks into the waypoints the globe plays back.

The point of this module is that *nothing here is a guess*. A task says what is intended — go
there, wait, circle this — and every coordinate and timestamp underneath it is derived by ordinary
arithmetic. A language model is asked only for the intention, which is a handful of parameters it
can get right; the page of numbers is produced here, where it is deterministic and testable.

It also means a failure has a location. "LLM output could not be validated" becomes "task 3 of
BRAVO: arrive_by is before the previous task finishes", which is a sentence an operator can act
on. Diagnostics are returned alongside the compiled scenario rather than raised, so five good
tasks are not thrown away by a sixth bad one.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta
from math import asin, atan2, cos, degrees, radians, sin, sqrt
from typing import Literal

from app.schemas.scenario import (
    HoldTask,
    MoveToTask,
    OrbitTask,
    PatrolTask,
    ScenarioEntitySchema,
    ScenarioSchema,
    StartAtTask,
    TaskPointSchema,
)

EARTH_RADIUS_M = 6_371_008.8

#: Points drawn per orbit lap. Enough that a circle reads as a circle at planning zoom without
#: filling the CZML with samples nobody can see.
ORBIT_SAMPLES = 24

Severity = Literal["error", "warning", "info"]


@dataclass
class Diagnostic:
    """One thing worth telling the operator about one task."""

    entity: str
    task_index: int
    severity: Severity
    code: str
    message: str

    def as_dict(self) -> dict:
        return {
            "entity": self.entity,
            "task_index": self.task_index,
            "severity": self.severity,
            "code": self.code,
            "message": self.message,
        }


@dataclass
class CompileResult:
    scenario: ScenarioSchema
    diagnostics: list[Diagnostic] = field(default_factory=list)

    @property
    def errors(self) -> list[Diagnostic]:
        return [d for d in self.diagnostics if d.severity == "error"]

    @property
    def ok(self) -> bool:
        return not self.errors

    def as_dict(self) -> list[dict]:
        return [d.as_dict() for d in self.diagnostics]


# --------------------------------------------------------------------------- geodesy


def distance_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Great-circle distance between two (longitude, latitude) pairs, in metres."""
    lon1, lat1 = a
    lon2, lat2 = b
    p1, p2 = radians(lat1), radians(lat2)
    dp = radians(lat2 - lat1)
    dl = radians(lon2 - lon1)
    h = sin(dp / 2) ** 2 + cos(p1) * cos(p2) * sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_M * atan2(sqrt(h), sqrt(1 - h))


def destination(origin: tuple[float, float], bearing_deg: float, range_m: float
                ) -> tuple[float, float]:
    """The point `range_m` from `origin` along `bearing_deg`, as (longitude, latitude)."""
    lon, lat = origin
    theta = radians(bearing_deg)
    delta = range_m / EARTH_RADIUS_M
    p1, l1 = radians(lat), radians(lon)
    p2 = asin(sin(p1) * cos(delta) + cos(p1) * sin(delta) * cos(theta))
    l2 = l1 + atan2(sin(theta) * sin(delta) * cos(p1), cos(delta) - sin(p1) * sin(p2))
    return (degrees(l2), degrees(p2))


def bearing_deg(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Initial bearing from a to b, in degrees clockwise from north."""
    lon1, lat1 = a
    lon2, lat2 = b
    p1, p2 = radians(lat1), radians(lat2)
    dl = radians(lon2 - lon1)
    y = sin(dl) * cos(p2)
    x = cos(p1) * sin(p2) - sin(p1) * cos(p2) * cos(dl)
    return (degrees(atan2(y, x)) + 360) % 360


# --------------------------------------------------------------------------- compilation


class _Cursor:
    """Where the entity is and what time it is, walking through its task list."""

    def __init__(self, time: datetime):
        self.position: tuple[float, float] | None = None
        self.altitude: float = 0.0
        self.time = time


def _point(point: TaskPointSchema) -> tuple[float, float]:
    return (float(point.longitude), float(point.latitude))


def _waypoint(position: tuple[float, float], altitude: float, arrival: datetime,
              source: str, task_index: int) -> dict:
    return {
        "longitude": position[0],
        "latitude": position[1],
        "altitude": altitude,
        "arrival_time": arrival,
        # Provenance, so the panel can show which legs came from which task and the operator can
        # tell an AI-authored leg from one they drew themselves.
        "metadata": {"task": task_index, "source": source},
    }


def compile_entity(entity: ScenarioEntitySchema, scenario_start: datetime,
                   ) -> tuple[list[dict], list[Diagnostic]]:
    """Turns one entity's tasks into waypoints. Returns them alongside anything worth saying."""
    notes: list[Diagnostic] = []
    waypoints: list[dict] = []

    def note(index: int, severity: Severity, code: str, message: str) -> None:
        notes.append(Diagnostic(entity.name, index, severity, code, message))

    unresolved = {
        point.place
        for index, task in enumerate(entity.tasks)
        for point in _points_of(task)
        if not point.resolved
    }
    if unresolved:
        for index, task in enumerate(entity.tasks):
            for point in _points_of(task):
                if not point.resolved:
                    note(index, "error", "unresolved_place",
                         f"'{point.place}' has no coordinates. Click it on the map once and it is "
                         f"known from then on — nothing here will guess a position for a name.")
        return [], notes

    cursor = _Cursor(entity.start_time or scenario_start)

    for index, task in enumerate(entity.tasks):
        if isinstance(task, StartAtTask):
            if task.time is not None:
                cursor.time = task.time
            cursor.position = _point(task.at)
            cursor.altitude = task.at.altitude
            waypoints.append(_waypoint(cursor.position, cursor.altitude, cursor.time,
                                       "start_at", index))
            continue

        if cursor.position is None:
            note(index, "error", "no_start",
                 "This is the first task, so it has to say where the entity starts. Add a start "
                 "point, or place the entity on the map first.")
            return [], notes

        if isinstance(task, MoveToTask):
            target = _point(task.to)
            metres = distance_m(cursor.position, target)

            if task.arrive_by is not None:
                seconds = (task.arrive_by - cursor.time).total_seconds()
                if seconds <= 0:
                    note(index, "error", "arrive_before_departure",
                         f"Arriving at {task.to.describe()} by "
                         f"{task.arrive_by:%H:%M} is not possible — the entity is not free until "
                         f"{cursor.time:%H:%M}.")
                    return [], notes
                arrival = task.arrive_by
            else:
                seconds = metres / (float(task.speed_kph) * 1000 / 3600)
                arrival = cursor.time + timedelta(seconds=seconds)

            # Reported rather than judged. The envelope for "is this speed plausible for a tank"
            # belongs with the asset type, not here — but the figure itself is arithmetic, and
            # seeing it is usually enough to catch a mistake.
            kph = (metres / 1000) / (seconds / 3600) if seconds > 0 else 0.0
            note(index, "info", "leg_speed",
                 f"{metres / 1000:.1f} km to {task.to.describe()} in "
                 f"{seconds / 60:.0f} min — {kph:.0f} km/h.")

            cursor.position = target
            cursor.altitude = task.to.altitude
            cursor.time = arrival
            waypoints.append(_waypoint(cursor.position, cursor.altitude, arrival, "move_to", index))
            continue

        if isinstance(task, HoldTask):
            if not waypoints:
                note(index, "error", "hold_without_position",
                     "Nothing to hold at yet — this entity has not been placed.")
                return [], notes
            # A hold is a departure time on the waypoint already there, which is exactly how the
            # CZML generator renders a pause: same position, two timestamps.
            cursor.time = cursor.time + timedelta(minutes=task.minutes)
            waypoints[-1]["departure_time"] = cursor.time
            note(index, "info", "hold",
                 f"Holding {task.minutes:.0f} min, moving again at {cursor.time:%H:%M}.")
            continue

        if isinstance(task, OrbitTask):
            centre = _point(task.centre)
            altitude = task.altitude if task.altitude is not None else cursor.altitude
            offset = bearing_deg(centre, cursor.position) if cursor.position != centre else 0.0

            gap = abs(distance_m(cursor.position, centre) - task.radius_m)
            if gap > task.radius_m:
                note(index, "warning", "orbit_entry_jump",
                     f"The entity is {gap / 1000:.1f} km off this orbit when it starts, so it "
                     f"jumps to it. Add a move to the orbit first if that matters.")

            step = 360 / ORBIT_SAMPLES * (1 if task.clockwise else -1)
            seconds_per_sample = task.minutes * 60 / ORBIT_SAMPLES
            for sample in range(ORBIT_SAMPLES + 1):
                position = destination(centre, offset + step * sample, task.radius_m)
                cursor.time = cursor.time + (timedelta(seconds=seconds_per_sample) if sample else
                                             timedelta(0))
                waypoints.append(_waypoint(position, altitude, cursor.time, "orbit", index))
            cursor.position = waypoints[-1]["longitude"], waypoints[-1]["latitude"]
            cursor.altitude = altitude

            circumference = 2 * 3.141592653589793 * task.radius_m
            note(index, "info", "orbit",
                 f"{task.minutes:.0f} min circling {task.centre.describe()} at "
                 f"{task.radius_m / 1000:.1f} km — "
                 f"{(circumference / 1000) / (task.minutes / 60):.0f} km/h.")
            continue

        if isinstance(task, PatrolTask):
            legs = [_point(p) for p in task.between]
            altitudes = [p.altitude for p in task.between]
            # There and back is one lap, so the run is the list forwards then backwards, minus the
            # duplicated turning points.
            circuit = legs + legs[-2::-1]
            circuit_altitudes = altitudes + altitudes[-2::-1]

            total_m = sum(distance_m(circuit[i - 1], circuit[i]) for i in range(1, len(circuit)))
            total_m *= task.laps
            if total_m <= 0:
                note(index, "error", "patrol_has_no_length",
                     "The patrol points are all in the same place, so there is nothing to walk.")
                return [], notes

            if task.minutes is not None:
                seconds_total = task.minutes * 60
            else:
                seconds_total = total_m / (float(task.speed_kph) * 1000 / 3600)

            for _ in range(task.laps):
                for i in range(1, len(circuit)):
                    leg_m = distance_m(circuit[i - 1], circuit[i])
                    cursor.time = cursor.time + timedelta(
                        seconds=seconds_total * (leg_m / total_m))
                    cursor.position = circuit[i]
                    cursor.altitude = circuit_altitudes[i]
                    waypoints.append(_waypoint(cursor.position, cursor.altitude, cursor.time,
                                               "patrol", index))

            note(index, "info", "patrol",
                 f"{task.laps} lap{'s' if task.laps != 1 else ''} over "
                 f"{total_m / 1000:.1f} km in {seconds_total / 60:.0f} min — "
                 f"{(total_m / 1000) / (seconds_total / 3600):.0f} km/h.")
            continue

        note(index, "error", "unknown_task", f"'{getattr(task, 'type', '?')}' is not a task type.")
        return [], notes

    if not waypoints:
        note(0, "error", "no_waypoints", "These tasks produced no movement.")

    return waypoints, notes


def _points_of(task) -> list[TaskPointSchema]:
    if isinstance(task, StartAtTask):
        return [task.at]
    if isinstance(task, MoveToTask):
        return [task.to]
    if isinstance(task, OrbitTask):
        return [task.centre]
    if isinstance(task, PatrolTask):
        return list(task.between)
    return []


def compile_scenario(scenario: ScenarioSchema) -> CompileResult:
    """Compiles every task-bearing entity in a scenario, leaving hand-authored ones alone.

    The scenario window is *widened* to cover the compiled plan rather than the plan being
    rejected for falling outside it. Being told "waypoint for BRAVO is outside scenario time
    range" when the fix is obvious and mechanical is the kind of failure that makes a tool feel
    hostile; the window is a consequence of the plan, not a constraint on it.
    """
    diagnostics: list[Diagnostic] = []
    entities: list[dict] = []
    latest = scenario.end_time
    earliest = scenario.start_time

    for entity in scenario.entities:
        payload = entity.model_dump()
        if entity.tasks:
            waypoints, notes = compile_entity(entity, scenario.start_time)
            diagnostics.extend(notes)
            if waypoints:
                payload["waypoints"] = waypoints
                stamps = [w["arrival_time"] for w in waypoints]
                stamps += [w["departure_time"] for w in waypoints if w.get("departure_time")]
                latest = max([latest, *stamps])
                earliest = min([earliest, *stamps])
            elif not entity.waypoints:
                # Compilation failed and there is nothing to fall back on. Keep the entity in the
                # document — the operator's tasks are still there to be fixed — but give it a
                # single stationary waypoint so the scenario as a whole still validates and the
                # rest of the plan can be reviewed.
                anchor = next((p for task in entity.tasks for p in _points_of(task)
                               if p.resolved), None)
                payload["waypoints"] = [_waypoint(
                    _point(anchor) if anchor else (0.0, 0.0),
                    anchor.altitude if anchor else 0.0,
                    scenario.start_time, "unresolved", 0)]
        entities.append(payload)

    document = scenario.model_dump()
    document["entities"] = entities
    document["start_time"] = earliest
    document["end_time"] = latest if latest > earliest else earliest + timedelta(minutes=1)

    if document["end_time"] != scenario.end_time:
        diagnostics.append(Diagnostic(
            scenario.name, 0, "info", "window_widened",
            f"The scenario now ends at {document['end_time']:%H:%M} to cover the whole plan."))

    return CompileResult(ScenarioSchema.model_validate(document), diagnostics)


#: Public name for "which points does this task refer to".
#:
#: `place_resolver` walks the same geography to look names up before compilation. A second
#: implementation of this would drift the first time a task type is added — the new task would
#: compile correctly and its place names would silently stop resolving.
task_points = _points_of
