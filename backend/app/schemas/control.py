from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class MapCommand(BaseModel):
    action: Literal[
        "flyTo", "addFeature", "removeFeature", "selectFeature", "setLayerVisibility",
        "placeModel", "loadScenario", "playScenario", "pauseScenario", "setSceneMode"
    ]
    payload: dict[str, Any] = Field(default_factory=dict)


class FlyToPayload(BaseModel):
    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-90, le=90)
    altitude: float = Field(default=10000, ge=0)
    heading: float = 0
    pitch: float = -45


class LayerVisibilityPayload(BaseModel):
    layer_id: str
    visible: bool


class PlaceModelPayload(BaseModel):
    model_id: str
    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-90, le=90)
    altitude: float = 0
    heading: float = 0
    pitch: float = 0
    roll: float = 0
    scale: float = Field(default=1.0, gt=0)
