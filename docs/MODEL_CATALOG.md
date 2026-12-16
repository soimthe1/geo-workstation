# 3D Model Catalog

Cesium renders glTF/GLB. The repository includes tiny self-generated GLB samples to verify catalog, placement, transformation, persistence and CZML animation without any cloud service.

Catalog metadata includes ID, name, category, description, URL, thumbnail, default scale, dimensions, bounding radius, tags and orientation defaults. Models can be uploaded through `POST /api/models/upload`; self-contained GLB is preferred.

## COLLADA / DAE

Do not render DAE directly. Convert once to glTF 2.0 / GLB with Blender or another approved offline conversion utility. In Blender: import COLLADA, verify axis/scale/materials, export **glTF 2.0 → GLB**, then validate and register the GLB.

For air-gapped production, mount approved assets under `data/models` or point catalog URLs at an internal HTTP asset service.
