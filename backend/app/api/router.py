from fastapi import APIRouter
from app.api.routes import (
    config, control, demo, features, geocode, geodata, gis, health, map_sources, models, scenarios,
    settings, workspaces,
)

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(config.router)
api_router.include_router(settings.router)
api_router.include_router(workspaces.router)
api_router.include_router(features.router)
api_router.include_router(models.router)
api_router.include_router(gis.router)
api_router.include_router(geocode.router)
api_router.include_router(map_sources.router)
api_router.include_router(geodata.router)
api_router.include_router(scenarios.router)
api_router.include_router(control.router)
api_router.include_router(demo.router)
