import httpx
from fastapi import APIRouter
from app.core.config import get_settings
from app.services.map_config import public_map_config

router = APIRouter(prefix="/config", tags=["config"])


def _first_line(exc: Exception) -> str:
    """Short, safe description of a failure. Some exceptions stringify to an empty value."""
    text = str(exc).strip()
    lines = text.splitlines()
    return (lines[0] if lines else type(exc).__name__)[:200]


@router.get("/map")
def map_config():
    return public_map_config(get_settings())


@router.get("/llm")
async def llm_status():
    """Reports whether AI scenario authoring is available, and why not when it isn't.

    The Scenario Studio previously gave no indication of whether an LLM was configured or
    reachable, so a failed parse looked identical to a missing configuration.
    """
    settings = get_settings()
    if not settings.llm_enabled:
        return {
            "enabled": False,
            "reachable": False,
            "provider": settings.llm_provider,
            "model": settings.llm_model or None,
            "detail": "ai.default.enabled is false in config/config.yaml. Scenario Studio still works; describing a mission "
                      "returns a deterministic two-waypoint draft you can edit by hand.",
        }

    if not settings.llm_base_url or not settings.llm_model:
        return {
            "enabled": True,
            "reachable": False,
            "provider": settings.llm_provider,
            "model": settings.llm_model or None,
            "detail": "ai.default is enabled but its base_url or model is not set in config/config.yaml.",
        }

    base = settings.llm_base_url.rstrip("/")
    # Ollama exposes /api/tags; OpenAI-compatible servers expose /models.
    probe = f"{base}/api/tags" if settings.llm_provider == "ollama" else f"{base}/models"
    headers = {"Authorization": f"Bearer {settings.llm_api_key}"} if settings.llm_api_key else {}

    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.get(probe, headers=headers)
            response.raise_for_status()
            body = response.json()
    except Exception as exc:
        return {
            "enabled": True,
            "reachable": False,
            "provider": settings.llm_provider,
            "model": settings.llm_model,
            "base_url": base,
            # Some connection errors carry an empty message, so fall back to the exception type.
            "detail": f"Cannot reach the model server: {_first_line(exc)}",
        }

    if settings.llm_provider == "ollama":
        available = [m.get("name") for m in body.get("models", []) if m.get("name")]
    else:
        available = [m.get("id") for m in body.get("data", []) if m.get("id")]

    configured_present = any(
        name == settings.llm_model or name.split(":")[0] == settings.llm_model.split(":")[0]
        for name in available
    )
    return {
        "enabled": True,
        "reachable": True,
        "provider": settings.llm_provider,
        "model": settings.llm_model,
        "base_url": base,
        "available_models": available[:50],
        "model_present": configured_present,
        "detail": None if configured_present
                  else f"The server is reachable but does not list '{settings.llm_model}'.",
    }
