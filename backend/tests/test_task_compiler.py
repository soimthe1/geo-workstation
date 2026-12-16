"""The task compiler: does authored intent become the right numbers?

Every test here is arithmetic with a known answer, which is the whole reason the task layer
exists — the model supplies three parameters and this file proves what is done with them.
"""

from datetime import datetime, timedelta, timezone

import pytest

from app.schemas.scenario import ScenarioSchema
from app.services.task_compiler import (
    bearing_deg, compile_scenario, destination, distance_m,
)

START = datetime(2026, 8, 20, 6, tzinfo=timezone.utc)


def scenario(tasks, *, minutes=120, **entity):
    return ScenarioSchema.model_validate({
        "name": "Test", "status": "draft",
        "start_time": START, "end_time": START + timedelta(minutes=minutes),
        "entities": [{"id": "e1", "name": "BRAVO", "tasks": tasks, **entity}],
    })


def compiled(tasks, **kwargs):
    result = compile_scenario(scenario(tasks, **kwargs))
    return result.scenario.entities[0].waypoints, result


def codes(result):
    return [d.code for d in result.diagnostics]


# --------------------------------------------------------------------------- geodesy


def test_distance_matches_a_known_separation():
    # One degree of latitude is very close to 111.2 km anywhere on the globe.
    assert distance_m((8.0, 46.0), (8.0, 47.0)) == pytest.approx(111_195, rel=0.001)


def test_destination_and_bearing_are_inverses():
    origin = (8.0, 46.0)
    there = destination(origin, 73.0, 4_000)
    assert distance_m(origin, there) == pytest.approx(4_000, rel=1e-6)
    assert bearing_deg(origin, there) == pytest.approx(73.0, abs=0.01)


# --------------------------------------------------------------------------- move


def test_a_speed_becomes_an_arrival_time():
    # 111.195 km at 60 km/h is 1 h 51 m. The model gives the speed; the clock is derived.
    waypoints, result = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "move_to", "to": {"longitude": 8.0, "latitude": 47.0}, "speed_kph": 60},
    ], minutes=200)
    assert len(waypoints) == 2
    minutes = (waypoints[1].arrival_time - START).total_seconds() / 60
    assert minutes == pytest.approx(111.195, rel=0.01)


def test_an_arrival_time_becomes_a_speed():
    waypoints, result = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "move_to", "to": {"longitude": 8.0, "latitude": 47.0},
         "arrive_by": START + timedelta(hours=2)},
    ])
    assert waypoints[1].arrival_time == START + timedelta(hours=2)
    # The figure is reported so an impossible plan is visible before it is played.
    speed = next(d for d in result.diagnostics if d.code == "leg_speed")
    assert "56 km/h" in speed.message


def test_arriving_before_departure_is_refused_with_the_times_in_the_message():
    _, result = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0},
         "time": START + timedelta(hours=1)},
        {"type": "move_to", "to": {"longitude": 8.1, "latitude": 46.1},
         "arrive_by": START + timedelta(minutes=30)},
    ])
    error = next(d for d in result.errors)
    assert error.code == "arrive_before_departure"
    assert "06:30" in error.message and "07:00" in error.message


def test_a_move_needs_either_a_time_or_a_speed():
    with pytest.raises(ValueError, match="arrive_by or speed_kph"):
        scenario([{"type": "move_to", "to": {"longitude": 8.0, "latitude": 46.0}}])


def test_the_first_task_has_to_say_where_it_starts():
    _, result = compiled([
        {"type": "move_to", "to": {"longitude": 8.0, "latitude": 46.0}, "speed_kph": 40},
    ])
    assert [d.code for d in result.errors] == ["no_start"]


# --------------------------------------------------------------------------- hold


def test_a_hold_becomes_a_departure_time_on_the_waypoint_already_there():
    # This is exactly how the CZML generator renders a pause: one position, two timestamps. A hold
    # that added a second waypoint would make the entity appear to move nowhere at zero speed.
    waypoints, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "hold", "minutes": 15},
        {"type": "move_to", "to": {"longitude": 8.1, "latitude": 46.0}, "speed_kph": 30},
    ])
    assert len(waypoints) == 2
    assert waypoints[0].departure_time == START + timedelta(minutes=15)
    assert waypoints[1].arrival_time > waypoints[0].departure_time


