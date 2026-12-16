from app.services.gis_capabilities import parse_wfs, parse_wms


def test_parse_wms_layers():
    xml = '<WMS_Capabilities><Capability><Layer><Layer><Name>roads</Name><Title>Roads</Title><Style><Name>default</Name></Style></Layer></Layer></Capability></WMS_Capabilities>'
    assert parse_wms(xml) == [{"name":"roads","title":"Roads","styles":["default"]}]


def test_parse_wfs_feature_types():
    xml = '<WFS_Capabilities><FeatureTypeList><FeatureType><Name>demo:points</Name><Title>Points</Title><DefaultCRS>EPSG:4326</DefaultCRS></FeatureType></FeatureTypeList></WFS_Capabilities>'
    assert parse_wfs(xml)[0]["name"] == "demo:points"
