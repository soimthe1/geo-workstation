from app.schemas.model_asset import ModelAssetCreate


def test_local_glb_catalog_entry():
    model = ModelAssetCreate.model_validate({
        "id": "vehicle-001",
        "name": "Demo Vehicle",
        "category": "vehicle",
        "file_url": "/models/Box.glb",
        "thumbnail": "/thumbnails/vehicle.svg",
        "default_scale": 1.0,
        "bounding_radius": 8.0,
        "tags": ["demo", "offline"],
    })
    assert model.file_url.endswith(".glb")
    assert model.default_scale == 1.0
