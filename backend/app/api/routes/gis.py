from fastapi import APIRouter, Query
from app.services.gis_capabilities import get_capabilities, load_wfs_geojson

router = APIRouter(prefix="/gis", tags=["gis"])


@router.get("/capabilities")
async def capabilities(url: str, service: str = Query(pattern="^(WMS|WFS|WMTS|wms|wfs|wmts)$")):
    return await get_capabilities(url, service)


@router.get("/wfs")
async def wfs_geojson(url: str, type_name: str, max_features: int = Query(default=5000, ge=1, le=20000)):
    return await load_wfs_geojson(url, type_name, max_features)
