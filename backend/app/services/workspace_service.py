from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.entities import Bookmark, Layer, Overlay, Scenario, Workspace
from app.schemas.workspace import WorkspaceCreate, WorkspaceUpdate


def _serialize(workspace: Workspace) -> dict:
    return {
        "id": workspace.id,
        "name": workspace.name,
        "description": workspace.description,
        "camera": workspace.camera or {},
        "settings": workspace.settings or {},
        "created_at": workspace.created_at,
        "updated_at": workspace.updated_at,
        "overlays": [
            {"id": x.id, "name": x.name, "visible": x.visible, "sort_order": x.sort_order, "metadata": x.metadata_json or {}}
            for x in sorted(workspace.overlays, key=lambda v: v.sort_order)
        ],
        "layers": [
            {"id": x.id, "name": x.name, "layer_type": x.layer_type, "overlay_id": x.overlay_id,
             "visible": x.visible, "opacity": x.opacity, "sort_order": x.sort_order,
             "config": x.config or {}, "metadata": x.metadata_json or {}}
            for x in sorted(workspace.layers, key=lambda v: v.sort_order)
        ],
        "bookmarks": [
            {"id": x.id, "name": x.name, "longitude": x.longitude, "latitude": x.latitude,
             "altitude": x.altitude, "heading": x.heading, "pitch": x.pitch, "roll": x.roll,
             "scene_mode": x.scene_mode, "active_layers": x.active_layers or []}
            for x in workspace.bookmarks
        ],
        "scenarios": [
            {"id": x.id, "name": x.name, "start_time": x.start_time, "end_time": x.end_time, "status": x.status}
            for x in workspace.scenarios
        ],
    }


def list_workspaces(db: Session) -> list[Workspace]:
    return list(db.scalars(select(Workspace).order_by(Workspace.updated_at.desc())).all())


def get_workspace(db: Session, workspace_id: str) -> dict | None:
    workspace = db.get(Workspace, workspace_id)
    return _serialize(workspace) if workspace else None


def _replace_children(db: Session, workspace: Workspace, payload: WorkspaceCreate) -> None:
    # Remove layers before overlays. `layers.overlay_id` carries a foreign key but there is no
    # Overlay <-> Layer ORM relationship, so SQLAlchemy cannot derive an order for these two
    # mappers on its own and would otherwise DELETE the overlay while a layer still points at it.
    workspace.layers.clear()
    workspace.bookmarks.clear()
    db.flush()
    workspace.overlays.clear()
    db.flush()

    overlay_id_map: dict[str, str] = {}
    for item in payload.overlays:
        row = Overlay(
            id=item.id or None, name=item.name, visible=item.visible,
            sort_order=item.sort_order, metadata_json=item.metadata,
        )
        if row.id is None:
            from app.models.entities import uuid_str
            row.id = uuid_str()
        workspace.overlays.append(row)
        if item.id:
            overlay_id_map[item.id] = row.id

    # Overlays must be written before the layers that reference them.
    #
    # `layers.overlay_id` is a plain column with a foreign key; there is no Overlay <-> Layer
    # ORM relationship, so SQLAlchemy's unit of work has no dependency edge between the two
    # mappers and is free to emit the layer INSERT first. It does, which made every workspace
    # save carrying both overlays and layers fail on layers_overlay_id_fkey.
    db.flush()
    known_overlay_ids = {row.id for row in workspace.overlays}

    for item in payload.layers:
        overlay_id = overlay_id_map.get(item.overlay_id or "", item.overlay_id)
        if overlay_id is not None and overlay_id not in known_overlay_ids:
            # The layer points at an overlay that no longer exists in this payload. Detach it
            # rather than failing the entire save; the client shows such layers under the
            # default operational group.
            overlay_id = None
        row = Layer(
            id=item.id or None, name=item.name, layer_type=item.layer_type, overlay_id=overlay_id,
            visible=item.visible, opacity=item.opacity, sort_order=item.sort_order,
            config=item.config, metadata_json=item.metadata,
        )
        if row.id is None:
            from app.models.entities import uuid_str
            row.id = uuid_str()
        workspace.layers.append(row)

    for item in payload.bookmarks:
        row = Bookmark(**item.model_dump(exclude={"id"}))
        if item.id:
            row.id = item.id
        workspace.bookmarks.append(row)


def create_workspace(db: Session, payload: WorkspaceCreate) -> dict:
    workspace = Workspace(
        name=payload.name, description=payload.description,
        camera=payload.camera.model_dump(), settings=payload.settings,
    )
    db.add(workspace)
    db.flush()
    _replace_children(db, workspace, payload)
    db.commit()
    db.refresh(workspace)
    return _serialize(workspace)


def update_workspace(db: Session, workspace_id: str, payload: WorkspaceUpdate) -> dict | None:
    workspace = db.get(Workspace, workspace_id)
    if not workspace:
        return None
    workspace.name = payload.name
    workspace.description = payload.description
    workspace.camera = payload.camera.model_dump()
    workspace.settings = payload.settings
    _replace_children(db, workspace, payload)
    db.commit()
    db.refresh(workspace)
    return _serialize(workspace)


def delete_workspace(db: Session, workspace_id: str) -> bool:
    workspace = db.get(Workspace, workspace_id)
    if not workspace:
        return False
    db.delete(workspace)
    db.commit()
    return True
