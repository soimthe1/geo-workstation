from __future__ import annotations

from datetime import datetime
from typing import Any
from pydantic import BaseModel, Field

from app.schemas.common import CameraState, ORMModel


class OverlayPayload(BaseModel):
    id: str | None = None
    name: str
    visible: bool = True
    sort_order: int = 0
    metadata: dict[str, Any] = Field(default_factory=dict)


class LayerPayload(BaseModel):
    id: str | None = None
    name: str
    layer_type: str
    overlay_id: str | None = None
    visible: bool = True
    opacity: float = Field(default=1.0, ge=0, le=1)
    sort_order: int = 0
    config: dict[str, Any] = Field(default_factory=dict)
    metadata: dict[str, Any] = Field(default_factory=dict)


class BookmarkPayload(BaseModel):
    id: str | None = None
    name: str
    longitude: float = Field(ge=-180, le=180)
    latitude: float = Field(ge=-90, le=90)
    altitude: float = 1000
    heading: float = 0
    pitch: float = -45
    roll: float = 0
    scene_mode: str = "3D"
    active_layers: list[str] = Field(default_factory=list)


class WorkspaceCreate(BaseModel):
    name: str
    description: str | None = None
    camera: CameraState = Field(default_factory=CameraState)
    settings: dict[str, Any] = Field(default_factory=dict)
    overlays: list[OverlayPayload] = Field(default_factory=list)
    layers: list[LayerPayload] = Field(default_factory=list)
    bookmarks: list[BookmarkPayload] = Field(default_factory=list)


class WorkspaceUpdate(WorkspaceCreate):
    pass


class WorkspaceSummary(ORMModel):
    id: str
    name: str
    description: str | None = None
    created_at: datetime
    updated_at: datetime


class WorkspaceDetail(WorkspaceSummary):
    camera: dict[str, Any]
    settings: dict[str, Any]
    overlays: list[dict[str, Any]] = Field(default_factory=list)
    layers: list[dict[str, Any]] = Field(default_factory=list)
    bookmarks: list[dict[str, Any]] = Field(default_factory=list)
    scenarios: list[dict[str, Any]] = Field(default_factory=list)
