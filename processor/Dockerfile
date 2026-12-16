# Geodata processor: verifies transfer bundles and builds terrain + 3D Tiles. Run on demand
# (docker compose run --rm processor ...), never as a service. Build context: the repository root.
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    GEOID_GRID=/app/grids/us_nga_egm08_25.tif \
    PROJ_NETWORK=OFF
WORKDIR /app
# rasterio's wheel bundles GDAL but links the system expat; the slim base does not ship it.
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 && rm -rf /var/lib/apt/lists/*
COPY processor/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
# EGM2008 geoid grid, fetched and hash-checked on the build PC by `.\scripts\dev.ps1 geodata-setup`.
COPY processor/grids/us_nga_egm08_25.tif ./grids/us_nga_egm08_25.tif
COPY processor/geoimport ./geoimport
ENTRYPOINT ["python", "-m", "geoimport"]
CMD ["status"]
