"""The pack server: Geo Workstation's data-pack route on its own, as the suite's shared map server.

    uvicorn app.pack_server:app --host 0.0.0.0 --port 8000      (same image as the backend)

Serves every pack in data/bundled (mounted read-only):
imagery and terrain tiles, 3D Tiles, from .mbtiles shards or loose files - exactly what the backend
serves at /bundled, so the workstation and any companion app read one server at one address. No
database, no config, no writes: it can be scaled or restarted at will.
"""

from fastapi import FastAPI

from app import packs

app = FastAPI(title="Geo Workstation pack server", docs_url=None, redoc_url=None)
app.include_router(packs.router)


@app.get("/healthz")
def healthz() -> dict:
    return {"status": "ok"}


@app.get("/packs")
def list_packs() -> list[dict]:
    """Every pack and the layers it offers, read from the pack.json files: how a client discovers data."""
    return packs.manifests(packs.BUNDLED_DIR)


@app.post("/packs/rescan")
def rescan() -> dict:
    """Forget cached shard lists after a pack was added or rebuilt, so no restart is needed."""
    packs.reset()
    return {"packs": len(packs.manifests(packs.BUNDLED_DIR))}
