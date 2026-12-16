"""Generates the bundled glTF 2.0 model catalog.

The repository previously shipped two 900-byte placeholder cubes named "Box" and "CesiumAir",
so there was nothing recognisable to place on the map. These are still simple low-poly shapes,
but each one reads clearly at map scale and is generated here rather than downloaded, which keeps
the project usable on an air-gapped network.

Run from the repository root:  python scripts/generate_models.py
"""
from __future__ import annotations

import json
import struct
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "data" / "models"
PUBLIC_DIR = REPO_ROOT / "frontend" / "public" / "models"
THUMB_DIRS = [REPO_ROOT / "data" / "thumbnails", REPO_ROOT / "frontend" / "public" / "thumbnails"]

Vec3 = tuple[float, float, float]


class Mesh:
    """Accumulates triangles grouped by colour."""

    def __init__(self) -> None:
        self.groups: dict[tuple[float, float, float], list[Vec3]] = {}

    def tri(self, colour: Vec3, a: Vec3, b: Vec3, c: Vec3) -> None:
        self.groups.setdefault(colour, []).extend([a, b, c])

    def quad(self, colour: Vec3, a: Vec3, b: Vec3, c: Vec3, d: Vec3) -> None:
        self.tri(colour, a, b, c)
        self.tri(colour, a, c, d)

    def box(self, colour: Vec3, centre: Vec3, size: Vec3) -> None:
        cx, cy, cz = centre
        hx, hy, hz = size[0] / 2, size[1] / 2, size[2] / 2
        x0, x1 = cx - hx, cx + hx
        y0, y1 = cy - hy, cy + hy
        z0, z1 = cz - hz, cz + hz
        corners = {
            "000": (x0, y0, z0), "100": (x1, y0, z0), "110": (x1, y1, z0), "010": (x0, y1, z0),
            "001": (x0, y0, z1), "101": (x1, y0, z1), "111": (x1, y1, z1), "011": (x0, y1, z1),
        }
        c = corners
        self.quad(colour, c["001"], c["101"], c["111"], c["011"])  # top (+z)
        self.quad(colour, c["010"], c["110"], c["100"], c["000"])  # bottom
        self.quad(colour, c["000"], c["100"], c["101"], c["001"])  # front (-y)
        self.quad(colour, c["110"], c["010"], c["011"], c["111"])  # back (+y)
        self.quad(colour, c["100"], c["110"], c["111"], c["101"])  # right (+x)
        self.quad(colour, c["010"], c["000"], c["001"], c["011"])  # left (-x)

    def cylinder(self, colour: Vec3, centre: Vec3, radius: float, height: float,
                 axis: str = "z", segments: int = 16) -> None:
        import math
        cx, cy, cz = centre
        half = height / 2
        ring_a, ring_b = [], []
        for i in range(segments):
            angle = 2 * math.pi * i / segments
            u, v = radius * math.cos(angle), radius * math.sin(angle)
            if axis == "z":
                ring_a.append((cx + u, cy + v, cz - half)); ring_b.append((cx + u, cy + v, cz + half))
            elif axis == "y":
                ring_a.append((cx + u, cy - half, cz + v)); ring_b.append((cx + u, cy + half, cz + v))
            else:
                ring_a.append((cx - half, cy + u, cz + v)); ring_b.append((cx + half, cy + u, cz + v))
        cap_a = (cx, cy, cz - half) if axis == "z" else (cx, cy - half, cz) if axis == "y" else (cx - half, cy, cz)
        cap_b = (cx, cy, cz + half) if axis == "z" else (cx, cy + half, cz) if axis == "y" else (cx + half, cy, cz)
        for i in range(segments):
            j = (i + 1) % segments
            self.quad(colour, ring_a[i], ring_a[j], ring_b[j], ring_b[i])
            self.tri(colour, cap_a, ring_a[j], ring_a[i])
            self.tri(colour, cap_b, ring_b[i], ring_b[j])


def face_normal(a: Vec3, b: Vec3, c: Vec3) -> Vec3:
    ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
    vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
    nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
    length = (nx * nx + ny * ny + nz * nz) ** 0.5 or 1.0
    return (nx / length, ny / length, nz / length)


