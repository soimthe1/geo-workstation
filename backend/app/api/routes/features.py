from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.feature import FeatureCreate, FeatureResponse, FeatureUpdate
from app.services import feature_service

router = APIRouter(prefix="/features", tags=["features"])


def parse_bbox(value: str | None):
    if not value:
        return None
    try:
        parts = tuple(float(v) for v in value.split(","))
    except ValueError as exc:
        raise HTTPException(400, "bbox must contain four comma-separated numbers") from exc
    if len(parts) != 4:
        raise HTTPException(400, "bbox must be minLon,minLat,maxLon,maxLat")
    return parts


@router.get("", response_model=list[FeatureResponse])
def list_all(
    workspace_id: str | None = None,
    bbox: str | None = None,
    limit: int = Query(default=1000, ge=1, le=5000),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
):
    return feature_service.list_features(db, workspace_id, parse_bbox(bbox), limit, offset)


@router.post("", response_model=FeatureResponse, status_code=status.HTTP_201_CREATED)
def create(payload: FeatureCreate, db: Session = Depends(get_db)):
    return feature_service.create_feature(db, payload)


@router.get("/{feature_id}", response_model=FeatureResponse)
def get_one(feature_id: str, db: Session = Depends(get_db)):
    item = feature_service.get_feature(db, feature_id)
    if not item:
        raise HTTPException(404, "Feature not found")
    return item


@router.put("/{feature_id}", response_model=FeatureResponse)
def update(feature_id: str, payload: FeatureUpdate, db: Session = Depends(get_db)):
    item = feature_service.update_feature(db, feature_id, payload)
    if not item:
        raise HTTPException(404, "Feature not found")
    return item


@router.delete("/{feature_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(feature_id: str, db: Session = Depends(get_db)):
    if not feature_service.delete_feature(db, feature_id):
        raise HTTPException(404, "Feature not found")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
