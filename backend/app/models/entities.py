from __future__ import annotations

import uuid
from datetime import datetime

from geoalchemy2 import Geometry
from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import JSON

from app.db.base import Base


def uuid_str() -> str:
    return str(uuid.uuid4())


def json_type():
    return JSON().with_variant(JSONB(), "postgresql")


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=datetime.utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=datetime.utcnow, onupdate=datetime.utcnow
    )


class User(Base, TimestampMixin):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    username: Mapped[str] = mapped_column(String(120), unique=True, index=True)
    display_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class Workspace(Base, TimestampMixin):
    __tablename__ = "workspaces"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(200), index=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    owner_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    camera: Mapped[dict] = mapped_column(json_type(), default=dict)
    settings: Mapped[dict] = mapped_column(json_type(), default=dict)
    overlays = relationship("Overlay", cascade="all, delete-orphan", back_populates="workspace")
    layers = relationship("Layer", cascade="all, delete-orphan", back_populates="workspace")
    bookmarks = relationship("Bookmark", cascade="all, delete-orphan", back_populates="workspace")
    scenarios = relationship("Scenario", cascade="all, delete-orphan", back_populates="workspace")


class Overlay(Base, TimestampMixin):
    __tablename__ = "overlays"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    visible: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    metadata_json: Mapped[dict] = mapped_column("metadata", json_type(), default=dict)
    workspace = relationship("Workspace", back_populates="overlays")
    features = relationship("Feature", cascade="all, delete-orphan", back_populates="overlay")


class DataSource(Base, TimestampMixin):
    __tablename__ = "data_sources"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(200))
    source_type: Mapped[str] = mapped_column(String(50), index=True)
    url: Mapped[str | None] = mapped_column(Text, nullable=True)
    config: Mapped[dict] = mapped_column(json_type(), default=dict)


class Layer(Base, TimestampMixin):
    __tablename__ = "layers"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    data_source_id: Mapped[str | None] = mapped_column(ForeignKey("data_sources.id"), nullable=True)
    overlay_id: Mapped[str | None] = mapped_column(ForeignKey("overlays.id"), nullable=True)
    name: Mapped[str] = mapped_column(String(200))
    layer_type: Mapped[str] = mapped_column(String(50), index=True)
    visible: Mapped[bool] = mapped_column(Boolean, default=True)
    opacity: Mapped[float] = mapped_column(Float, default=1.0)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    config: Mapped[dict] = mapped_column(json_type(), default=dict)
    metadata_json: Mapped[dict] = mapped_column("metadata", json_type(), default=dict)
    workspace = relationship("Workspace", back_populates="layers")
    features = relationship("Feature", cascade="all, delete-orphan", back_populates="layer")


class Style(Base, TimestampMixin):
    __tablename__ = "styles"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(200))
    style_type: Mapped[str] = mapped_column(String(50))
    definition: Mapped[dict] = mapped_column(json_type(), default=dict)


class Feature(Base, TimestampMixin):
    __tablename__ = "features"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    layer_id: Mapped[str | None] = mapped_column(ForeignKey("layers.id", ondelete="CASCADE"), nullable=True)
    overlay_id: Mapped[str | None] = mapped_column(ForeignKey("overlays.id", ondelete="SET NULL"), nullable=True)
    style_id: Mapped[str | None] = mapped_column(ForeignKey("styles.id"), nullable=True)
    name: Mapped[str] = mapped_column(String(200), index=True)
    source: Mapped[str] = mapped_column(String(100), default="user")
    # Stored as 3D. The workstation serialises every drawing and model placement as
    # [longitude, latitude, height], and a 2D column rejects those outright with
    # "Geometry has Z dimension but column does not" — which failed every workspace save that
    # contained a drawing or a placed model. Writes go through feature_service._geometry_expression,
    # which forces Z so plain 2D input is accepted too. The spatial index remains 2D, which is
    # what the bounding-box queries use.
    geometry = mapped_column(Geometry(geometry_type="GEOMETRYZ", srid=4326, dimension=3, spatial_index=True))
    properties: Mapped[dict] = mapped_column(json_type(), default=dict)
    style: Mapped[dict] = mapped_column(json_type(), default=dict)
    timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    valid_from: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    valid_to: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True, index=True)
    temporal_type: Mapped[str | None] = mapped_column(String(30), nullable=True)
    layer = relationship("Layer", back_populates="features")
    overlay = relationship("Overlay", back_populates="features")


class Bookmark(Base, TimestampMixin):
    __tablename__ = "bookmarks"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    longitude: Mapped[float] = mapped_column(Float)
    latitude: Mapped[float] = mapped_column(Float)
    altitude: Mapped[float] = mapped_column(Float, default=1000)
    heading: Mapped[float] = mapped_column(Float, default=0)
    pitch: Mapped[float] = mapped_column(Float, default=-45)
    roll: Mapped[float] = mapped_column(Float, default=0)
    scene_mode: Mapped[str] = mapped_column(String(20), default="3D")
    active_layers: Mapped[list] = mapped_column(json_type(), default=list)
    workspace = relationship("Workspace", back_populates="bookmarks")


