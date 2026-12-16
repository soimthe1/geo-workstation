"""LoD1 buildings as 3D Tiles (b3dm), extruded from Overture footprints.

Heights are never invented quietly. Every building carries `height_status`:
  reported               `height` from a mapped source (OpenStreetMap, Esri Community Maps)
  modelled               `height` from a machine-learning source (e.g. Microsoft ML Buildings)
  estimated_from_floors  num_floors × 3.0 m
  unknown                no height information: a nominal block (geodata.buildings_nominal_height_m),
                         or left out when geodata.buildings_unknown_height is "skip"
and `height_source` / `base_source`, so a viewer can see why a block is the size it is.

The base is not zero. Altitude zero is the ellipsoid, ~590 m below the ground around Bern (geoid ~50 m + ~540 m), and
the DEM is a *surface* model, so sampling it inside a footprint returns the roof. The base is the
lowest DSM value on a ring 5 m outside the footprint, converted to ellipsoidal height - the ground
next to the building, as far as a DSM can say. Walls continue a few metres below it so a building
does not appear to float where the terrain mesh interpolates lower than the sample.

Geometry: each ~1 km cell is one b3dm with a local east-north-up frame (the cell's `transform` in
tileset.json), flat-shaded triangles, and a batch table carrying the properties above.
"""
from __future__ import annotations

import json
import math
import struct
from collections import defaultdict
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pyarrow.parquet as pq
import shapely
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry.polygon import orient

from .heights import Dem, Geoid

REPORTED_DATASETS = {"OpenStreetMap", "Esri Community Maps"}
FLOOR_HEIGHT_M = 3.0
SKIRT_M = 3.0
RING_M = 5.0
A, F = 6378137.0, 1 / 298.257223563
E2 = F * (2 - F)

STYLE = {"color": {"conditions": [
    ["${height_status} === 'reported'", "color('#e3e3e3')"],
    ["${height_status} === 'modelled'", "color('#b4c3d3')"],
    ["${height_status} === 'estimated_from_floors'", "color('#d6c48f')"],
    ["true", "color('#8a8a8a')"],
]}}


def ecef(lon, lat, h):
    lon, lat = np.radians(lon), np.radians(lat)
    n = A / np.sqrt(1 - E2 * np.sin(lat) ** 2)
    return np.stack([(n + h) * np.cos(lat) * np.cos(lon), (n + h) * np.cos(lat) * np.sin(lon),
                     (n * (1 - E2) + h) * np.sin(lat)], axis=-1)


def enu_frame(lon0: float, lat0: float, h0: float) -> tuple[np.ndarray, np.ndarray]:
    """(rotation ECEF->ENU as rows east,north,up ; origin ECEF)."""
    lo, la = math.radians(lon0), math.radians(lat0)
    east = np.array([-math.sin(lo), math.cos(lo), 0.0])
    north = np.array([-math.sin(la) * math.cos(lo), -math.sin(la) * math.sin(lo), math.cos(la)])
    up = np.array([math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)])
    return np.stack([east, north, up]), ecef(lon0, lat0, h0)


def classify(height, floors, sources, nominal: float) -> tuple[float | None, str, str]:
    dataset = next((s.get("dataset") for s in (sources or []) if s.get("dataset")), "unknown")
    if height is not None and height > 0:
        return float(height), ("reported" if dataset in REPORTED_DATASETS else "modelled"), f"overture:height ({dataset})"
    if floors is not None and floors > 0:
        return floors * FLOOR_HEIGHT_M, "estimated_from_floors", f"overture:num_floors x {FLOOR_HEIGHT_M} m ({dataset})"
    return (nominal if nominal > 0 else None), "unknown", "none: nominal block" if nominal > 0 else "none"


def _ring_points(poly: Polygon, lat0: float) -> tuple[np.ndarray, np.ndarray]:
    """Points on a ring RING_M metres outside the footprint (degrees)."""
    k = 1.0 / (111320.0 * max(math.cos(math.radians(lat0)), 1e-6))
    grown = poly.buffer(RING_M * k, quad_segs=2)
    # A footprint with a narrow waist can buffer into two pieces; the ring is the larger one's edge.
    ring = (max(grown.geoms, key=lambda p: p.area) if isinstance(grown, MultiPolygon) else grown).exterior
    pts = [ring.interpolate(t, normalized=True) for t in np.linspace(0, 1, 12, endpoint=False)]
    return np.array([p.x for p in pts]), np.array([p.y for p in pts])


