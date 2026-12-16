"""Live relational/PostGIS integration coverage.

Run with TEST_DATABASE_URL pointing at a disposable PostGIS database, for example:
postgresql+psycopg://<user>:<password>@localhost:5432/geoworkstation_test
"""
import os
from datetime import datetime, timedelta, timezone
import pytest

pytestmark = pytest.mark.skipif(
    not os.getenv("TEST_DATABASE_URL"),
    reason="Set TEST_DATABASE_URL to a disposable PostGIS database for live CRUD/spatial integration tests",
)


def test_workspace_feature_scenario_model_crud_on_postgis():
    from sqlalchemy import create_engine, select, text
    from sqlalchemy.orm import Session
    from app.db.base import Base
    from app.models.entities import ModelAsset
    from app.schemas.feature import FeatureCreate, FeatureUpdate
    from app.schemas.scenario import ScenarioSchema
    from app.schemas.workspace import WorkspaceCreate, WorkspaceUpdate
    from app.services.feature_service import create_feature, delete_feature, get_feature, list_features, update_feature
    from app.services.scenario_service import delete_scenario, get_scenario, save_scenario
    from app.services.workspace_service import create_workspace, delete_workspace, get_workspace, update_workspace

    engine = create_engine(os.environ["TEST_DATABASE_URL"])
    with engine.begin() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis"))
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)

    with Session(engine) as db:
        ws = create_workspace(db, WorkspaceCreate.model_validate({
            "name": "Integration Workspace",
            "overlays": [{"id": "operational", "name": "Operational Layers"}],
            "layers": [{"id": "points", "name": "Points", "layer_type": "geojson", "overlay_id": "operational"}],
            "bookmarks": [{"id": "zurich", "name": "Zurich", "longitude": 8.5417, "latitude": 47.3769}],
        }))
        assert get_workspace(db, ws["id"])["name"] == "Integration Workspace"
        ws2 = update_workspace(db, ws["id"], WorkspaceUpdate.model_validate({
            "name": "Updated Workspace", "overlays": [], "layers": [], "bookmarks": []
        }))
        assert ws2["name"] == "Updated Workspace"

        feature = create_feature(db, FeatureCreate.model_validate({
            "workspace_id": ws["id"], "name": "Spatial Point",
            "geometry": {"type": "Point", "coordinates": [8.5417, 47.3769, 5]},
        }))
        assert feature["geometry"]["type"] == "Point"
        assert len(list_features(db, ws["id"], (8.0, 47.0, 9.0, 47.5), 100, 0)) == 1
        updated = update_feature(db, feature["id"], FeatureUpdate(name="Renamed Point"))
        assert updated["name"] == "Renamed Point"
        assert get_feature(db, feature["id"])["id"] == feature["id"]

        model = ModelAsset(
            id="integration-model", name="Local GLB", category="test",
            file_url="/models/Box.glb", default_scale=1.0,
            dimensions={}, tags=["test"], orientation_defaults={},
        )
        db.add(model); db.commit()
        assert db.scalar(select(ModelAsset).where(ModelAsset.id == "integration-model")).file_url.endswith(".glb")

        start = datetime.now(timezone.utc).replace(microsecond=0)
        scenario = ScenarioSchema.model_validate({
            "workspace_id": ws["id"], "name": "Integration Scenario",
            "start_time": start, "end_time": start + timedelta(hours=1),
            "entities": [{"id": "obj", "name": "Object", "waypoints": [
                {"longitude": 8.0, "latitude": 46.0, "arrival_time": start},
                {"longitude": 8.1, "latitude": 46.1, "arrival_time": start + timedelta(hours=1)},
            ]}],
        })
        saved = save_scenario(db, scenario)
        assert get_scenario(db, saved["id"])["scenario"]["entities"][0]["waypoints"]
        assert delete_scenario(db, saved["id"])
        assert delete_feature(db, feature["id"])
        db.delete(model); db.commit()
        assert delete_workspace(db, ws["id"])

    Base.metadata.drop_all(engine)