class ModelAsset(Base, TimestampMixin):
    __tablename__ = "model_assets"
    id: Mapped[str] = mapped_column(String(100), primary_key=True)
    name: Mapped[str] = mapped_column(String(200), index=True)
    category: Mapped[str] = mapped_column(String(100), index=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    file_url: Mapped[str] = mapped_column(Text)
    thumbnail: Mapped[str | None] = mapped_column(Text, nullable=True)
    default_scale: Mapped[float] = mapped_column(Float, default=1.0)
    bounding_radius: Mapped[float | None] = mapped_column(Float, nullable=True)
    dimensions: Mapped[dict] = mapped_column(json_type(), default=dict)
    tags: Mapped[list] = mapped_column(json_type(), default=list)
    orientation_defaults: Mapped[dict] = mapped_column(json_type(), default=dict)
    favorite: Mapped[bool] = mapped_column(Boolean, default=False)


class Scenario(Base, TimestampMixin):
    __tablename__ = "scenarios"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    start_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(30), default="draft")
    metadata_json: Mapped[dict] = mapped_column("metadata", json_type(), default=dict)
    czml: Mapped[list] = mapped_column(json_type(), default=list)
    workspace = relationship("Workspace", back_populates="scenarios")
    entities = relationship("ScenarioEntity", cascade="all, delete-orphan", back_populates="scenario")
    versions = relationship("ScenarioVersion", cascade="all, delete-orphan", back_populates="scenario")


class ScenarioEntity(Base, TimestampMixin):
    __tablename__ = "scenario_entities"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    scenario_id: Mapped[str] = mapped_column(ForeignKey("scenarios.id", ondelete="CASCADE"), index=True)
    external_id: Mapped[str] = mapped_column(String(100))
    name: Mapped[str] = mapped_column(String(200))
    model_id: Mapped[str | None] = mapped_column(ForeignKey("model_assets.id"), nullable=True)
    symbol: Mapped[str | None] = mapped_column(String(100), nullable=True)
    start_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    orientation_mode: Mapped[str] = mapped_column(String(30), default="velocity")
    path_settings: Mapped[dict] = mapped_column(json_type(), default=dict)
    scenario = relationship("Scenario", back_populates="entities")
    waypoints = relationship(
        "ScenarioWaypoint", cascade="all, delete-orphan", back_populates="entity", order_by="ScenarioWaypoint.sequence"
    )
    __table_args__ = (UniqueConstraint("scenario_id", "external_id", name="uq_scenario_external_entity"),)


class ScenarioWaypoint(Base, TimestampMixin):
    __tablename__ = "scenario_waypoints"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    entity_id: Mapped[str] = mapped_column(ForeignKey("scenario_entities.id", ondelete="CASCADE"), index=True)
    sequence: Mapped[int] = mapped_column(Integer)
    longitude: Mapped[float] = mapped_column(Float)
    latitude: Mapped[float] = mapped_column(Float)
    altitude: Mapped[float] = mapped_column(Float, default=0)
    arrival_time: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    departure_time: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    speed: Mapped[float | None] = mapped_column(Float, nullable=True)
    metadata_json: Mapped[dict] = mapped_column("metadata", json_type(), default=dict)
    entity = relationship("ScenarioEntity", back_populates="waypoints")


class ScenarioVersion(Base, TimestampMixin):
    __tablename__ = "scenario_versions"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    scenario_id: Mapped[str] = mapped_column(ForeignKey("scenarios.id", ondelete="CASCADE"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    schema_snapshot: Mapped[dict] = mapped_column(json_type(), default=dict)
    czml_snapshot: Mapped[list] = mapped_column(json_type(), default=list)
    scenario = relationship("Scenario", back_populates="versions")


class WorkspaceSetting(Base, TimestampMixin):
    __tablename__ = "workspace_settings"
    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    workspace_id: Mapped[str] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True)
    key: Mapped[str] = mapped_column(String(100))
    value: Mapped[dict] = mapped_column(json_type(), default=dict)
    __table_args__ = (UniqueConstraint("workspace_id", "key", name="uq_workspace_setting"),)


class MapSource(Base, TimestampMixin):
    """A map source the installation always has.

    Distinct from a `Layer`, which belongs to one workspace and is saved when somebody presses
    Save. A map source is a property of the *installation*: the tile server on this network, the
    WMS the GIS cell publishes, the terrain the site was flown with. Everyone who opens the
    workstation needs the same ones, and they have to be there before any workspace is loaded —
    in an air-gapped install they are the only reason there is a map at all.

    That is why this is its own table rather than a row in some default workspace. A workspace can
    be deleted, renamed, or replaced by an operator experimenting; the list of things that make the
    globe show ground cannot depend on that.
    """

    __tablename__ = "map_sources"

    id: Mapped[str] = mapped_column(String(80), primary_key=True, default=uuid_str)
    name: Mapped[str] = mapped_column(String(200))
    #: wms | wmts | xyz | tms | arcgis | geojson | terrain | 3dtiles
    kind: Mapped[str] = mapped_column(String(40), index=True)
    url: Mapped[str] = mapped_column(Text)
    #: Whatever that kind needs: WMS layer names, a WMTS matrix set, a GeoJSON style. Kept as a
    #: blob rather than as columns because every kind wants different fields, and a column per
    #: field would be mostly nulls.
    config: Mapped[dict] = mapped_column(json_type(), default=dict)
    opacity: Mapped[float] = mapped_column(Float, default=1.0)
    visible: Mapped[bool] = mapped_column(Boolean, default=True)
    #: Off without being deleted — for a server that is down, or a source kept for later.
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
