from datetime import datetime, timedelta, timezone
import pytest
from pydantic import ValidationError
from app.schemas.feature import FeatureCreate


def test_feature_coordinate_shape_is_accepted_for_geojson_point():
    payload = FeatureCreate.model_validate({
        "workspace_id": "ws-1",
        "name": "Point A",
        "geometry": {"type": "Point", "coordinates": [7.45, 46.95, 12]},
        "properties": {"kind": "demo"},
    })
    assert payload.geometry.type == "Point"
    assert payload.properties["kind"] == "demo"


def test_feature_rejects_reverse_validity_interval():
    now = datetime.now(timezone.utc)
    with pytest.raises(ValidationError):
        FeatureCreate.model_validate({
            "workspace_id": "ws-1",
            "name": "Bad interval",
            "geometry": {"type": "Point", "coordinates": [0, 0]},
            "valid_from": now,
            "valid_to": now - timedelta(seconds=1),
        })
