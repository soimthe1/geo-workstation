from fastapi import APIRouter

from app.schemas.control import FlyToPayload, LayerVisibilityPayload, MapCommand, PlaceModelPayload
from app.services.websocket_hub import map_ws_hub

router = APIRouter(prefix="/map", tags=["external-map-control"])


async def _send(action: str, payload: dict):
    delivered = await map_ws_hub.broadcast({"action": action, "payload": payload})
    return {"accepted": True, "deliveredTo": delivered}


@router.post("/command")
async def command(payload: MapCommand):
    return await _send(payload.action, payload.payload)


@router.post("/fly-to")
async def fly_to(payload: FlyToPayload):
    return await _send("flyTo", payload.model_dump())


@router.post("/set-layer-visibility")
async def set_layer_visibility(payload: LayerVisibilityPayload):
    return await _send("setLayerVisibility", payload.model_dump())


@router.post("/place-model")
async def place_model(payload: PlaceModelPayload):
    return await _send("placeModel", payload.model_dump())


@router.post("/add-feature")
async def add_feature(payload: dict):
    return await _send("addFeature", payload)


@router.post("/remove-feature")
async def remove_feature(payload: dict):
    return await _send("removeFeature", payload)


@router.post("/select-feature")
async def select_feature(payload: dict):
    return await _send("selectFeature", payload)
