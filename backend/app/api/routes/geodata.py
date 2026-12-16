"""Read-only view of imported geodata, for the Layers panel.

Importing and publishing are operator commands run on the server (the processor image, then
`python -m app.geodata publish`), not buttons: the backend has no access to Docker and should not
get it. What the panel needs is to *see* the result - including a bundle that was rejected.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app import geodata, packs
from app.db.session import get_db

router = APIRouter(prefix="/geodata", tags=["geodata"])


@router.get("/imports")
def list_imports(limit: int = 20):
    return geodata.imports()[: max(1, min(limit, 200))]


@router.get("/packs")
def list_packs():
    """Data packs found in data/bundled, with their shard files - what is installed on this machine."""
    return [{"id": p.get("id", p["folder"]), "folder": p["folder"], "version": p.get("version"),
             "layers": [layer["key"] for layer in p["layers"]],
             "shards": [s.name for s in packs._shards(packs.BUNDLED_DIR / p["folder"])]}
            for p in packs.manifests()]


@router.post("/packs/rescan")
def rescan_packs(db: Session = Depends(get_db)):
    """Picks up packs copied in (or removed) while running. Unlike import/publish this only reads
    files that are already on the volume, so it is safe as a button."""
    packs.reset()
    geodata.seed_bundled(db)
    return list_packs()
