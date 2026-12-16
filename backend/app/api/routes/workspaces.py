from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.workspace import WorkspaceCreate, WorkspaceDetail, WorkspaceSummary, WorkspaceUpdate
from app.schemas.feature import FeatureSnapshot
from app.models.entities import Feature
from app.services.feature_service import _geometry_expression
from app.services import workspace_service

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


@router.get("", response_model=list[WorkspaceSummary])
def list_all(db: Session = Depends(get_db)):
    return workspace_service.list_workspaces(db)


@router.post("", response_model=WorkspaceDetail, status_code=status.HTTP_201_CREATED)
def create(payload: WorkspaceCreate, db: Session = Depends(get_db)):
    return workspace_service.create_workspace(db, payload)


@router.get("/{workspace_id}", response_model=WorkspaceDetail)
def get_one(workspace_id: str, db: Session = Depends(get_db)):
    item = workspace_service.get_workspace(db, workspace_id)
    if not item:
        raise HTTPException(404, "Workspace not found")
    return item


@router.put("/{workspace_id}", response_model=WorkspaceDetail)
def update(workspace_id: str, payload: WorkspaceUpdate, db: Session = Depends(get_db)):
    item = workspace_service.update_workspace(db, workspace_id, payload)
    if not item:
        raise HTTPException(404, "Workspace not found")
    return item


@router.delete("/{workspace_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(workspace_id: str, db: Session = Depends(get_db)):
    if not workspace_service.delete_workspace(db, workspace_id):
        raise HTTPException(404, "Workspace not found")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/{workspace_id}/features/snapshot")
def snapshot_features(workspace_id: str, payload: FeatureSnapshot, db: Session = Depends(get_db)):
    workspace = workspace_service.get_workspace(db, workspace_id)
    if not workspace:
        raise HTTPException(404, "Workspace not found")
    existing = db.query(Feature).filter(Feature.workspace_id == workspace_id, Feature.source.in_(["drawing", "model"])).all()
    for row in existing:
        db.delete(row)
    db.flush()
    for item in payload.features:
        row = Feature(
            id=item.id or None, workspace_id=workspace_id, name=item.name, source=item.source,
            geometry=_geometry_expression(item.geometry.model_dump()), properties=item.properties, style=item.style,
            timestamp=item.timestamp, valid_from=item.valid_from, valid_to=item.valid_to, temporal_type=item.temporal_type,
        )
        if row.id is None:
            from app.models.entities import uuid_str
            row.id = uuid_str()
        db.add(row)
    db.commit()
    return {"count": len(payload.features)}