def test_a_hold_delays_everything_after_it():
    without, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "move_to", "to": {"longitude": 8.1, "latitude": 46.0}, "speed_kph": 30},
    ])
    with_hold, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "hold", "minutes": 20},
        {"type": "move_to", "to": {"longitude": 8.1, "latitude": 46.0}, "speed_kph": 30},
    ])
    delay = (with_hold[-1].arrival_time - without[-1].arrival_time).total_seconds()
    assert delay == pytest.approx(20 * 60, abs=1)


# --------------------------------------------------------------------------- orbit


def test_an_orbit_draws_a_circle_of_the_requested_radius():
    waypoints, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "orbit", "centre": {"longitude": 8.0, "latitude": 46.0},
         "radius_m": 3000, "minutes": 20, "altitude": 1500},
    ])
    circle = [w for w in waypoints if w.metadata.get("source") == "orbit"]
    assert len(circle) == 25  # a closed lap: 24 samples plus the return to the first
    for point in circle:
        assert distance_m((8.0, 46.0), (point.longitude, point.latitude)) \
            == pytest.approx(3000, rel=1e-6)
        assert point.altitude == 1500


def test_an_orbit_takes_exactly_as_long_as_asked():
    waypoints, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "orbit", "centre": {"longitude": 8.0, "latitude": 46.0},
         "radius_m": 3000, "minutes": 20},
    ])
    assert (waypoints[-1].arrival_time - START).total_seconds() == pytest.approx(20 * 60, abs=1)


def test_an_orbit_starts_from_the_side_the_entity_arrives_on():
    # Entering a circle at the nearest point rather than always at due north stops the entity
    # jumping across the orbit the moment it starts circling.
    waypoints, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.05, "latitude": 46.0}},
        {"type": "orbit", "centre": {"longitude": 8.0, "latitude": 46.0},
         "radius_m": 3000, "minutes": 20},
    ])
    first = next(w for w in waypoints if w.metadata.get("source") == "orbit")
    assert bearing_deg((8.0, 46.0), (first.longitude, first.latitude)) == pytest.approx(90, abs=1)


def test_orbiting_from_far_away_warns_about_the_jump():
    _, result = compiled([
        {"type": "start_at", "at": {"longitude": 9.0, "latitude": 46.0}},
        {"type": "orbit", "centre": {"longitude": 8.0, "latitude": 46.0},
         "radius_m": 3000, "minutes": 20},
    ])
    assert "orbit_entry_jump" in codes(result)


def test_an_anticlockwise_orbit_turns_the_other_way():
    def second_bearing(clockwise):
        waypoints, _ = compiled([
            {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.03}},
            {"type": "orbit", "centre": {"longitude": 8.0, "latitude": 46.0},
             "radius_m": 3000, "minutes": 20, "clockwise": clockwise},
        ])
        circle = [w for w in waypoints if w.metadata.get("source") == "orbit"]
        return bearing_deg((8.0, 46.0), (circle[1].longitude, circle[1].latitude))

    assert second_bearing(True) == pytest.approx(15, abs=2)
    assert second_bearing(False) == pytest.approx(345, abs=2)


# --------------------------------------------------------------------------- patrol


def test_a_patrol_goes_there_and_back_for_each_lap():
    waypoints, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "patrol", "between": [{"longitude": 8.0, "latitude": 46.0},
                                       {"longitude": 8.1, "latitude": 46.0}],
         "laps": 2, "speed_kph": 40},
    ], minutes=600)
    legs = [w for w in waypoints if w.metadata.get("source") == "patrol"]
    assert len(legs) == 4  # out and back, twice
    assert legs[0].longitude == pytest.approx(8.1)
    assert legs[1].longitude == pytest.approx(8.0)


def test_a_patrol_given_minutes_finishes_on_time():
    waypoints, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "patrol", "between": [{"longitude": 8.0, "latitude": 46.0},
                                       {"longitude": 8.1, "latitude": 46.0}],
         "laps": 3, "minutes": 45},
    ])
    assert (waypoints[-1].arrival_time - START).total_seconds() == pytest.approx(45 * 60, abs=2)


def test_a_patrol_between_identical_points_is_refused_rather_than_dividing_by_zero():
    _, result = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "patrol", "between": [{"longitude": 8.0, "latitude": 46.0},
                                       {"longitude": 8.0, "latitude": 46.0}],
         "speed_kph": 40},
    ])
    assert [d.code for d in result.errors] == ["patrol_has_no_length"]


# --------------------------------------------------------------------------- place names


