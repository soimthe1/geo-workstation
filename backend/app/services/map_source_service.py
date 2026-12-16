"""Reading and writing the installation's map sources.

Small enough to be obvious, and separate from the route so that the ordering rule — which is the
only piece with a decision in it — can be tested without a web server.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.entities import MapSource
from app.schemas.map_source import MapSourceCreate, MapSourceUpdate


def list_sources(db: Session) -> list[MapSource]:
    """Every source, bottom of the stack first.

    `sort_order` then name, so two sources that were never explicitly ordered still come back in a
    stable order rather than whatever the database felt like. A list that reshuffles between page
    loads is the kind of thing that makes an operator distrust the whole panel.
    """
    return list(db.scalars(select(MapSource).order_by(MapSource.sort_order, MapSource.name)))


def get_source(db: Session, source_id: str) -> MapSource | None:
    return db.get(MapSource, source_id)


def create_source(db: Session, payload: MapSourceCreate) -> MapSource:
    source = MapSource(**payload.model_dump())
    # A new source goes on top of the stack unless the caller said otherwise, which is what
    # "I just added this and I want to see it" means.
    if not payload.sort_order:
        source.sort_order = _next_order(db)
    db.add(source)
    db.commit()
    db.refresh(source)
    return source


def update_source(db: Session, source_id: str, payload: MapSourceUpdate) -> MapSource | None:
    source = db.get(MapSource, source_id)
    if source is None:
        return None
    # `exclude_unset` rather than `exclude_none`: a client that deliberately sends visible=false
    # must not be confused with one that did not mention visibility at all.
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(source, field, value)
    db.commit()
    db.refresh(source)
    return source


def delete_source(db: Session, source_id: str) -> bool:
    source = db.get(MapSource, source_id)
    if source is None:
        return False
    db.delete(source)
    db.commit()
    return True


def reorder_sources(db: Session, ids: list[str]) -> list[MapSource]:
    """Applies a new draw order.

    Ids the caller did not mention keep their place *after* the ones it did, rather than being
    silently moved to the bottom. A panel that lists a filtered subset and reorders within it
    would otherwise reshuffle everything the operator could not see.
    """
    positions = {source_id: index for index, source_id in enumerate(ids)}
    sources = list_sources(db)
    tail = len(positions)

    for source in sources:
        if source.id in positions:
            source.sort_order = positions[source.id]
        else:
            source.sort_order = tail
            tail += 1

    db.commit()
    return list_sources(db)


def _next_order(db: Session) -> int:
    existing = list_sources(db)
    return (max((source.sort_order for source in existing), default=-1)) + 1
