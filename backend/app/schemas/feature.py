from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from pydantic import BaseModel, Field, field_validator

GeometryType = Literal[
    "Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon"
]


class GeoJSONGeometry(BaseModel):
    type: GeometryType
    coordinates: Any


class FeatureCreate(BaseModel):
    workspace_id: str
    layer_id: str | None = None
    overlay_id: str | None = None
    name: str
    source: str = "user"
    geometry: GeoJSONGeometry
    properties: dict[str, Any] = Field(default_factory=dict)
    style: dict[str, Any] = Field(default_factory=dict)
    timestamp: datetime | None = None
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    temporal_type: str | None = None

    @field_validator("valid_to")
    @classmethod
    def validate_interval(cls, value, info):
        start = info.data.get("valid_from")
        if value and start and value < start:
            raise ValueError("valid_to must be on or after valid_from")
        return value


class FeatureUpdate(BaseModel):
    name: str | None = None
    layer_id: str | None = None
    overlay_id: str | None = None
    geometry: GeoJSONGeometry | None = None
    properties: dict[str, Any] | None = None
    style: dict[str, Any] | None = None
    timestamp: datetime | None = None
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    temporal_type: str | None = None


class FeatureResponse(BaseModel):
    id: str
    workspace_id: str
    layer_id: str | None
    overlay_id: str | None
    name: str
    source: str
    geometry: dict[str, Any]
    properties: dict[str, Any]
    style: dict[str, Any]
    timestamp: datetime | None = None
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    temporal_type: str | None = None
    created_at: datetime
    updated_at: datetime

class FeatureSnapshotItem(BaseModel):
    id: str | None = None
    name: str
    source: str
    geometry: GeoJSONGeometry
    properties: dict[str, Any] = Field(default_factory=dict)
    style: dict[str, Any] = Field(default_factory=dict)
    timestamp: datetime | None = None
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    temporal_type: str | None = None


class FeatureSnapshot(BaseModel):
    features: list[FeatureSnapshotItem] = Field(default_factory=list)