def _mesh(poly: Polygon, bottom: float, top: float, rot: np.ndarray, origin: np.ndarray):
    """Flat-shaded triangles (positions, normals) in the cell's glTF frame (east, up, -north)."""
    poly = orient(poly, 1.0)
    tris = []
    for tri in shapely.get_parts(shapely.constrained_delaunay_triangles(poly)):
        c = np.asarray(tri.exterior.coords)[:3]
        area = (c[1, 0] - c[0, 0]) * (c[2, 1] - c[0, 1]) - (c[2, 0] - c[0, 0]) * (c[1, 1] - c[0, 1])
        tris.append(c if area > 0 else c[::-1])
    quads = []
    for ring in [poly.exterior, *poly.interiors]:
        c = np.asarray(ring.coords)
        quads.extend(zip(c[:-1], c[1:]))
    lon, lat, hgt = [], [], []
    for t in tris:                                      # roof
        for p in t:
            lon.append(p[0]); lat.append(p[1]); hgt.append(top)
    for a, b in quads:                                  # walls: (a_bot, b_bot, b_top), (a_bot, b_top, a_top)
        for (x, y), h in ((a, bottom), (b, bottom), (b, top), (a, bottom), (b, top), (a, top)):
            lon.append(x); lat.append(y); hgt.append(h)
    if not lon:
        return None
    local = (ecef(np.array(lon), np.array(lat), np.array(hgt)) - origin) @ rot.T     # east, north, up
    v = local.reshape(-1, 3, 3)
    normal = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
    normals = np.repeat(normal, 3, axis=0)
    to_gltf = lambda m: np.stack([m[:, 0], m[:, 2], -m[:, 1]], axis=1)  # noqa: E731 (y-up glTF)
    return to_gltf(local).astype(np.float32), to_gltf(normals).astype(np.float32)


def _pad(b: bytes, n: int = 8, fill: bytes = b" ") -> bytes:
    return b + fill * ((-len(b)) % n)


def b3dm(positions: np.ndarray, normals: np.ndarray, batch_ids: np.ndarray, batch: dict, count: int) -> bytes:
    pos, nrm, bid = positions.tobytes(), normals.tobytes(), batch_ids.astype(np.float32).tobytes()
    binary = pos + nrm + bid
    gltf = {
        "asset": {"version": "2.0", "generator": "geoimport"},
        "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "_BATCHID": 2}, "material": 0, "mode": 4}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "metallicFactor": 0.0,
                                                "roughnessFactor": 1.0}}],
        "buffers": [{"byteLength": len(binary)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pos), "target": 34962},
                        {"buffer": 0, "byteOffset": len(pos), "byteLength": len(nrm), "target": 34962},
                        {"buffer": 0, "byteOffset": len(pos) + len(nrm), "byteLength": len(bid), "target": 34962}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(positions), "type": "VEC3",
             "min": positions.min(axis=0).tolist(), "max": positions.max(axis=0).tolist()},
            {"bufferView": 1, "componentType": 5126, "count": len(normals), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5126, "count": len(batch_ids), "type": "SCALAR"},
        ],
    }
    jchunk = _pad(json.dumps(gltf, separators=(",", ":")).encode(), 4)
    bchunk = _pad(binary, 4, b"\0")
    glb = (struct.pack("<4sII", b"glTF", 2, 12 + 8 + len(jchunk) + 8 + len(bchunk))
           + struct.pack("<I4s", len(jchunk), b"JSON") + jchunk + struct.pack("<I4s", len(bchunk), b"BIN\0") + bchunk)
    # 3D Tiles 1.0: each table must END on an 8-byte boundary counted from the start of the file,
    # and the 28-byte header is not a multiple of 8 - so pad by absolute offset, not by length.
    header_len = 28
    ft = json.dumps({"BATCH_LENGTH": count}).encode()
    ft += b" " * ((-(header_len + len(ft))) % 8)
    bt = json.dumps(batch, separators=(",", ":"), ensure_ascii=False).encode()
    bt += b" " * ((-(header_len + len(ft) + len(bt))) % 8)
    glb = _pad(glb, 8, b"\0")
    total = header_len + len(ft) + len(bt) + len(glb)
    header = struct.pack("<4sIIIIII", b"b3dm", 1, total, len(ft), 0, len(bt), 0)
    return header + ft + bt + glb


