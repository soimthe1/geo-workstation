"""The parts of LLM handling that decide whether a sensible plan is kept or thrown away."""
from datetime import datetime, timezone

import pytest

from app.schemas.scenario import ScenarioSchema
from app.services.llm_service import (
    describe_validation_error, extract_json, repair, assumed_places,
)


def base(**overrides):
    scenario = {
        "name": "Tank move",
        "start_time": "2026-08-11T08:00:00Z",
        "end_time": "2026-08-11T08:40:00Z",
        "entities": [{
            "id": "tank-1", "name": "Tank",
            "waypoints": [
                {"longitude": 7.40, "latitude": 46.90, "arrival_time": "2026-08-11T08:00:00Z"},
                {"longitude": 7.52, "latitude": 46.95, "arrival_time": "2026-08-11T08:40:00Z",
                 "departure_time": "2026-08-11T08:55:00Z"},
            ],
        }],
    }
    scenario.update(overrides)
    return scenario


# ---------------------------------------------------------------- extracting the JSON

def test_plain_json_is_read():
    assert extract_json('{"a": 1}') == {"a": 1}


def test_a_reasoning_block_is_stripped():
    # This is why a "thinking" model appeared to fail: the JSON was fine, the preamble was not.
    content = "<think>The user wants a tank.\nLet me plan.</think>\n{\"a\": 1}"
    assert extract_json(content) == {"a": 1}


def test_a_markdown_fence_is_stripped():
    assert extract_json('Here you go:\n```json\n{"a": 1}\n```\n') == {"a": 1}


def test_surrounding_commentary_is_ignored():
    assert extract_json('Sure! {"a": 1} Let me know if you need changes.') == {"a": 1}


def test_a_reply_with_no_object_is_an_error():
    with pytest.raises(ValueError, match="no JSON object"):
        extract_json("I cannot help with that.")


# ---------------------------------------------------------------- repairing the plan

def test_end_time_is_widened_to_cover_a_hold():
    # The single most common rejection: "then holds for 15 minutes" pushes the last departure
    # past an end_time the model computed from the travel leg alone.
    fixed = repair(base())
    assert fixed["end_time"].startswith("2026-08-11T08:55")
    ScenarioSchema.model_validate(fixed)


def test_start_time_is_widened_backwards_when_a_waypoint_precedes_it():
    fixed = repair(base(start_time="2026-08-11T08:30:00Z"))
    assert fixed["start_time"].startswith("2026-08-11T08:00")
    ScenarioSchema.model_validate(fixed)


def test_waypoints_are_put_back_into_time_order():
    scenario = base()
    scenario["entities"][0]["waypoints"].reverse()
    fixed = repair(scenario)
    arrivals = [w["arrival_time"] for w in fixed["entities"][0]["waypoints"]]
    assert arrivals == sorted(arrivals)
    ScenarioSchema.model_validate(fixed)


def test_a_departure_before_its_own_arrival_is_corrected():
    scenario = base()
    scenario["entities"][0]["waypoints"][1]["departure_time"] = "2026-08-11T07:00:00Z"
    fixed = repair(scenario)
    waypoint = fixed["entities"][0]["waypoints"][-1]
    assert waypoint["departure_time"] == waypoint["arrival_time"]
    ScenarioSchema.model_validate(fixed)


def test_missing_bookkeeping_fields_are_filled_in():
    scenario = base()
    del scenario["entities"][0]["id"]
    scenario.pop("status", None)
    fixed = repair(scenario)
    assert fixed["status"] == "draft"
    assert fixed["entities"][0]["id"]
    assert fixed["entities"][0]["orientation_mode"] == "velocity"
    ScenarioSchema.model_validate(fixed)


def test_repair_does_not_move_anything_the_model_chose():
    fixed = repair(base())
    waypoints = fixed["entities"][0]["waypoints"]
    assert [w["longitude"] for w in waypoints] == [7.40, 7.52]
    assert [w["latitude"] for w in waypoints] == [46.90, 46.95]
    assert waypoints[0]["arrival_time"] == "2026-08-11T08:00:00Z"


def test_a_plan_with_no_entities_is_left_for_the_validator_to_reject():
    # Repair fixes bookkeeping; it must not fabricate a scenario out of nothing.
    fixed = repair({"name": "Empty"})
    assert fixed["entities"] == []
    with pytest.raises(Exception):
        ScenarioSchema.model_validate(fixed)


# ---------------------------------------------------------------- reporting

def test_validation_errors_name_the_offending_field():
    try:
        ScenarioSchema.model_validate({"name": "x", "start_time": "2026-08-11T08:00:00Z",
                                       "end_time": "2026-08-11T07:00:00Z", "entities": []})
    except Exception as exc:
        message = describe_validation_error(exc)
        assert "entities" in message or "end_time" in message
    else:
        pytest.fail("expected a validation error")


def test_guessed_place_names_are_reported():
    scenario = base()
    scenario["entities"][0]["waypoints"][0]["metadata"] = {
        "assumed": True, "assumedPlace": "Port of Basel"}
    validated = ScenarioSchema.model_validate(repair(scenario))
    assert assumed_places(validated) == ["Port of Basel"]


def test_a_scenario_with_real_coordinates_reports_no_guesses():
    validated = ScenarioSchema.model_validate(repair(base()))
    assert assumed_places(validated) == []


def test_naive_times_are_treated_as_utc():
    scenario = base(start_time="2026-08-11T08:00:00", end_time="2026-08-11T08:10:00")
    fixed = repair(scenario)
    assert ScenarioSchema.model_validate(fixed).end_time >= datetime(
        2026, 8, 11, 8, 55, tzinfo=timezone.utc)
