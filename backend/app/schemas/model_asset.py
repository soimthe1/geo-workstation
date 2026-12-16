from __future__ import annotations

from typing import Any
from pydantic import BaseModel, Field
from app.schemas.common import ORMModel


class ModelAssetCreate(BaseModel):
    id: str
    name: str
    category: str
    description: str | None = None
    file_url: str
    thumbnail: str | None = None
    default_scale: float = Field(default=1.0, gt=0)
    bounding_radius: float | None = Field(default=None, gt=0)
    dimensions: dict[str, float] = Field(default_factory=dict)
    tags: list[str] = Field(default_factory=list)
    orientation_defaults: dict[str, float] = Field(default_factory=dict)
    favorite: bool = False


class ModelAssetResponse(ModelAssetCreate, ORMModel):
    pass