COLUMNS = ["id", "geometry", "height", "num_floors", "is_underground", "sources", "names", "class", "subtype"]


def cell_items(rows: list[dict], *, cell_deg: float, unknown: str, nominal_m: float,
               stats: dict[str, int], keep=lambda x, y: True) -> dict[tuple[int, int], list]:
    """Overture rows -> buildings grouped by the cell their centroid falls in, heights classified.

    `keep(x, y)` filters by centroid, so a region builder reading overlapping extracts counts every
    building exactly once - in the cell that owns its centroid.
    """
    geoms = shapely.from_wkb([r["geometry"] for r in rows])
    cells: dict[tuple[int, int], list] = defaultdict(list)
    for r, g in zip(rows, geoms):
        # Owned by the bbox centre when the row carries Overture's bbox: the same point the region
        # builder filters squares and blocks by, so no building lands in two cells or none.
        b = r.get("bbox")
        c = SimpleNamespace(x=(b["xmin"] + b["xmax"]) / 2, y=(b["ymin"] + b["ymax"]) / 2) if b else g.centroid
        if not keep(c.x, c.y):
            continue
        if r["is_underground"]:
            stats["skipped_underground"] += 1
            continue
        polys = [g] if isinstance(g, Polygon) else list(g.geoms) if isinstance(g, MultiPolygon) else []
        polys = [p for p in polys if p.is_valid and p.area > 0]
        if not polys:
            stats["skipped_invalid_geometry"] += 1
            continue
        height, status, source = classify(r["height"], r["num_floors"], r["sources"],
                                          nominal_m if unknown == "nominal" else 0)
        if height is None:
            stats["skipped_unknown_height"] += 1
            continue
        stats[status] += 1
        cells[(int(math.floor(c.x / cell_deg)), int(math.floor(c.y / cell_deg)))].append((r, polys, height, status, source))
    return cells