def write_glb(mesh: Mesh, path: Path) -> None:
    """Writes a self-contained binary glTF 2.0 file with flat-shaded, per-material primitives."""
    positions: list[float] = []
    normals: list[float] = []
    primitives = []
    materials = []
    accessors = []
    buffer_views = []
    offset = 0

    for colour, verts in mesh.groups.items():
        start_vertex = len(positions) // 3
        for i in range(0, len(verts), 3):
            a, b, c = verts[i], verts[i + 1], verts[i + 2]
            n = face_normal(a, b, c)
            for v in (a, b, c):
                positions.extend(v)
                normals.extend(n)
        count = len(verts)
        primitives.append((start_vertex, count, len(materials)))
        materials.append({
            "pbrMetallicRoughness": {
                "baseColorFactor": [colour[0], colour[1], colour[2], 1.0],
                "metallicFactor": 0.1,
                "roughnessFactor": 0.8,
            },
            "name": f"mat{len(materials)}",
        })

    blob = bytearray()
    blob.extend(struct.pack(f"<{len(positions)}f", *positions))
    position_bytes = len(blob)
    blob.extend(struct.pack(f"<{len(normals)}f", *normals))
    normal_bytes = len(blob) - position_bytes

    buffer_views.append({"buffer": 0, "byteOffset": 0, "byteLength": position_bytes, "target": 34962})
    buffer_views.append({"buffer": 0, "byteOffset": position_bytes, "byteLength": normal_bytes, "target": 34962})

    gltf_primitives = []
    for start_vertex, count, material in primitives:
        px = [positions[(start_vertex + k) * 3 + 0] for k in range(count)]
        py = [positions[(start_vertex + k) * 3 + 1] for k in range(count)]
        pz = [positions[(start_vertex + k) * 3 + 2] for k in range(count)]
        accessors.append({
            "bufferView": 0, "byteOffset": start_vertex * 12, "componentType": 5126,
            "count": count, "type": "VEC3",
            "min": [min(px), min(py), min(pz)], "max": [max(px), max(py), max(pz)],
        })
        accessors.append({
            "bufferView": 1, "byteOffset": start_vertex * 12, "componentType": 5126,
            "count": count, "type": "VEC3",
        })
        gltf_primitives.append({
            "attributes": {"POSITION": len(accessors) - 2, "NORMAL": len(accessors) - 1},
            "material": material, "mode": 4,
        })
        offset += count

    gltf = {
        "asset": {"version": "2.0", "generator": "geoworkstation generate_models.py"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        # glTF is Y-up; the models are authored Z-up, so the root node rotates -90 deg about X.
        "nodes": [{"mesh": 0, "rotation": [-0.7071067811865476, 0.0, 0.0, 0.7071067811865476]}],
        "meshes": [{"primitives": gltf_primitives}],
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(blob)}],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode()
    json_bytes += b" " * ((4 - len(json_bytes) % 4) % 4)
    bin_bytes = bytes(blob) + b"\x00" * ((4 - len(blob) % 4) % 4)

    total = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    with open(path, "wb") as handle:
        handle.write(struct.pack("<4sII", b"glTF", 2, total))
        handle.write(struct.pack("<I4s", len(json_bytes), b"JSON")); handle.write(json_bytes)
        handle.write(struct.pack("<I4s", len(bin_bytes), b"BIN\x00")); handle.write(bin_bytes)


# ---------------------------------------------------------------- model definitions
# Authored Z-up, nose pointing +Y, in metres.

GREY = (0.55, 0.58, 0.62)
DARK = (0.22, 0.25, 0.29)
OLIVE = (0.36, 0.40, 0.26)
SAND = (0.76, 0.70, 0.53)
GLASS = (0.24, 0.42, 0.55)
RED = (0.65, 0.22, 0.20)


def fixed_wing() -> Mesh:
    m = Mesh()
    m.cylinder(GREY, (0, 0, 0), 1.1, 16, axis="y", segments=14)      # fuselage
    m.tri(GREY, (0, 9.5, 0), (-1.1, 8, 0), (1.1, 8, 0))              # nose
    m.box(GREY, (0, 0, 0), (17, 3.2, 0.5))                           # main wing
    m.box(GREY, (0, -7, 0), (6.5, 1.8, 0.4))                         # tailplane
    m.box(GREY, (0, -7, 1.6), (0.4, 2.6, 3.0))                       # fin
    m.box(GLASS, (0, 5.2, 0.9), (1.4, 2.4, 0.9))                     # canopy
    m.cylinder(DARK, (-4.2, 0.5, -0.9), 0.65, 3.4, axis="y", segments=10)
    m.cylinder(DARK, (4.2, 0.5, -0.9), 0.65, 3.4, axis="y", segments=10)
    return m


def helicopter() -> Mesh:
    m = Mesh()
    m.cylinder(OLIVE, (0, 0.5, 0), 1.5, 8.5, axis="y", segments=14)   # cabin
    m.box(GLASS, (0, 3.6, 0.4), (2.2, 2.0, 1.6))                      # cockpit glass
    m.box(OLIVE, (0, -6.5, 0.3), (0.7, 6.0, 0.7))                     # tail boom
    m.box(OLIVE, (0, -9.2, 1.4), (0.3, 1.4, 2.2))                     # tail fin
    m.cylinder(DARK, (0, 0.5, 2.1), 0.35, 1.4, axis="z", segments=8)  # rotor mast
    m.box(DARK, (0, 0.5, 2.8), (16.0, 0.55, 0.12))                    # rotor blades
    m.box(DARK, (0, 0.5, 2.8), (0.55, 16.0, 0.12))
    m.box(DARK, (0.5, -9.2, 1.4), (0.12, 3.2, 0.4))                   # tail rotor
    m.box(DARK, (-1.6, 1.0, -1.7), (0.3, 6.5, 0.3))                   # skids
    m.box(DARK, (1.6, 1.0, -1.7), (0.3, 6.5, 0.3))
    return m


