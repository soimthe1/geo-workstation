from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pathlib import Path

from app.api.router import api_router
from app.core.config import BUNDLED_DIR, GEODATA_DIR, get_settings
from app.core.logging import configure_logging
from app.db.init_db import init_db
from app.db.session import SessionLocal
from app import packs
from app.geodata import seed_bundled
from app.services.demo_seed import seed_demo, seed_model_catalog
from app.services.websocket_hub import map_ws_hub

configure_logging()
logger = logging.getLogger(__name__)
settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    try:
        init_db()
        with SessionLocal() as db:
            # The catalog is workstation-wide, so refresh it on every start regardless of
            # whether demo data is wanted.
            seed_model_catalog(db)
            # Bundled world terrain / imagery rows (data/bundled), same reasoning.
            seed_bundled(db)
            if settings.seed_demo:
                seed_demo(db)
        logger.info("Database initialized; map mode=%s", settings.map_mode)
    except Exception:
        logger.exception("Startup database initialization failed. API will remain available in degraded mode.")
    yield


app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_origin_regex=settings.cors_origin_regex,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(api_router, prefix=settings.api_prefix)

# Serve the GLB catalog from a configurable directory. This used to be the literal path
# "/data/models", which is only correct inside the backend container; on Windows it resolved to
# the root of the current drive.
MODEL_STORAGE_DIR = settings.ensure_model_storage_dir()
logger.info("Serving model assets from %s", MODEL_STORAGE_DIR)
app.mount("/assets/models", StaticFiles(directory=str(MODEL_STORAGE_DIR)), name="model-assets")

# Published geodata layers (terrain tiles, 3D Tiles). In production nginx serves /geodata/ straight
# from the same folder, so tile traffic never reaches Python; this mount is what makes it work in
# development, where Vite proxies /geodata here.
(GEODATA_DIR / "layers").mkdir(parents=True, exist_ok=True)
app.mount("/geodata", StaticFiles(directory=str(GEODATA_DIR / "layers")), name="geodata")

# Data packs (data/bundled, docs/DATA_PACKS.md): one route for everything under /bundled - tiles
# and files from a pack's .mbtiles shards first, then loose files. In production nginx serves
# loose files itself and passes what it does not find here. A missing folder is reported by the
# frontend, not fatal here.
BUNDLED_DIR.mkdir(parents=True, exist_ok=True)
app.include_router(packs.router)


@app.get("/")
def root():
    return {"name": settings.app_name, "docs": "/docs", "health": f"{settings.api_prefix}/health"}


@app.websocket("/ws/map")
async def map_socket(websocket: WebSocket):
    await map_ws_hub.connect(websocket)
    try:
        await websocket.send_json({"action": "connected", "payload": {"status": "ok"}})
        while True:
            message = await websocket.receive_json()
            # A browser or external client may also publish commands directly.
            await map_ws_hub.broadcast(message)
    except WebSocketDisconnect:
        await map_ws_hub.disconnect(websocket)
    except Exception:
        logger.exception("WebSocket client failed")
        await map_ws_hub.disconnect(websocket)