def build_cell(cx: int, cy: int, items: list, *, cell_deg: float, dem: Dem, geoid: Geoid, uri: str):
    """One cell's buildings as (b3dm bytes, tileset child with `uri` as content), or None if empty."""
    lon0, lat0 = (cx + 0.5) * cell_deg, (cy + 0.5) * cell_deg
    # base heights for the whole cell in one vectorised DEM + geoid pass
    ring_lon, ring_lat, owner = [], [], []
    for i, (_, polys, *_rest) in enumerate(items):
        biggest = max(polys, key=lambda p: p.area)
        x, y = _ring_points(biggest, lat0)
        ring_lon.append(x); ring_lat.append(y); owner.append(np.full(len(x), i))
    rl, ra, ow = np.concatenate(ring_lon), np.concatenate(ring_lat), np.concatenate(owner)
    dsm = dem.sample(rl, ra)
    und = geoid.undulation(rl, ra)
    rot, origin = enu_frame(lon0, lat0, float(np.nanmin(dsm + und)) if np.isfinite(dsm).any() else 0.0)
    pos_parts, nrm_parts, bid_parts = [], [], []
    props: dict[str, list] = defaultdict(list)
    lo, hi = math.inf, -math.inf
    for i, (r, polys, height, status, source) in enumerate(items):
        sel = ow == i
        ground = dsm[sel] + und[sel]
        if np.isfinite(ground).any():
            base, base_source = float(np.nanmin(ground)), "dsm min on 5 m ring outside footprint + EGM2008"
        else:
            c = polys[0].centroid
            base = float(geoid.undulation(np.array([c.x]), np.array([c.y]))[0])
            base_source = "no DEM here: mean sea level (EGM2008)"
        bottom, top = base - SKIRT_M, base + height
        try:
            mesh_parts = [_mesh(p, bottom, top, rot, origin) for p in polys]
        except Exception:  # one unmeshable footprint costs that building, never its whole 1 km cell
            continue
        mesh_parts = [m for m in mesh_parts if m is not None]
        if not mesh_parts:
            continue
        batch_id = len(props["id"])
        for pos, nrm in mesh_parts:
            pos_parts.append(pos); nrm_parts.append(nrm)
            bid_parts.append(np.full(len(pos), batch_id, dtype=np.float32))
        names = r["names"] or {}
        props["id"].append(r["id"])
        props["name"].append(names.get("primary"))
        props["class"].append(r["class"] or r["subtype"])
        props["height"].append(round(height, 2))
        props["height_status"].append(status)
        props["height_source"].append(source)
        props["num_floors"].append(r["num_floors"])
        props["base_height_ellipsoid"].append(round(base, 2))
        props["base_source"].append(base_source)
        props["source_dataset"].append(next((s.get("dataset") for s in (r["sources"] or []) if s.get("dataset")), None))
        props["source_record_id"].append(next((s.get("record_id") for s in (r["sources"] or []) if s.get("record_id")), None))
        props["license"].append(next((s.get("license") for s in (r["sources"] or []) if s.get("license")), None))
        lo, hi = min(lo, bottom), max(hi, top)
    if not props["id"]:
        return None
    positions = np.concatenate(pos_parts)
    data = b3dm(positions, np.concatenate(nrm_parts), np.concatenate(bid_parts), dict(props), len(props["id"]))
    w, s = math.radians(cx * cell_deg), math.radians(cy * cell_deg)
    e, n = math.radians((cx + 1) * cell_deg), math.radians((cy + 1) * cell_deg)
    # footprints straddling the cell edge extend a little beyond it
    pad = math.radians(cell_deg * 0.5)
    box = [w - pad, s - pad, e + pad, n + pad, lo, hi]
    m = np.eye(4)
    m[:3, :3] = rot.T                                 # ENU axes as columns
    m[:3, 3] = origin
    return data, {"boundingVolume": {"region": box}, "geometricError": 0.0,
                  "content": {"uri": uri}, "transform": m.T.ravel().tolist()}


def union(regions: list[list[float]]) -> list[float]:
    return [min(r[0] for r in regions), min(r[1] for r in regions), max(r[2] for r in regions),
            max(r[3] for r in regions), min(r[4] for r in regions), max(r[5] for r in regions)]


def build(parquet: Path, dem: Dem, geoid: Geoid, out: Path, *, cell_deg: float, unknown: str,
          nominal_m: float) -> dict:
    rows = pq.read_table(parquet, columns=COLUMNS).to_pylist()
    stats: dict[str, int] = defaultdict(int)
    cells = cell_items(rows, cell_deg=cell_deg, unknown=unknown, nominal_m=nominal_m, stats=stats)
    out.mkdir(parents=True, exist_ok=True)
    (out / "cells").mkdir(exist_ok=True)
    children = []
    for (cx, cy), items in sorted(cells.items()):
        built = build_cell(cx, cy, items, cell_deg=cell_deg, dem=dem, geoid=geoid, uri=f"cells/{cx}_{cy}.b3dm")
        if built:
            (out / built[1]["content"]["uri"]).write_bytes(built[0])
            children.append(built[1])
    if not children:
        raise RuntimeError("no buildings with usable geometry in the AOI")
    tileset = {"asset": {"version": "1.0", "generator": "geoimport"},
               "properties": {"height": {}, "height_status": {}},
               "geometricError": 2000.0,
               "root": {"boundingVolume": {"region": union([c["boundingVolume"]["region"] for c in children])},
                        "geometricError": 400.0, "refine": "ADD",
                        "children": children}}
    (out / "tileset.json").write_text(json.dumps(tileset), encoding="utf-8")
    stats["cells"] = len(children)
    stats["buildings"] = sum(stats[k] for k in ("reported", "modelled", "estimated_from_floors", "unknown"))
    return dict(stats)


def check(out: Path) -> None:
    tileset = json.loads((out / "tileset.json").read_text(encoding="utf-8"))
    for child in tileset["root"]["children"]:
        p = out / child["content"]["uri"]
        if not p.is_file() or p.read_bytes()[:4] != b"b3dm":
            raise RuntimeError(f"{child['content']['uri']} missing or not a b3dm")