def truck() -> Mesh:
    m = Mesh()
    m.box(OLIVE, (0, -0.6, 1.1), (2.5, 6.4, 1.5))                     # cargo bed
    m.box(OLIVE, (0, 3.0, 0.9), (2.4, 2.2, 1.5))                      # cab
    m.box(GLASS, (0, 3.9, 1.5), (2.0, 0.4, 0.8))                      # windscreen
    m.box(DARK, (0, 0, -0.1), (2.6, 8.4, 0.5))                        # chassis
    for x in (-1.35, 1.35):
        for y in (2.8, -1.2, -2.9):
            m.cylinder(DARK, (x, y, -0.35), 0.7, 0.45, axis="x", segments=10)
    return m


def tank() -> Mesh:
    m = Mesh()
    m.box(SAND, (0, 0, 0.55), (3.4, 7.2, 1.1))                        # hull
    m.box(SAND, (0, -0.3, 1.5), (2.4, 3.6, 0.9))                      # turret
    m.cylinder(DARK, (0, 2.6, 1.6), 0.22, 4.6, axis="y", segments=10) # gun barrel
    for x in (-1.75, 1.75):
        m.box(DARK, (x, 0, 0.45), (0.6, 7.4, 1.0))                    # tracks
    return m


def ship() -> Mesh:
    m = Mesh()
    m.box(GREY, (0, 0, 0.9), (8.0, 34.0, 1.8))                        # hull
    m.tri(GREY, (0, 21.0, 0.9), (-4.0, 17.0, 0.9), (4.0, 17.0, 0.9))  # bow
    m.box(GREY, (0, -1.0, 2.9), (5.6, 14.0, 2.2))                     # superstructure
    m.box(GLASS, (0, 5.0, 3.4), (5.0, 1.0, 1.2))                      # bridge windows
    m.box(GREY, (0, -1.0, 5.4), (2.4, 4.0, 2.8))                      # mast block
    m.cylinder(DARK, (0, -1.0, 8.4), 0.2, 3.4, axis="z", segments=8)  # mast
    m.cylinder(DARK, (0, 13.5, 2.4), 0.35, 3.0, axis="y", segments=10)
    return m


def building() -> Mesh:
    m = Mesh()
    m.box(SAND, (0, 0, 6.0), (16.0, 12.0, 12.0))
    m.box(DARK, (0, 0, 12.3), (16.6, 12.6, 0.6))                      # roof lip
    for z in (3.0, 6.5, 10.0):                                        # window bands
        m.box(GLASS, (0, -6.05, z), (13.0, 0.2, 1.4))
        m.box(GLASS, (0, 6.05, z), (13.0, 0.2, 1.4))
    return m


def radar() -> Mesh:
    m = Mesh()
    m.box(GREY, (0, 0, 0.4), (4.0, 4.0, 0.8))                         # base
    m.cylinder(GREY, (0, 0, 2.6), 0.5, 3.6, axis="z", segments=10)    # mast
    m.box(RED, (0, 0, 5.0), (7.0, 0.5, 2.6))                          # dish panel
    m.box(DARK, (0, 0.4, 5.0), (6.6, 0.3, 2.2))
    return m


MODELS = [
    ("fixed-wing.glb", fixed_wing, "Fixed-Wing Aircraft", "air", 12.0, "aircraft"),
    ("helicopter.glb", helicopter, "Helicopter", "rotary-wing", 9.0, "aircraft"),
    ("truck.glb", truck, "Utility Truck", "vehicle", 5.0, "vehicle"),
    ("tank.glb", tank, "Armoured Vehicle", "vehicle", 5.0, "vehicle"),
    ("patrol-ship.glb", ship, "Patrol Ship", "maritime", 20.0, "vehicle"),
    ("building.glb", building, "Building", "structure", 12.0, "building"),
    ("radar.glb", radar, "Radar Station", "sensor", 6.0, "object"),
]


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)

    manifest = []
    for filename, builder, name, category, radius, thumb in MODELS:
        mesh = builder()
        target = OUT_DIR / filename
        write_glb(mesh, target)
        (PUBLIC_DIR / filename).write_bytes(target.read_bytes())
        triangles = sum(len(v) for v in mesh.groups.values()) // 3
        print(f"  {filename:18s} {target.stat().st_size:>7,} bytes  {triangles:>4} triangles")
        manifest.append({
            "id": filename.removesuffix(".glb"),
            "name": name,
            "category": category,
            "url": f"/models/{filename}",
            "thumbnail": f"/thumbnails/{thumb}.svg",
            "scale": 1.0,
            "boundingRadius": radius,
        })

    (OUT_DIR / "models.json").write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"\nWrote {len(manifest)} models to {OUT_DIR} and {PUBLIC_DIR}")


if __name__ == "__main__":
    main()
