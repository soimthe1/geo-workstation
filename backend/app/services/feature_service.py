from __future__ import annotations

import json
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.entities import Feature
from app.schemas.feature import FeatureCreate, FeatureUpdate


def _geometry_expression(geometry: dict):
    """Builds the INSERT/UPDATE expression for a GeoJSON geometry.

    ST_Force3D normalises 2D input up to the column's Z dimension, so callers may send either
    [lon, lat] or [lon, lat, height] without the database rejecting one of them.
    """
    return func.ST_Force3D(func.ST_SetSRID(func.ST_GeomFromGeoJSON(json.dumps(geometry)), 4326))


def _serialize(feature: Feature, db: Session) -> dict:
    geometry = db.scalar(select(func.ST_AsGeoJSON(feature.geometry)))
    return {
        "id": feature.id,
        "workspace_id": feature.workspace_id,
        "layer_id": feature.layer_id,
        "overlay_id": feature.overlay_id,
        "name": feature.name,
        "source": feature.source,
        "geometry": json.loads(geometry) if geometry else None,
        "properties": feature.properties or {},
        "style": feature.style or {},
        "timestamp": feature.timestamp,
        "valid_from": feature.valid_from,
        "valid_to": feature.valid_to,
        "temporal_type": feature.temporal_type,
        "created_at": feature.created_at,
        "updated_at": feature.updated_at,
    }


def create_feature(db: Session, payload: FeatureCreate) -> dict:
    data = payload.model_dump(exclude={"geometry"})
    feature = Feature(**data, geometry=_geometry_expression(payload.geometry.model_dump()))
    db.add(feature)
    db.commit()
    db.refresh(feature)
    return _serialize(feature, db)


def get_feature(db: Session, feature_id: str) -> dict | None:
    feature = db.get(Feature, feature_id)
    return _serialize(feature, db) if feature else None


def list_features(db: Session, workspace_id: str | None, bbox: tuple[float, float, float, float] | None, limit: int, offset: int) -> list[dict]:
    stmt = select(Feature)
    if workspace_id:
        stmt = stmt.where(Feature.workspace_id == workspace_id)
    if bbox:
        min_lon, min_lat, max_lon, max_lat = bbox
        envelope = func.ST_MakeEnvelope(min_lon, min_lat, max_lon, max_lat, 4326)
        stmt = stmt.where(func.ST_Intersects(Feature.geometry, envelope))
    rows = db.scalars(stmt.order_by(Feature.updated_at.desc()).offset(offset).limit(limit)).all()
    return [_serialize(row, db) for row in rows]


def update_feature(db: Session, feature_id: str, payload: FeatureUpdate) -> dict | None:
    feature = db.get(Feature, feature_id)
    if not feature:
        return None
    changes = payload.model_dump(exclude_unset=True, exclude={"geometry"})
    for key, value in changes.items():
        setattr(feature, key, value)
    if payload.geometry is not None:
        feature.geometry = _geometry_expression(payload.geometry.model_dump())
    db.commit()
    db.refresh(feature)
    return _serialize(feature, db)


def delete_feature(db: Session, feature_id: str) -> bool:
    feature = db.get(Feature, feature_id)
    if not feature:
        return False
    db.delete(feature)
    db.commit()
    return True
