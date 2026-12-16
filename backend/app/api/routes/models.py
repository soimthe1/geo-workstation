from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy import select
from pathlib import Path
import re
import uuid
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.session import get_db
from app.models.entities import ModelAsset
from app.schemas.model_asset import ModelAssetCreate, ModelAssetResponse

router = APIRouter(prefix="/models", tags=["models"])


@router.get("", response_model=list[ModelAssetResponse])
def list_models(category: str | None = None, q: str | None = None, db: Session = Depends(get_db)):
    stmt = select(ModelAsset)
    if category:
        stmt = stmt.where(ModelAsset.category == category)
    if q:
        stmt = stmt.where(ModelAsset.name.ilike(f"%{q}%"))
    return list(db.scalars(stmt.order_by(ModelAsset.category, ModelAsset.name)).all())


@router.post("", response_model=ModelAssetResponse, status_code=status.HTTP_201_CREATED)
def upsert_model(payload: ModelAssetCreate, db: Session = Depends(get_db)):
    row = db.get(ModelAsset, payload.id)
    if row:
        for key, value in payload.model_dump().items():
            setattr(row, key, value)
    else:
        row = ModelAsset(**payload.model_dump())
        db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.post("/upload", response_model=ModelAssetResponse, status_code=status.HTTP_201_CREATED)
async def upload_model(file: UploadFile = File(...), db: Session = Depends(get_db)):
    suffix = Path(file.filename or "model.glb").suffix.lower()
    if suffix not in {".glb", ".gltf"}:
        raise HTTPException(400, "Only .glb and .gltf model uploads are supported")
    safe_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", Path(file.filename or "model").stem).strip("-") or "model"
    asset_id = f"uploaded-{uuid.uuid4().hex[:10]}"
    target_dir = get_settings().ensure_model_storage_dir()
    filename = f"{asset_id}-{safe_stem}{suffix}"
    data = await file.read()
    if len(data) > 100 * 1024 * 1024:
        raise HTTPException(413, "Model exceeds 100 MB development upload limit")
    (target_dir / filename).write_bytes(data)
    row = ModelAsset(id=asset_id, name=Path(file.filename or safe_stem).stem, category="uploaded", file_url=f"/assets/models/{filename}", default_scale=1.0, tags=["uploaded"], dimensions={}, orientation_defaults={"heading":0,"pitch":0,"roll":0})
    db.add(row); db.commit(); db.refresh(row)
    return row


@router.get("/{model_id}", response_model=ModelAssetResponse)
def get_model(model_id: str, db: Session = Depends(get_db)):
    row = db.get(ModelAsset, model_id)
    if not row:
        raise HTTPException(404, "Model asset not found")
    return row
