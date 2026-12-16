from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Union
from pydantic import BaseModel, Field, field_validator, model_validator


def as_utc(value: datetime | None) -> datetime | None:
    """Attaches UTC to a naive timestamp.

    Every time in a scenario is UTC by definition, but callers — an LLM writing
    "2026-08-11T08:00:00", a hand-edited file, an imported track — routinely omit the offset.
    Mixing naive and aware datetimes made the comparisons below raise TypeError, which surfaced
    as an unhelpful crash rather than a validation message, so they are normalised on the way in.
    """
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=timezone.utc)


class WaypointSchema(BaseModel):
    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-90, le=90)
    altitude: float = 0
    arrival_time: datetime
    departure_time: datetime | None = None
    speed: float | None = Field(default=None, ge=0)
    metadata: dict[str, Any] = Field(default_factory=dict)

    _utc = field_validator("arrival_time", "departure_time")(as_utc)

    @model_validator(mode="after")
    def departure_after_arrival(self):
        if self.departure_time and self.departure_time < self.arrival_time:
            raise ValueError("departure_time must be on or after arrival_time")
        return self


class TaskPointSchema(BaseModel):
    """Somewhere a task refers to: a coordinate, a place name, or both.

    A name with no coordinate is *unresolved*, not invalid. There is no geocoder in an air-gapped
    install, so the alternative to carrying the name forward is the model inventing a latitude —
    which is how "Port of Basel" ended up in the wrong canton. The compiler refuses to guess and
    reports the name back for a human to place once, after which it is known permanently.
    """

    longitude: float | None = Field(default=None, ge=-180, le=180)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    altitude: float = 0
    place: str | None = None

    @model_validator(mode="after")
    def coordinate_or_name(self):
        if self.longitude is None or self.latitude is None:
            if not self.place:
                raise ValueError("a point needs either coordinates or a place name")
        return self

    @property
    def resolved(self) -> bool:
        return self.longitude is not None and self.latitude is not None

    def describe(self) -> str:
        if self.place:
            return self.place
        return f"{self.latitude:.4f}, {self.longitude:.4f}"


class StartAtTask(BaseModel):
    """Where this entity begins. Every entity's first task, implicitly or explicitly."""

    type: Literal["start_at"] = "start_at"
    at: TaskPointSchema
    time: datetime | None = None
    _utc = field_validator("time")(as_utc)


class MoveToTask(BaseModel):
    """Go somewhere. Give an arrival time or a speed; the compiler derives the other."""

    type: Literal["move_to"] = "move_to"
    to: TaskPointSchema
    arrive_by: datetime | None = None
    speed_kph: float | None = Field(default=None, gt=0)
    _utc = field_validator("arrive_by")(as_utc)

    @model_validator(mode="after")
    def one_of_time_or_speed(self):
        if self.arrive_by is None and self.speed_kph is None:
            raise ValueError("a move needs either arrive_by or speed_kph")
        return self


class HoldTask(BaseModel):
    """Stay put for a while."""

    type: Literal["hold"] = "hold"
    minutes: float = Field(gt=0)


class OrbitTask(BaseModel):
    """Circle a point for a while — a UAV over a target, a ship on station."""

    type: Literal["orbit"] = "orbit"
    centre: TaskPointSchema
    radius_m: float = Field(gt=0, le=200_000)
    minutes: float = Field(gt=0)
    altitude: float | None = None
    clockwise: bool = True


class PatrolTask(BaseModel):
    """Shuttle between two or more points for a number of laps."""

    type: Literal["patrol"] = "patrol"
    between: list[TaskPointSchema] = Field(min_length=2)
    laps: int = Field(default=1, ge=1, le=50)
    speed_kph: float | None = Field(default=None, gt=0)
    minutes: float | None = Field(default=None, gt=0)

    @model_validator(mode="after")
    def one_of_time_or_speed(self):
        if self.minutes is None and self.speed_kph is None:
            raise ValueError("a patrol needs either minutes or speed_kph")
        return self


TaskSchema = Annotated[
    Union[StartAtTask, MoveToTask, HoldTask, OrbitTask, PatrolTask],
    Field(discriminator="type"),
]

TASK_TYPES = ("start_at", "move_to", "hold", "orbit", "patrol")


class ScenarioEntitySchema(BaseModel):
    """One thing that moves.

    An entity can be described two ways. `tasks` is what a person or a model authors — named
    intentions with parameters. `waypoints` is what the globe plays back. When tasks are present
    they are the source of truth and the waypoints are *compiled* from them by
    `app.services.task_compiler`; hand-authored entities carry waypoints alone and are untouched.

    The task layer exists because the waypoint layer is a bad thing to ask a language model for: a
    twelve-point orbit with timestamps is a page of arithmetic, every digit of which can be wrong
    and any one of which rejects the whole plan. `orbit(centre, 3 km, 20 min)` is three parameters
    and no arithmetic at all.
    """

    id: str
    name: str
    model_id: str | None = None
    model_url: str | None = None
    symbol: str | None = None
    start_time: datetime | None = None
    # Force structure. Not cosmetic: it gives a plan a side and a grouping to refer to — "the UAV
    # group", "Red Force" — and it is what a force tree is drawn from.
    side: Literal["blue", "red", "green", "neutral", "unknown"] = "blue"
    group: str | None = None
    asset_type: str | None = None
    tasks: list[TaskSchema] = Field(default_factory=list)
    waypoints: list[WaypointSchema] = Field(default_factory=list)
    orientation_mode: Literal["velocity", "fixed", "none"] = "velocity"
    path_settings: dict[str, Any] = Field(default_factory=lambda: {"show": True, "width": 3})

    _utc = field_validator("start_time")(as_utc)

    @field_validator("waypoints")
    @classmethod
    def ordered_waypoints(cls, points):
        arrivals = [p.arrival_time for p in points]
        if arrivals != sorted(arrivals):
            raise ValueError("waypoints must be ordered by arrival_time")
        return points

    @model_validator(mode="after")
    def has_something_to_do(self):
        if not self.tasks and not self.waypoints:
            raise ValueError(f"'{self.name}' has neither tasks nor waypoints, so it never moves")
        return self


class ScenarioSchema(BaseModel):
    id: str | None = None
    workspace_id: str | None = None
    name: str
    description: str | None = None
    start_time: datetime
    end_time: datetime
    entities: list[ScenarioEntitySchema] = Field(min_length=1)
    metadata: dict[str, Any] = Field(default_factory=dict)
    status: Literal["draft", "review", "approved"] = "draft"

    _utc = field_validator("start_time", "end_time")(as_utc)

    @model_validator(mode="after")
    def validate_times(self):
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        for entity in self.entities:
            for waypoint in entity.waypoints:
                if waypoint.arrival_time < self.start_time or waypoint.arrival_time > self.end_time:
                    raise ValueError(f"waypoint for {entity.name} is outside scenario time range")
        return self


class ScenarioParseRequest(BaseModel):
    prompt: str = Field(min_length=5, max_length=8000)
    workspace_id: str | None = None
    context: dict[str, Any] = Field(default_factory=dict)


class ScenarioResponse(BaseModel):
    scenario: ScenarioSchema
    czml: list[dict[str, Any]]
    # What the task compiler had to say — per task, with a severity. Carried on the response rather
    # than raised, so a plan with one bad task comes back reviewable instead of rejected.
    diagnostics: list[dict[str, Any]] = Field(default_factory=list)
