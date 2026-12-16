"""The files in examples/ are what a newcomer tries first, so they must keep compiling cleanly."""
from __future__ import annotations

import json
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import scenarios

EXAMPLES = Path(__file__).resolve().parents[2] / "examples"


def test_the_example_scenario_compiles_with_no_warning():
    app = FastAPI()
    app.include_router(scenarios.router, prefix="/api")
    body = json.loads((EXAMPLES / "alpine-rescue.json").read_text(encoding="utf-8"))
    response = TestClient(app).post("/api/scenarios/validate", json=body)
    assert response.status_code == 200
    result = response.json()
    assert len(result["scenario"]["entities"]) == 3
    assert all(note["severity"] == "info" for note in result["diagnostics"]), result["diagnostics"]
    assert result["czml"], "no CZML for a valid scenario"
