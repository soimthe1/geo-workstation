"""Place search, proxied.

Every one of these endpoints answers with 200 and an explanation rather than an error status when
the index is unavailable. That is not laziness about status codes: /search is called on every
burst of typing, and a control that throws an exception while someone is mid-word produces a
console full of noise and a red banner for a condition the operator can do nothing about. The
failure belongs *under the search box*, in a sentence. Anything that wants to test availability
properly calls /status, which does report honestly.
"""

from __future__ import annotations

from fastapi import APIRouter, Query

from app.core.config import get_settings
from app.core.yaml_config import config_files
from app.schemas.geocode import GeocodePlace, GeocodeResponse, GeocodeStatus
from app.services import geocoder

router = APIRouter(prefix="/geocode", tags=["geocode"])

#: What a caller is told when no geocoder is installed. Phrased as a state of the installation,
#: not as a fault, because it is one — this application worked without a geocoder for its whole
#: life and still does.
NOT_CONFIGURED = (
    "Place search is not configured on this installation. Set geocoder.url in config/config.yaml "
    "to the address of the place index, then restart the backend."
)

DISABLED = "Place search is switched off here (geocoder.enabled is false in config/config.yaml)."


def _unavailable_detail() -> str:
    settings = get_settings()
    if not settings.geocoder_url.strip():
        return NOT_CONFIGURED
    return DISABLED


@router.get("/search", response_model=GeocodeResponse)
async def search(
    q: str = Query(default="", description="Place, address or landmark."),
    limit: int | None = Query(default=None, ge=1, le=50),
    country_codes: str | None = Query(
        default=None,
        description="Comma-separated ISO codes to bias towards. Overrides the configured value.",
    ),
):
    settings = get_settings()
    if not settings.geocoder_configured:
        return GeocodeResponse(query=q, configured=False, detail=_unavailable_detail())

    results, detail = await geocoder.search(settings, q, limit, country_codes)
    return GeocodeResponse(results=results, query=q, detail=detail)


@router.get("/reverse", response_model=GeocodeResponse)
async def reverse(
    lat: float = Query(ge=-90, le=90),
    lon: float = Query(ge=-180, le=180),
    zoom: int = Query(default=18, ge=0, le=18, description="Detail: 18 street, 10 city, 5 state."),
):
    """What is at this coordinate.

    Returned as a list of zero or one so the client has one result shape to handle. An empty list
    means nothing is named there, which over most of a glacier is the right answer rather than a
    failure — `detail` stays null in that case, and is set only when the index could not be asked.
    """
    settings = get_settings()
    if not settings.geocoder_configured:
        return GeocodeResponse(configured=False, detail=_unavailable_detail())

    place, detail = await geocoder.reverse(settings, lat, lon, zoom)
    results: list[GeocodePlace] = [place] if place else []
    return GeocodeResponse(results=results, query=f"{lat:.6f}, {lon:.6f}", detail=detail)


@router.get("/status", response_model=GeocodeStatus)
async def status():
    """Whether place search works here, and if not, exactly what to change.

    The model-server status endpoint next door exists because a failed parse and a missing
    configuration looked identical from the browser. The same trap is waiting here, with an extra
    turn of the screw: with a base file *and* a production overlay, "I set it and nothing happened"
    usually means the value went in a file that was never read. So the files that were actually
    consulted are named in the response.
    """
    settings = get_settings()
    files = [str(path) for path in config_files()]

    if not settings.geocoder_configured:
        return GeocodeStatus(
            configured=False,
            enabled=settings.geocoder_enabled,
            reachable=False,
            url=settings.geocoder_url.strip() or None,
            config_files=files,
            detail=_unavailable_detail(),
        )

    # A probe has to reach the service, so it must not be answered from the cache that /search
    # fills — otherwise "is it up?" would report the state of a minute ago.
    geocoder.clear_cache()
    results, detail = await geocoder.search(settings, "a", limit=1)
    reachable = detail is None

    return GeocodeStatus(
        configured=True,
        enabled=True,
        reachable=reachable,
        url=settings.geocoder_url.strip(),
        country_codes=settings.geocoder_country_code_list,
        limit=settings.geocoder_limit,
        config_files=files,
        detail=detail,
        # One real record, so an integrator can confirm the shape the index is returning without
        # leaving the application. Nothing here depends on its contents.
        sample=results[0].model_dump() if results else None,
    )