def test_an_unnamed_place_is_never_guessed_at():
    # The whole Port of Basel failure. A name with no coordinate must come back as a question, not
    # as a latitude the model half-remembers.
    _, result = compiled([
        {"type": "start_at", "at": {"place": "Port of Basel"}},
        {"type": "move_to", "to": {"longitude": 8.1, "latitude": 46.1}, "speed_kph": 20},
    ])
    error = next(d for d in result.errors)
    assert error.code == "unresolved_place"
    assert "Port of Basel" in error.message
    assert "Click it on the map" in error.message


def test_a_point_with_neither_coordinates_nor_a_name_is_invalid():
    with pytest.raises(ValueError, match="coordinates or a place name"):
        scenario([{"type": "start_at", "at": {}}])


def test_an_entity_that_cannot_compile_still_leaves_the_rest_reviewable():
    # One broken entity must not discard the plan. It is anchored where it was going to start so
    # the scenario validates, and its tasks are still there to be fixed.
    result = compile_scenario(ScenarioSchema.model_validate({
        "name": "Two", "status": "draft",
        "start_time": START, "end_time": START + timedelta(hours=2),
        "entities": [
            {"id": "good", "name": "ALPHA", "tasks": [
                {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
                {"type": "move_to", "to": {"longitude": 8.1, "latitude": 46.0},
                 "speed_kph": 40}]},
            {"id": "bad", "name": "BRAVO", "tasks": [
                {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
                {"type": "move_to", "to": {"place": "Nowhere"}, "speed_kph": 40}]},
        ],
    }))
    alpha, bravo = result.scenario.entities
    assert len(alpha.waypoints) == 2
    assert len(bravo.waypoints) == 1
    assert bravo.tasks  # still there to correct
    assert [d.code for d in result.errors] == ["unresolved_place"]


# --------------------------------------------------------------------------- the whole scenario


def test_the_window_widens_to_cover_the_plan_instead_of_rejecting_it():
    # "waypoint for BRAVO is outside scenario time range" was a rejection with an obvious,
    # mechanical fix. The window is a consequence of the plan, not a constraint on it.
    result = compile_scenario(scenario([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "move_to", "to": {"longitude": 9.0, "latitude": 47.0}, "speed_kph": 20},
    ], minutes=10))
    assert result.ok
    assert result.scenario.end_time > START + timedelta(minutes=10)
    assert "window_widened" in codes(result)


def test_hand_authored_waypoints_are_left_completely_alone():
    # Older saved scenarios and anything drawn by hand carry waypoints and no tasks. They must
    # pass through untouched, byte for byte.
    original = ScenarioSchema.model_validate({
        "name": "Manual", "status": "draft",
        "start_time": START, "end_time": START + timedelta(hours=1),
        "entities": [{"id": "m", "name": "MANUAL", "waypoints": [
            {"longitude": 8.0, "latitude": 46.0, "altitude": 0, "arrival_time": START},
            {"longitude": 8.2, "latitude": 46.2, "altitude": 0,
             "arrival_time": START + timedelta(minutes=30)},
        ]}],
    })
    result = compile_scenario(original)
    assert result.scenario.entities[0].waypoints == original.entities[0].waypoints
    assert result.diagnostics == []


def test_an_entity_must_have_tasks_or_waypoints():
    with pytest.raises(ValueError, match="never moves"):
        ScenarioSchema.model_validate({
            "name": "Empty", "status": "draft",
            "start_time": START, "end_time": START + timedelta(hours=1),
            "entities": [{"id": "e", "name": "GHOST"}],
        })


def test_force_structure_survives_compilation():
    result = compile_scenario(scenario(
        [{"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
         {"type": "hold", "minutes": 5}],
        side="red", group="UAV Group", asset_type="mq9"))
    entity = result.scenario.entities[0]
    assert (entity.side, entity.group, entity.asset_type) == ("red", "UAV Group", "mq9")


def test_every_waypoint_records_which_task_produced_it():
    # Provenance is what lets the panel highlight "this leg came from task 3" and lets an operator
    # tell an AI-authored leg from one they drew.
    waypoints, _ = compiled([
        {"type": "start_at", "at": {"longitude": 8.0, "latitude": 46.0}},
        {"type": "move_to", "to": {"longitude": 8.1, "latitude": 46.0}, "speed_kph": 40},
        {"type": "orbit", "centre": {"longitude": 8.1, "latitude": 46.0},
         "radius_m": 1000, "minutes": 10},
    ])
    assert {w.metadata["source"] for w in waypoints} == {"start_at", "move_to", "orbit"}
    assert waypoints[-1].metadata["task"] == 2
