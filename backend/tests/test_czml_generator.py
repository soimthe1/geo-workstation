from datetime import datetime, timedelta, timezone
from app.schemas.scenario import ScenarioSchema
from app.services.czml_generator import generate_czml, scenario_metrics


def sample():
    start = datetime(2026, 8, 5, 6, tzinfo=timezone.utc)
    return ScenarioSchema.model_validate({
        "name": "Test", "start_time": start, "end_time": start + timedelta(hours=1), "status": "draft",
        "entities": [{"id": "a", "name": "A", "orientation_mode": "velocity", "path_settings": {}, "waypoints": [
            {"longitude": 8.0, "latitude": 46.0, "altitude": 10, "arrival_time": start},
            {"longitude": 8.1, "latitude": 46.1, "altitude": 20, "arrival_time": start + timedelta(hours=1)},
        ]}],
    })


def test_czml_has_document_and_position():
    czml = generate_czml(sample())
    assert czml[0]["id"] == "document"
    assert czml[1]["position"]["cartographicDegrees"][1:4] == [8.0, 46.0, 10.0]
    assert czml[1]["orientation"]["velocityReference"] == "#a#position"


def test_metrics():
    metrics = scenario_metrics(sample())
    assert metrics["distance_m"] > 0
    assert metrics["duration_seconds"] == 3600
    assert metrics["waypoints"] == 2


def with_symbol(sidc: str):
    scenario = sample()
    scenario.entities[0].symbol = sidc
    return generate_czml(scenario)


def test_symbol_code_travels_in_the_packet():
    # The 2525 renderer lives in the browser, so the backend emits the code rather than a picture.
    czml = with_symbol("SFGPUCI---AF---")
    assert czml[1]["properties"]["sidc"] == "SFGPUCI---AF---"
    # A placeholder billboard is still emitted, so an entity is visible even before the browser
    # composes the symbol over it.
    assert "billboard" in czml[1]


def test_no_symbol_property_when_none_is_set():
    czml = generate_czml(sample())
    assert "sidc" not in czml[1].get("properties", {})


def test_a_model_and_a_symbol_can_coexist():
    scenario = sample()
    scenario.entities[0].symbol = "SFGPUCI---AF---"
    scenario.entities[0].model_url = "/assets/models/tank.glb"
    packet = generate_czml(scenario)[1]
    # The glTF model wins for the 3D representation; the code is still carried for the 2D symbol.
    assert packet["model"]["gltf"] == "/assets/models/tank.glb"
    assert packet["properties"]["sidc"] == "SFGPUCI---AF---"


def test_the_planned_route_is_drawn_clamped_to_the_ground():
    # A path is rendered in 3D at the entity's altitude, so terrain hides parts of it and the
    # route flickers as the camera moves. The route itself is therefore a separate draped line.
    czml = generate_czml(sample())
    route = next(p for p in czml if str(p["id"]).endswith("--route"))
    assert route["polyline"]["clampToGround"] is True
    assert route["polyline"]["positions"]["cartographicDegrees"] == [8.0, 46.0, 0, 8.1, 46.1, 0]


def test_the_moving_trail_is_short_rather_than_the_whole_route():
    packet = generate_czml(sample())[1]
    assert packet["path"]["trailTime"] == 300


def ground_scenario():
    scenario = sample()
    for waypoint in scenario.entities[0].waypoints:
        waypoint.altitude = 0
    return scenario


def test_a_ground_mover_is_clamped_to_the_terrain():
    # Altitude zero is zero *on the ellipsoid*, which is up to a hundred metres away from sea level
    # (in the Alps about fifty below it) and far below any inland ground. Taken literally it drives
    # a vehicle through the hills instead of over them, which is what was reported.
    packet = generate_czml(ground_scenario())[1]
    assert packet["billboard"]["heightReference"] == "CLAMP_TO_GROUND"
    assert packet["label"]["heightReference"] == "CLAMP_TO_GROUND"


def test_a_ground_mover_gets_no_floating_trail():
    # A path graphic cannot be draped on terrain, so a clamped vehicle's trail would be buried
    # under the ground the vehicle is correctly walking over. The draped route line shows the
    # journey instead.
    packet = generate_czml(ground_scenario())[1]
    assert "path" not in packet
    assert [p for p in generate_czml(ground_scenario()) if str(p["id"]).endswith("--route")]


def test_an_aircraft_keeps_its_absolute_height():
    # Clamping everything would be wrong in the other direction: an aircraft's altitude is a real
    # quantity and must not be reinterpreted as height above whatever is underneath it.
    packet = generate_czml(sample())[1]
    assert packet["billboard"]["heightReference"] == "NONE"
    assert "path" in packet


def test_the_model_follows_the_same_height_rule_as_the_billboard():
    scenario = ground_scenario()
    scenario.entities[0].model_url = "/assets/models/tank.glb"
    assert generate_czml(scenario)[1]["model"]["heightReference"] == "CLAMP_TO_GROUND"


def test_the_suggested_speed_makes_the_scenario_watchable():
    # A fixed 60x was over before the operator looked up for a short move, and still took eight
    # minutes to watch for a long one. The suggestion scales with the length of the plan.
    from app.services.czml_generator import suggested_multiplier
    assert suggested_multiplier(3600) == 60
    assert suggested_multiplier(300) == 5
    assert suggested_multiplier(8 * 3600) == 480
    assert suggested_multiplier(0) == 1
    assert suggested_multiplier(10) == 1  # never zero: a zero multiplier is a stopped clock


def test_the_document_clock_carries_the_suggested_speed():
    czml = generate_czml(sample())
    assert czml[0]["clock"]["multiplier"] == 60  # a one-hour scenario


def test_a_single_waypoint_entity_gets_no_route_line():
    scenario = sample()
    scenario.entities[0].waypoints = scenario.entities[0].waypoints[:1]
    assert not [p for p in generate_czml(scenario) if str(p["id"]).endswith("--route")]
