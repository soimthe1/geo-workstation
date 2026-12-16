"""The installation's map sources: the things that make the globe show ground.

Ordinary CRUD. The one thing worth saying is why this is not part of the workspace API: a
workspace is one operator's picture and can be deleted, renamed or replaced by somebody
experimenting, whereas these are a property of the machine and have to be there before any
workspace is opened. In an air-gapped install they are the only reason there is a map at all.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.map_source import (
    MapSourceCreate, MapSourceOrder, MapSourceRead, MapSourceUpdate,
)
from app.services import map_source_service as service

router = APIRouter(prefix="/map-sources", tags=["map-sources"])


@router.get("", response_model=list[MapSourceRead])
def list_all(db: Session = Depends(get_db)):
    return service.list_sources(db)


@router.post("", response_model=MapSourceRead, status_code=status.HTTP_201_CREATED)
def create(payload: MapSourceCreate, db: Session = Depends(get_db)):
    return service.create_source(db, payload)


@router.put("/{source_id}", response_model=MapSourceRead)
def update(source_id: str, payload: MapSourceUpdate, db: Session = Depends(get_db)):
    source = service.update_source(db, source_id, payload)
    if source is None:
        raise HTTPException(404, "Map source not found")
    return source


@router.post("/reorder", response_model=list[MapSourceRead])
def reorder(payload: MapSourceOrder, db: Session = Depends(get_db)):
    return service.reorder_sources(db, payload.ids)


@router.delete("/{source_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(source_id: str, db: Session = Depends(get_db)):
    if not service.delete_source(db, source_id):
        raise HTTPException(404, "Map source not found")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
