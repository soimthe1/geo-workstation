# GIS Services

Imagery adapters: OSM/slippy, XYZ (`{z}/{x}/{y}`), TMS, WMS, WMTS and ArcGIS REST. WMS/WFS/WMTS capability discovery is performed by FastAPI. WFS loads `application/json` GeoJSON. 3D Tiles uses `Cesium3DTileset.fromUrl`.

For an internal WMS, use **Add Data → WMS** and the service base URL. For an internal XYZ/TMS, use a template such as `http://tiles/tiles/{z}/{x}/{y}.png`. WMTS requires a layer ID and tile-matrix-set ID.

CORS is often the main issue with internal GIS servers. WFS/capabilities use the backend proxy; raster tile requests still originate from the browser, so configure CORS on WMS/WMTS/XYZ services or route them through the same reverse proxy.
