from __future__ import annotations

from datetime import timezone
from math import atan2, cos, radians, sin, sqrt

from app.schemas.scenario import ScenarioSchema


def _iso(value) -> str:
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def haversine_m(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    r = 6_371_008.8
    p1, p2 = radians(lat1), radians(lat2)
    dp = radians(lat2 - lat1)
    dl = radians(lon2 - lon1)
    a = sin(dp / 2) ** 2 + cos(p1) * cos(p2) * sin(dl / 2) ** 2
    return 2 * r * atan2(sqrt(a), sqrt(1 - a))


TARGET_WATCH_SECONDS = 60


def suggested_multiplier(duration_seconds: float) -> int:
    """A playback speed that makes a scenario watchable in about a minute.

    A fixed 60x was wrong in both directions: a five-minute move was over before the operator
    looked up, and an eight-hour plan still took eight minutes to watch. It is a suggestion
    only — the application adopts it, shows it in the transport bar, and the operator may change
    it. That last part is why it is emitted rather than imposed: a hidden multiplier and a speed
    selector that disagreed with it is exactly the defect this replaces.
    """
    if duration_seconds <= 0:
        return 1
    return max(1, round(duration_seconds / TARGET_WATCH_SECONDS))


def generate_czml(scenario: ScenarioSchema) -> list[dict]:
    interval = f"{_iso(scenario.start_time)}/{_iso(scenario.end_time)}"
    duration = (scenario.end_time - scenario.start_time).total_seconds()
    packets: list[dict] = [
        {
            "id": "document",
            "name": scenario.name,
            "version": "1.0",
            "clock": {
                "interval": interval,
                "currentTime": _iso(scenario.start_time),
                "multiplier": suggested_multiplier(duration),
                "range": "CLAMPED",
                "step": "SYSTEM_CLOCK_MULTIPLIER",
            },
            "properties": {"scenarioId": scenario.id or "unsaved", "status": scenario.status},
        }
    ]

    for entity in scenario.entities:
        epoch = scenario.start_time

        # Waypoint altitudes are metres above the surface, but CZML positions are measured from
        # the WGS84 ellipsoid — which differs from sea level by up to a hundred metres (in the Alps
        # sea level is about fifty metres above it), with inland terrain far above both. Rendering altitude zero
        # literally therefore drives every ground mover through the hills rather than over them.
        #
        # So a mover that never leaves the ground is clamped to the terrain and its altitude is
        # ignored, which is both what the operator means and what cannot go wrong. Anything with
        # height stays absolute, because an aircraft's altitude is a real quantity and must not be
        # reinterpreted as height above whatever ground happens to be underneath it.
        airborne = any(waypoint.altitude > 0 for waypoint in entity.waypoints)
        height_reference = "NONE" if airborne else "CLAMP_TO_GROUND"

        cartographic: list[float] = []
        for waypoint in entity.waypoints:
            seconds = (waypoint.arrival_time - epoch).total_seconds()
            cartographic.extend([seconds, waypoint.longitude, waypoint.latitude, waypoint.altitude])
            if waypoint.departure_time and waypoint.departure_time > waypoint.arrival_time:
                pause_seconds = (waypoint.departure_time - epoch).total_seconds()
                cartographic.extend([pause_seconds, waypoint.longitude, waypoint.latitude, waypoint.altitude])

        packet: dict = {
            "id": entity.id,
            "name": entity.name,
            "availability": interval,
            "position": {
                "epoch": _iso(epoch),
                "cartographicDegrees": cartographic,
                "interpolationAlgorithm": "LAGRANGE",
                "interpolationDegree": 1,
            },
            "label": {
                "text": entity.name,
                "font": "14px sans-serif",
                "fillColor": {"rgba": [235, 245, 255, 255]},
                "outlineColor": {"rgba": [10, 18, 30, 255]},
                "outlineWidth": 3,
                "style": "FILL_AND_OUTLINE",
                "pixelOffset": {"cartesian2": [0, -28]},
                # The name has to follow the symbol onto the terrain, or it is left floating at
                # ellipsoidal zero — which is underground — while the symbol climbs the hill.
                "heightReference": height_reference,
                "disableDepthTestDistance": 1e30,
            },
        }

        # A path is drawn through the entity's own coordinates, and a path graphic has no way to
        # be draped on terrain. For a ground mover those coordinates are at ellipsoidal zero —
        # under the hills — so the trail would be buried even though the symbol above it is
        # clamped correctly. The full route is drawn separately as a ground-clamped line for
        # exactly that reason, and it already shows where the mover is going. A trail is therefore
        # emitted only for things genuinely in the air, where it reads correctly.
        if airborne and entity.path_settings.get("show", True):
            packet["path"] = {
                "show": True,
                "width": entity.path_settings.get("width", 3),
                "leadTime": entity.path_settings.get("leadTime", 0),
                "trailTime": entity.path_settings.get("trailTime", 300),
                "material": {"solidColor": {"color": {"rgba": [55, 178, 255, 220]}}},
            }
        if entity.orientation_mode == "velocity":
            packet["orientation"] = {"velocityReference": f"#{entity.id}#position"}
        if entity.model_url:
            packet["model"] = {
                "gltf": entity.model_url,
                "scale": 1.0,
                "minimumPixelSize": 32,
                "runAnimations": True,
                "heightReference": height_reference,
            }
        else:
            packet["billboard"] = {
                "image": "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24'%3E%3Ccircle cx='12' cy='12' r='8' fill='%2337b2ff' stroke='white' stroke-width='2'/%3E%3C/svg%3E",
                "scale": 1.0,
                "verticalOrigin": "CENTER",
                "heightReference": height_reference,
                "disableDepthTestDistance": 1e30,
            }
        if entity.symbol:
            # The MIL-STD-2525 renderer and its artwork package both live in the browser, so the
            # code travels in the packet and the picture is composed on load. Emitting it here
            # rather than an image keeps one implementation of symbology for the whole
            # application, and keeps CZML small.
            packet["properties"] = {**packet.get("properties", {}), "sidc": entity.symbol}
        packets.append(packet)

        # The planned route, draped on the terrain so it is visible from every camera angle.
        if len(entity.waypoints) > 1:
            route: list[float] = []
            for waypoint in entity.waypoints:
                route.extend([waypoint.longitude, waypoint.latitude, 0])
            packets.append({
                "id": f"{entity.id}--route",
                "name": f"{entity.name} route",
                "description": "Planned route",
                "polyline": {
                    "positions": {"cartographicDegrees": route},
                    "width": entity.path_settings.get("width", 3),
                    "clampToGround": True,
                    "arcType": "GEODESIC",
                    "material": {"solidColor": {"color": {"rgba": [55, 178, 255, 160]}}},
                },
            })
    return packets


def scenario_metrics(scenario: ScenarioSchema) -> dict:
    total_distance = 0.0
    waypoint_count = 0
    max_altitude = None
    for entity in scenario.entities:
        waypoint_count += len(entity.waypoints)
        for a, b in zip(entity.waypoints, entity.waypoints[1:]):
            total_distance += haversine_m(a.longitude, a.latitude, b.longitude, b.latitude)
        for wp in entity.waypoints:
            max_altitude = wp.altitude if max_altitude is None else max(max_altitude, wp.altitude)
    return {
        "distance_m": round(total_distance, 2),
        "duration_seconds": (scenario.end_time - scenario.start_time).total_seconds(),
        "waypoints": waypoint_count,
        "max_altitude_m": max_altitude or 0,
    }
