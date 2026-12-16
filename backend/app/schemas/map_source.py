"""The contract for a map source.

Validation here is deliberately about *shape*, not about whether the server on the other end is
alive. A source pointing at a machine that is currently down is still a correct source, and
refusing to save it would mean an integrator could not configure an installation before the
network it runs on exists.

What it does check is that each kind carries the fields that kind cannot work without — a WMS with
no layer name produces a transparent tile and looks like a broken server rather than a missing
field, which is a far more expensive kind of wrong.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

#: Everything the frontend knows how to realise. `terrain` is the odd one — it is not an imagery
#: layer and only one can apply at a time — but it belongs here because from the operator's point
#: of view it is the same job: an address that makes the globe show something. `3dtiles` is a
#: tileset.json URL (the LoD1 buildings an imported bundle produces, or any internal 3D Tiles server).
SourceKind = Literal["wms", "wmts", "xyz", "tms", "arcgis", "geojson", "terrain", "3dtiles"]

#: Which `config` keys each kind cannot do without.
REQUIRED_CONFIG: dict[str, tuple[str, ...]] = {
    "wms": ("layers",),
    "wmts": ("layers",),
    "xyz": (),
    "tms": (),
    "arcgis": (),
    "geojson": (),
    "terrain": (),
    "3dtiles": (),
}


class MapSourceBase(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    kind: SourceKind
    url: str = Field(min_length=1)
    config: dict[str, Any] = Field(default_factory=dict)
    opacity: float = Field(default=1.0, ge=0, le=1)
    visible: bool = True
    enabled: bool = True
    sort_order: int = 0

    @model_validator(mode="after")
    def kind_has_what_it_needs(self):
        missing = [
            key for key in REQUIRED_CONFIG.get(self.kind, ())
            if not str(self.config.get(key, "")).strip()
        ]
        if missing:
            # Named explicitly, because "it did not work" for a WMS with no layer name is a
            # transparent tile — indistinguishable from a server that is up and has no data.
            raise ValueError(
                f"a {self.kind} source needs {', '.join(missing)} in its configuration"
            )

        if self.kind in {"xyz"} and "{z}" not in self.url:
            raise ValueError(
                "an XYZ template needs {z}, {x} and {y} placeholders, "
                "e.g. http://server/tiles/{z}/{x}/{y}.png"
            )
        return self


class MapSourceCreate(MapSourceBase):
    """What the client posts. The id is assigned by the server."""


class MapSourceUpdate(BaseModel):
    """A partial edit. Every field is optional so a slider can send one number.

    Validation of the kind/config pairing deliberately does *not* run here: an update that only
    moves the opacity should not be rejected because a source saved before a rule existed no
    longer satisfies it. The create path is where a source is proven.
    """

    name: str | None = Field(default=None, min_length=1, max_length=200)
    url: str | None = Field(default=None, min_length=1)
    config: dict[str, Any] | None = None
    opacity: float | None = Field(default=None, ge=0, le=1)
    visible: bool | None = None
    enabled: bool | None = None
    sort_order: int | None = None


class MapSourceRead(MapSourceBase):
    model_config = ConfigDict(from_attributes=True)

    id: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


class MapSourceOrder(BaseModel):
    """Ids in the order they should draw, bottom first."""

    ids: list[str] = Field(default_factory=list)
