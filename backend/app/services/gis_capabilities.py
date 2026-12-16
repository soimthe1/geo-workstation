from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse, urlencode, parse_qsl, urlunparse
import xml.etree.ElementTree as ET

import httpx
from fastapi import HTTPException

from app.core.config import get_settings


def _guard_url(url: str) -> None:
    """Basic SSRF guard. Private IPs are allowed only outside production for internal GIS development."""
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise HTTPException(400, "Only http/https GIS service URLs are supported")
    if not get_settings().is_production:
        return
    try:
        addresses = socket.getaddrinfo(parsed.hostname, parsed.port or 80)
        for addr in addresses:
            ip = ipaddress.ip_address(addr[4][0])
            if ip.is_loopback or ip.is_link_local:
                raise HTTPException(400, "Loopback/link-local GIS service URL is not allowed")
    except socket.gaierror as exc:
        raise HTTPException(400, f"Cannot resolve GIS service host: {exc}") from exc


def _capabilities_url(url: str, service: str) -> str:
    parsed = urlparse(url)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query.update({"service": service.upper(), "request": "GetCapabilities"})
    return urlunparse(parsed._replace(query=urlencode(query)))


def _local_name(tag: str) -> str:
    return tag.split("}")[-1]


def _text(child, name: str) -> str | None:
    for node in child.iter():
        if _local_name(node.tag) == name and node.text:
            return node.text.strip()
    return None


def parse_wms(xml_text: str) -> list[dict]:
    root = ET.fromstring(xml_text)
    layers: list[dict] = []
    for node in root.iter():
        if _local_name(node.tag) != "Layer":
            continue
        name = None
        title = None
        styles: list[str] = []
        for child in list(node):
            local = _local_name(child.tag)
            if local == "Name" and child.text:
                name = child.text.strip()
            elif local == "Title" and child.text:
                title = child.text.strip()
            elif local == "Style":
                style_name = _text(child, "Name")
                if style_name:
                    styles.append(style_name)
        if name:
            layers.append({"name": name, "title": title or name, "styles": styles})
    return layers


def parse_wfs(xml_text: str) -> list[dict]:
    root = ET.fromstring(xml_text)
    feature_types: list[dict] = []
    for node in root.iter():
        if _local_name(node.tag) != "FeatureType":
            continue
        name = _text(node, "Name")
        title = _text(node, "Title")
        default_crs = _text(node, "DefaultCRS") or _text(node, "DefaultSRS")
        if name:
            feature_types.append({"name": name, "title": title or name, "crs": default_crs})
    return feature_types


async def get_capabilities(url: str, service: str) -> dict:
    service = service.upper()
    if service not in {"WMS", "WFS", "WMTS"}:
        raise HTTPException(400, "service must be WMS, WFS, or WMTS")
    _guard_url(url)
    request_url = _capabilities_url(url, service)
    try:
        async with httpx.AsyncClient(timeout=get_settings().request_timeout_seconds, follow_redirects=True) as client:
            response = await client.get(request_url)
            response.raise_for_status()
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"GIS service request failed: {exc}") from exc
    try:
        if service == "WMS":
            items = parse_wms(response.text)
        elif service == "WFS":
            items = parse_wfs(response.text)
        else:
            items = []
            root = ET.fromstring(response.text)
            for node in root.iter():
                if _local_name(node.tag) == "Layer":
                    ident = _text(node, "Identifier")
                    title = _text(node, "Title")
                    if ident:
                        items.append({"name": ident, "title": title or ident})
    except ET.ParseError as exc:
        raise HTTPException(422, f"Invalid {service} capabilities XML") from exc
    return {"service": service, "url": url, "requestUrl": request_url, "items": items}


async def load_wfs_geojson(url: str, type_name: str, max_features: int = 5000) -> dict:
    _guard_url(url)
    parsed = urlparse(url)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query.update({
        "service": "WFS", "version": "2.0.0", "request": "GetFeature",
        "typeNames": type_name, "outputFormat": "application/json", "count": str(max_features),
    })
    request_url = urlunparse(parsed._replace(query=urlencode(query)))
    try:
        async with httpx.AsyncClient(timeout=get_settings().request_timeout_seconds, follow_redirects=True) as client:
            response = await client.get(request_url)
            response.raise_for_status()
            return response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, f"Unable to load WFS GeoJSON: {exc}") from exc
