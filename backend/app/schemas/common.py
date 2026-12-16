from __future__ import annotations

from datetime import datetime
from typing import Any
from pydantic import BaseModel, ConfigDict, Field, HttpUrl, field_validator


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class CameraState(BaseModel):
    longitude: float = 7.4474
    latitude: float = 46.9480
    altitude: float = 1500000
    heading: float = 0
    pitch: float = -45
    roll: float = 0
    scene_mode: str = "3D"


class MapSourceConfig(BaseModel):
    id: str
    name: str
    type: str
    url: str | None = None
    layer: str | None = None
    style: str | None = None
    tile_matrix_set_id: str | None = None
    format: str | None = None
    parameters: dict[str, Any] = Field(default_factory=dict)


class HealthResponse(BaseModel):
    status: str
    database: str
    map_mode: str
    llm_enabled: bool
    version: str = "0.1.0"
