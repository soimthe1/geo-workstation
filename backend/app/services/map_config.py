from app.core.config import Settings


def public_map_config(settings: Settings) -> dict:
    return {
        "mapMode": settings.map_mode,
        "cesiumIonToken": settings.cesium_ion_token,
        "defaultImageryProvider": settings.default_imagery_provider,
        "defaultTerrainProvider": settings.default_terrain_provider,
        "osmUrl": settings.osm_url,
        "local": {
            "wms": settings.local_wms_url,
            "wmts": settings.local_wmts_url,
            "tms": settings.local_tms_url,
            "terrain": settings.local_terrain_url,
            "tiles3d": settings.local_3d_tiles_url,
        },
        "modelBaseUrl": settings.model_base_url,
        "capabilities": {
            "wms": settings.enable_wms,
            "wfs": settings.enable_wfs,
            "wmts": settings.enable_wmts,
            "tms": settings.enable_tms,
            "arcgis": settings.enable_arcgis,
        },
        "llmEnabled": settings.llm_enabled,
        "apps": settings.ui_apps,
        "classification": settings.ui_classification,
    }
