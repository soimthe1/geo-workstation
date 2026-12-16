from app.core.config import Settings
from app.services.map_config import public_map_config


def test_offline_map_config_is_endpoint_driven():
    settings = Settings(
        _env_file=None,
        map_mode="offline",
        local_wms_url="http://gis.local/wms",
        local_tms_url="http://tiles.local/{z}/{x}/{y}.png",
        local_terrain_url="http://terrain.local/",
        cesium_ion_token="",
    )
    cfg = public_map_config(settings)
    assert cfg["mapMode"] == "offline"
    assert cfg["local"]["wms"] == "http://gis.local/wms"
    assert cfg["local"]["tms"].endswith("{z}/{x}/{y}.png")
    assert cfg["local"]["terrain"] == "http://terrain.local/"
    assert cfg["cesiumIonToken"] == ""
