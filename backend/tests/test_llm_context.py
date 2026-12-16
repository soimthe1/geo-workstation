"""Binding what the model referred to onto what the workspace actually contains.

The model is handed ids and told to use them. It will sometimes pick the wrong one, invent one, or
forget to copy a symbol code across. None of that should reach the globe as a broken entity, so
every reference is checked against the context rather than trusted.
"""
from app.services.llm_service import resolve_context

CONTEXT = {
    "models": [
        {"id": "model-heli", "name": "Helicopter", "category": "air", "file_url": "/assets/models/heli.glb"},
        {"id": "model-tank", "name": "Tank", "category": "ground", "file_url": "/assets/models/tank.glb"},
    ],
    "symbols": [
        {"id": "symbol-a", "designation": "A", "sidc": "SFGPUCI---AF---",
         "longitude": 8.3, "latitude": 46.3},
        {"id": "symbol-b", "designation": "B", "sidc": "SHGPUCA---E----",
         "longitude": 9.0, "latitude": 46.0},
    ],
}


def entity(**overrides):
    base = {"id": "e1", "name": "Thing", "model_id": None, "waypoints": []}
    base.update(overrides)
    return {"entities": [base]}


def only(parsed):
    return parsed["entities"][0]


def test_a_known_model_id_gets_its_catalogue_url():
    result = only(resolve_context(entity(model_id="model-heli"), CONTEXT))
    assert result["model_url"] == "/assets/models/heli.glb"


def test_the_url_comes_from_the_catalogue_not_from_the_model():
    # A model that supplies its own URL must not be able to point the app at anything it likes.
    result = only(resolve_context(
        entity(model_id="model-tank", model_url="http://evil.example/x.glb"), CONTEXT))
    assert result["model_url"] == "/assets/models/tank.glb"


def test_an_invented_model_id_is_dropped_rather_than_rendered():
    result = only(resolve_context(entity(model_id="model-that-does-not-exist"), CONTEXT))
    assert result["model_id"] is None
    assert result["model_url"] is None


def test_no_model_stays_no_model():
    result = only(resolve_context(entity(), CONTEXT))
    assert result["model_id"] is None


def test_an_entity_named_after_a_placed_symbol_inherits_its_code():
    result = only(resolve_context(entity(name="A"), CONTEXT))
    assert result["symbol"] == "SFGPUCI---AF---"
    assert result["metadata"]["fromSymbol"] == "symbol-a"


def test_matching_a_designation_ignores_case_and_padding():
    result = only(resolve_context(entity(name="  b  "), CONTEXT))
    assert result["metadata"]["fromSymbol"] == "symbol-b"
    assert result["symbol"] == "SHGPUCA---E----"


def test_an_explicit_symbol_reference_is_honoured():
    result = only(resolve_context(
        entity(name="Lead vehicle", metadata={"fromSymbol": "symbol-b"}), CONTEXT))
    assert result["symbol"] == "SHGPUCA---E----"


def test_a_symbol_the_model_chose_itself_is_not_overwritten():
    # If the model picked a code deliberately, binding to a placed symbol must not undo that.
    result = only(resolve_context(entity(name="A", symbol="SNGPUCI--------"), CONTEXT))
    assert result["symbol"] == "SNGPUCI--------"


def test_an_unrelated_name_binds_to_nothing():
    result = only(resolve_context(entity(name="Convoy 7"), CONTEXT))
    assert "fromSymbol" not in result.get("metadata", {})
    assert not result.get("symbol")


def test_an_empty_context_changes_nothing():
    result = only(resolve_context(entity(name="A", model_id="model-heli"), {}))
    assert result["model_id"] is None
    assert "fromSymbol" not in result["metadata"]


def test_malformed_context_entries_are_ignored_rather_than_crashing():
    messy = {"models": [None, "nonsense", {"id": "model-tank", "file_url": "/t.glb"}],
             "symbols": ["x", {"no_id": True}]}
    result = only(resolve_context(entity(model_id="model-tank"), messy))
    assert result["model_url"] == "/t.glb"
