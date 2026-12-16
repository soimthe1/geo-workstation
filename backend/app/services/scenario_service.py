from __future__ import annotations

import json
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.entities import Scenario, ScenarioEntity, ScenarioVersion, ScenarioWaypoint
from app.schemas.scenario import ScenarioSchema
from app.services.czml_generator import generate_czml


def save_scenario(db: Session, schema: ScenarioSchema) -> dict:
    czml = generate_czml(schema)
    row = db.get(Scenario, schema.id) if schema.id else None
    if row is None:
        row = Scenario(
            workspace_id=schema.workspace_id,
            name=schema.name,
            description=schema.description,
            start_time=schema.start_time,
            end_time=schema.end_time,
            status=schema.status,
            metadata_json=schema.metadata,
            czml=czml,
        )
        db.add(row)
        db.flush()
    else:
        row.name = schema.name
        row.description = schema.description
        row.start_time = schema.start_time
        row.end_time = schema.end_time
        row.status = schema.status
        row.metadata_json = schema.metadata
        row.czml = czml
        row.entities.clear()
        db.flush()

    for entity in schema.entities:
        entity_row = ScenarioEntity(
            scenario_id=row.id,
            external_id=entity.id,
            name=entity.name,
            model_id=entity.model_id,
            symbol=entity.symbol,
            start_time=entity.start_time,
            orientation_mode=entity.orientation_mode,
            path_settings={**entity.path_settings, "model_url": entity.model_url},
        )
        db.add(entity_row)
        db.flush()
        for sequence, waypoint in enumerate(entity.waypoints):
            db.add(ScenarioWaypoint(
                entity_id=entity_row.id,
                sequence=sequence,
                longitude=waypoint.longitude,
                latitude=waypoint.latitude,
                altitude=waypoint.altitude,
                arrival_time=waypoint.arrival_time,
                departure_time=waypoint.departure_time,
                speed=waypoint.speed,
                metadata_json=waypoint.metadata,
            ))

    max_version = db.scalar(select(func.max(ScenarioVersion.version)).where(ScenarioVersion.scenario_id == row.id)) or 0
    db.add(ScenarioVersion(
        scenario_id=row.id,
        version=max_version + 1,
        schema_snapshot=schema.model_dump(mode="json"),
        czml_snapshot=czml,
    ))
    db.commit()
    db.refresh(row)
    return {"id": row.id, "scenario": {**schema.model_dump(mode="json"), "id": row.id}, "czml": czml}


def get_scenario(db: Session, scenario_id: str) -> dict | None:
    row = db.get(Scenario, scenario_id)
    if not row:
        return None
    entities = []
    for entity in row.entities:
        entities.append({
            "id": entity.external_id,
            "name": entity.name,
            "model_id": entity.model_id,
            "model_url": (entity.path_settings or {}).get("model_url"),
            "symbol": entity.symbol,
            "start_time": entity.start_time,
            "orientation_mode": entity.orientation_mode,
            "path_settings": entity.path_settings or {},
            "waypoints": [
                {
                    "longitude": wp.longitude, "latitude": wp.latitude, "altitude": wp.altitude,
                    "arrival_time": wp.arrival_time, "departure_time": wp.departure_time,
                    "speed": wp.speed, "metadata": wp.metadata_json or {},
                }
                for wp in entity.waypoints
            ],
        })
    scenario = {
        "id": row.id,
        "workspace_id": row.workspace_id,
        "name": row.name,
        "description": row.description,
        "start_time": row.start_time,
        "end_time": row.end_time,
        "entities": entities,
        "metadata": row.metadata_json or {},
        "status": row.status,
    }
    return {"scenario": scenario, "czml": row.czml or []}


def list_scenarios(db: Session, workspace_id: str | None = None) -> list[dict]:
    stmt = select(Scenario)
    if workspace_id:
        stmt = stmt.where(Scenario.workspace_id == workspace_id)
    rows = db.scalars(stmt.order_by(Scenario.updated_at.desc())).all()
    return [
        {"id": r.id, "workspace_id": r.workspace_id, "name": r.name, "start_time": r.start_time,
         "end_time": r.end_time, "status": r.status, "updated_at": r.updated_at}
        for r in rows
    ]


def delete_scenario(db: Session, scenario_id: str) -> bool:
    row = db.get(Scenario, scenario_id)
    if not row:
        return False
    db.delete(row)
    db.commit()
    return True
