from datetime import datetime, timedelta, timezone
import pytest
from pydantic import ValidationError
from app.schemas.scenario import ScenarioSchema


def test_rejects_reverse_time_range():
    now = datetime.now(timezone.utc)
    with pytest.raises(ValidationError):
        ScenarioSchema.model_validate({"name":"Bad","start_time":now,"end_time":now-timedelta(minutes=1),"entities":[{"id":"a","name":"A","waypoints":[{"longitude":0,"latitude":0,"arrival_time":now}],"orientation_mode":"velocity"}]})


def test_rejects_out_of_order_waypoints():
    now = datetime.now(timezone.utc)
    with pytest.raises(ValidationError):
        ScenarioSchema.model_validate({"name":"Bad","start_time":now,"end_time":now+timedelta(hours=2),"entities":[{"id":"a","name":"A","waypoints":[{"longitude":0,"latitude":0,"arrival_time":now+timedelta(hours=1)},{"longitude":1,"latitude":1,"arrival_time":now}],"orientation_mode":"velocity"}]})
