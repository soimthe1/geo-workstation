from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.scenario import ScenarioParseRequest, ScenarioResponse, ScenarioSchema
from app.services.czml_generator import generate_czml, scenario_metrics
from app.services.llm_service import parse_scenario
from app.services.place_resolver import resolve_places
from app.services.scenario_service import delete_scenario, get_scenario, list_scenarios, save_scenario
from app.services.task_compiler import compile_scenario

router = APIRouter(prefix="/scenarios", tags=["scenarios"])


@router.get("")
def list_all(workspace_id: str | None = None, db: Session = Depends(get_db)):
    return list_scenarios(db, workspace_id)


async def _compiled(payload: ScenarioSchema) -> dict:
    """Resolves place names, compiles tasks to waypoints, then renders. The one path everything
    goes through.

    Resolution happens *before* compilation and outside it, so the compiler stays what it is: pure
    arithmetic over a document in which every position is already known. Anything a lookup has to
    say arrives as a diagnostic beside the compiler's own, in the same shape, so the panel needs no
    second notion of what a note about a plan looks like.

    Entities carrying tasks have their waypoints derived here; entities carrying only waypoints
    pass through untouched, so hand-authored plans and older saved scenarios keep working exactly
    as they did. Diagnostics travel with the response instead of being raised, so a plan with one
    bad task comes back reviewable rather than as a rejection.
    """
    resolved, lookups = await resolve_places(payload)
    result = compile_scenario(resolved)
    return {
        "scenario": result.scenario,
        "czml": generate_czml(result.scenario),
        # Lookups first: "'Matterhorn' matched a hotel" explains the compiler's next three
        # notes, and a reader who sees them the other way round has to work backwards.
        "diagnostics": [note.as_dict() for note in lookups] + result.as_dict(),
    }


@router.post("/validate", response_model=ScenarioResponse)
async def validate(payload: ScenarioSchema):
    return await _compiled(payload)


@router.post("/metrics")
async def metrics(payload: ScenarioSchema):
    resolved, _ = await resolve_places(payload)
    return scenario_metrics(compile_scenario(resolved).scenario)


@router.post("/parse", response_model=ScenarioResponse)
async def parse(payload: ScenarioParseRequest):
    return await _compiled(await parse_scenario(payload))


@router.post("", status_code=status.HTTP_201_CREATED)
def save(payload: ScenarioSchema, db: Session = Depends(get_db)):
    return save_scenario(db, payload)


@router.get("/{scenario_id}")
def get_one(scenario_id: str, db: Session = Depends(get_db)):
    item = get_scenario(db, scenario_id)
    if not item:
        raise HTTPException(404, "Scenario not found")
    return item


@router.delete("/{scenario_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete(scenario_id: str, db: Session = Depends(get_db)):
    if not delete_scenario(db, scenario_id):
        raise HTTPException(404, "Scenario not found")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
