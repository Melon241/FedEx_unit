"""Builds the Avalon Woodland Hills 3D model from scripts/avalon/build/ and exports a GLB.

Run after build_layout.py, with Blender 4.3 or later (no window opens):
  "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup \
      --python scripts/avalon/build_model.py -- public/models/avalon.glb

Objects the app looks for
  detail_<building>             one building, with its parts as children (the app joins the parts of
                                every building but the destination into one piece, for speed):
    unit_<building>_<unit>        one unit (unit_5_312)
    roof_<stack id>, label_<stack id>
    stair_b<building>             the elevator tower, the open galleries beside it and the stair
    shell_<building>              garage level under the end row, and bridges
Blender is Z-up; the glTF exporter turns that into Y-up. x runs along the plan's right, z down the
plan (towards Ventura Blvd), both in metres from the layout origin.
"""

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

argv = sys.argv[sys.argv.index("--") + 1 :]
OUT_PATH = argv[0]
BUILD = Path(__file__).resolve().parent / "build"
md = json.loads((BUILD / "model.json").read_text(encoding="utf-8"))
S = md["scale"]
OX, OY = md["origin"]
F = md["floor"]
LOFT = md["loft"]
AX0, AY0, AX1, AY1 = md["area"]

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def X(x):
    return (x - OX) * S


def Y(y):
    return -(y - OY) * S


def srgb(h):
    out = []
    for i in (1, 3, 5):
        c = int(h[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, 1.0)


def mat(name, color, rough=0.85, image=None):
    m = bpy.data.materials.new(name)
    if not m.use_nodes:
        m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = srgb(color)
    bsdf.inputs["Roughness"].default_value = rough
    m.diffuse_color = srgb(color)
    m.use_backface_culling = name not in ("PalmLeaves", "Agave", "Railing")
    if image:
        tex = m.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(BUILD / image))
        m.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return m


M = {
    "ground": mat("Ground", "#8fb47a", 0.95, "ground.jpg"),
    "digits": mat("Numbers", "#ffffff", 0.7, "digits.png"),
    # Stucco colours read off the photos
    "white": mat("StuccoWhite", "#eeeeeb"),
    "grey": mat("StuccoGrey", "#cdd0d2"),
    "bay": mat("StuccoTeal", "#3f7486"),
    "teal": mat("TowerTeal", "#2b8aa0"),
    "column": mat("Column", "#b4b7ba"),
    "base": mat("GarageWall", "#e3e3e0"),
    "sign": mat("SignWall", "#8d8b8a"),
    "dark": mat("Opening", "#24282c", 0.6),
    "door": mat("Door", "#2e3136", 0.6),
    "glass": mat("Glass", "#3f6f7a", 0.25),
    "frame": mat("Frame", "#ffffff", 0.6),
    "rail": mat("Railing", "#5d666d", 0.5),
    "roof": mat("Roof", "#f4f4f1", 0.95),
    "tile": mat("RoofGrey", "#6f6469", 0.9),
    "metal": mat("RoofUnits", "#9a9d9f", 0.7),
    "road": mat("Road", "#4b4f55", 0.95),
    "hill": mat("Hill", "#86ad6a", 0.95),
    "concrete": mat("Concrete", "#c9c7c1"),
    "tread": mat("Tread", "#bdbab3"),
    "planter": mat("Planter", "#5f6268"),
    "gravel": mat("Gravel", "#d8c5a4"),
    "leaf": mat("Leaves", "#5c9148"),
    "leaf2": mat("LeavesDark", "#43753f"),
    "conifer": mat("LeavesConifer", "#3a5f3c"),
    "autumn": mat("LeavesAutumn", "#c08a3a"),
    "hedge": mat("Hedge", "#4c7a3c"),
    "agave": mat("Agave", "#7fa05a"),
    "palm": mat("PalmLeaves", "#6f9f48"),
    "trunk": mat("Trunk", "#97795c"),
    "water": mat("Water", "#35bccb", 0.08),
    "canopy": mat("Canopy", "#26292c", 0.5),
    "wood": mat("Wood", "#c3a27c"),
    "fire": mat("Fire", "#f08a3c"),
    "cushion": mat("Cushion", "#7fb0b5"),
    "ink": mat("SignInk", "#15181a"),
    "letter": mat("SignWhite", "#ffffff", 0.5),
}


class Mesh:
    """Vertices, faces, one material per face, and plan or atlas texture coordinates."""

    def __init__(self):
        self.v, self.f, self.m, self.uv, self.slots = [], [], [], [], []

    def face(self, pts, material, uv=None):
        i = len(self.v)
        self.v += pts
        self.f.append(tuple(range(i, i + len(pts))))
        if material not in self.slots:
            self.slots.append(material)
        self.m.append(self.slots.index(material))
        self.uv.append(uv or [((p[0] / S + OX - AX0) / (AX1 - AX0), 1 - (OY - p[1] / S - AY0) / (AY1 - AY0)) for p in pts])

    def box(self, x0, y0, x1, y1, z0, z1, material, top=None, bottom=False):
        """Box in metres (x0<x1, y0<y1)."""
        a, b, c, d = (x0, y0), (x1, y0), (x1, y1), (x0, y1)
        for p, q in ((a, b), (b, c), (c, d), (d, a)):
            self.face([(*p, z0), (*q, z0), (*q, z1), (*p, z1)], material)
        self.face([(*p, z1) for p in (a, b, c, d)], top or material)
        if bottom:
            self.face([(*p, z0) for p in (d, c, b, a)], material)

    def prism(self, ring, z0, z1, side, top=None, bottom=False):
        """Upright prism from a plan ring. side may be a function of the edge (p, q), in metres."""
        pts = [(X(x), Y(y)) for x, y in ring]
        if area(pts) < 0:
            pts.reverse()
        n = len(pts)
        for i in range(n):
            p, q = pts[i], pts[(i + 1) % n]
            self.face([(*p, z0), (*q, z0), (*q, z1), (*p, z1)], side(p, q) if callable(side) else side)
        tris = tessellate_polygon([[Vector((*p, 0)) for p in pts]])
        for t in tris:
            t = list(t)
            if area([pts[k] for k in t]) < 0:
                t.reverse()
            if top is not None:
                self.face([(*pts[k], z1) for k in t], top)
            if bottom:
                self.face([(*pts[k], z0) for k in reversed(t)], "white" if callable(side) else side)

    def wallquad(self, p, q, a, b, z0, z1, out, material):
        """Flat panel on the wall from p to q (outside on the right), between distances a and b."""
        L = math.dist(p, q)
        ux, uy = (q[0] - p[0]) / L, (q[1] - p[1]) / L
        nx, ny = uy * out, -ux * out
        A = (p[0] + ux * a + nx, p[1] + uy * a + ny)
        B = (p[0] + ux * b + nx, p[1] + uy * b + ny)
        self.face([(*A, z0), (*B, z0), (*B, z1), (*A, z1)], material)

    def rail(self, pts, z=None, height=1.05, bars=5):
        """Horizontal bar railing along points (x, y) or (x, y, z) in metres, as in the courtyards."""
        for p, q in zip(pts, pts[1:]):
            L = math.dist(p[:2], q[:2])
            if L < 0.15:
                continue
            za, zb = (z, z) if z is not None else (p[2], q[2])
            ux, uy = (q[0] - p[0]) / L, (q[1] - p[1]) / L
            for k in range(bars):
                h = height * (k + 1) / bars
                t = 0.06 if k == bars - 1 else 0.035
                self.face([(p[0], p[1], za + h - t), (q[0], q[1], zb + h - t), (q[0], q[1], zb + h), (p[0], p[1], za + h)], "rail")
            o = 0.035  # flat top, so the rail shows from above
            self.face([(p[0] - uy * o, p[1] + ux * o, za + height), (p[0] + uy * o, p[1] - ux * o, za + height),
                       (q[0] + uy * o, q[1] - ux * o, zb + height), (q[0] - uy * o, q[1] + ux * o, zb + height)], "rail")
            n = max(1, round(L / 1.9))
            for k in range(n + 1):
                m = min(L - 0.03, max(0.03, k * L / n))
                c, zc = (p[0] + ux * m, p[1] + uy * m), za + (zb - za) * m / L
                self.face([(c[0] - ux * 0.03, c[1] - uy * 0.03, zc), (c[0] + ux * 0.03, c[1] + uy * 0.03, zc),
                           (c[0] + ux * 0.03, c[1] + uy * 0.03, zc + height), (c[0] - ux * 0.03, c[1] - uy * 0.03, zc + height)], "rail")

    def ramp(self, a, b, w, za, zb, low_a, low_b, material):
        """Wall with a sloping top from a to b, w thick."""
        L = math.dist(a, b)
        nx, ny = (b[1] - a[1]) / L * w / 2, -(b[0] - a[0]) / L * w / 2
        p = [(a[0] + nx, a[1] + ny), (b[0] + nx, b[1] + ny), (b[0] - nx, b[1] - ny), (a[0] - nx, a[1] - ny)]
        lo, hi = [low_a, low_b, low_b, low_a], [za, zb, zb, za]
        for i in range(4):
            j = (i + 1) % 4
            self.face([(*p[i], lo[i]), (*p[j], lo[j]), (*p[j], hi[j]), (*p[i], hi[i])], material)
        self.face([(*p[i], hi[i]) for i in range(4)], material)

    def finish(self, name):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        for s in self.slots:
            me.materials.append(M[s])
        me.polygons.foreach_set("material_index", self.m)
        # Only pictures need texture coordinates
        if "ground" in self.slots or "digits" in self.slots:
            layer = me.uv_layers.new(name="UVMap")
            layer.data.foreach_set("uv", [c for uv in self.uv for p in uv for c in p])
        # Shared corners keep the file small
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.001)
        bm.to_mesh(me)
        bm.free()
        me.update()
        o = bpy.data.objects.new(name, me)
        scene.collection.objects.link(o)
        return o


def area(p):
    return sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p))) / 2


def ccw(ring):
    pts = [(X(x), Y(y)) for x, y in ring]
    return pts if area(pts) > 0 else pts[::-1]


def inside(p, poly):
    r = False
    for i in range(len(poly)):
        (xi, yi), (xj, yj) = poly[i], poly[i - 1]
        if (yi > p[1]) != (yj > p[1]) and p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi:
            r = not r
    return r


# ---------------------------------------------------------------- hillside, roads and paths
t = md["terrain"]
Z = t["z"]
g = Mesh()


def tz(c, r):
    return Z[max(0, min(t["rows"] - 1, r))][max(0, min(t["cols"] - 1, c))]


pods = [[(x, y) for x, y in b["podium"]] for b in md["buildings"]]
for r in range(t["rows"] - 1):
    for c in range(t["cols"] - 1):
        x, y = AX0 + c * t["cell"], AY0 + r * t["cell"]
        x2, y2 = min(x + t["cell"], AX1), min(y + t["cell"], AY1)
        # Nothing to see under a building
        if any(all(inside(p, pod) for p in ((x, y), (x2, y), (x2, y2), (x, y2))) for pod in pods):
            continue
        g.face([(X(x), Y(y2), tz(c, r + 1)), (X(x2), Y(y2), tz(c + 1, r + 1)), (X(x2), Y(y), tz(c + 1, r)), (X(x), Y(y), tz(c, r))], "ground")
g.finish("ground_terrain")

def ground_z(x, y):
    """Bare ground height at a point in metres."""
    return tz(round((x / S + OX - AX0) / t["cell"]), round((OY - y / S - AY0) / t["cell"]))


# The slope behind the site and the ground round it, so the model does not end in mid air. The hill,
# and its terrace paths follow the aerial pictures; heights there are by eye.
hl = Mesh()
STEP = 12


def far_z(x, y):
    """Height beyond the plan: like its edge, with the hill climbing behind it."""
    ex, ey = min(max(x, AX0), AX1 - 1), min(max(y, AY0), AY1 - 1)
    z = tz(round((ex - AX0) / t["cell"]), round((ey - AY0) / t["cell"]))
    up = max(0.0, AY0 - y)
    side = max(0.0, AX0 - x, x - AX1)
    z += up * 0.27 * (1 - 0.35 * min(1, abs(x - 460) / 420)) + 2.2 * math.sin(x / 47) * min(1, up / 40)
    return z - min(4.0, side * 0.03) - max(0.0, y - AY1) * 0.01


for yi in range(-14, 38):
    for xi in range(-14, 78):
        x, y = AX0 + xi * STEP, AY0 + yi * STEP
        x2, y2 = x + STEP, y + STEP
        if x >= AX0 and x2 <= AX1 + STEP - 1 and y >= AY0 and y2 <= AY1 + STEP - 1:
            continue
        x2, y2 = (min(x2, AX0) if x < AX0 else x2), (min(y2, AY0) if y < AY0 else y2)
        x, y = (max(x, AX1) if x < AX1 < x2 and AY0 <= y < AY1 else x), (max(y, AY1) if y < AY1 < y2 and AX0 <= x < AX1 else y)
        street = 500 < y < 640
        hl.face([(X(x), Y(y2), far_z(x, y2)), (X(x2), Y(y2), far_z(x2, y2)), (X(x2), Y(y), far_z(x2, y)), (X(x), Y(y), far_z(x, y))],
                "road" if street and y > 540 else "hill")
for level in (105, 55):  # the two paths along the slope, and one between them
    for x in range(250, 690, 10):
        a, b = level + 5 * math.sin(x / 38), level + 5 * math.sin((x + 10) / 38)
        hl.face([(X(x), Y(a + 2.4), far_z(x, a + 2.4) + 0.25), (X(x + 10), Y(b + 2.4), far_z(x + 10, b + 2.4) + 0.25),
                 (X(x + 10), Y(b), far_z(x + 10, b) + 0.25), (X(x), Y(a), far_z(x, a) + 0.25)], "gravel")
for y in range(55, 105, 5):
    hl.face([(X(480), Y(y + 5), far_z(480, y + 5) + 0.25), (X(482.4), Y(y + 5), far_z(482, y + 5) + 0.25),
             (X(482.4), Y(y), far_z(482, y) + 0.25), (X(480), Y(y), far_z(480, y) + 0.25)], "gravel")
hl.finish("ground_hill")

p = Mesh()
for pts, rim in md["paths"]:
    q = [(X(x), Y(y), z) for x, y, z in pts]
    if area(q) < 0:
        q.reverse()
        n = len(q)
        rim = [(n - 2 - i) % n for i in rim]
    if len(q) <= 4:
        p.face(q, "ground")
    else:
        for tri in tessellate_polygon([[Vector((a[0], a[1], 0)) for a in q]]):
            tri = list(tri)
            if area([q[k] for k in tri]) < 0:
                tri.reverse()
            p.face([q[k] for k in tri], "ground")
    for i in rim:  # kerb, or a wall down to the ground where the path is higher
        a, c = q[i], q[(i + 1) % len(q)]
        la, lc = min(a[2] - 0.6, ground_z(*a[:2]) - 0.4), min(c[2] - 0.6, ground_z(*c[:2]) - 0.4)
        p.face([(a[0], a[1], la), (c[0], c[1], lc), c, a], "base" if a[2] - la > 1.2 else "concrete")
p.finish("ground_paths")


# Stairs: real steps between white side walls with a railing on top, as on Ventura Blvd
st = Mesh()
for fl in md["flights"]:
    (ax, ay), (bx, by) = (X(fl["a"][0]), Y(fl["a"][1])), (X(fl["b"][0]), Y(fl["b"][1]))
    (za, zb), w = fl["z"], min(fl["w"] * S, 2.4)
    L = math.dist((ax, ay), (bx, by))
    ux, uy = (bx - ax) / L, (by - ay) / L
    ax, ay, bx, by, L = ax - ux * 0.3, ay - uy * 0.3, bx + ux * 0.3, by + uy * 0.3, L + 0.6
    n = max(3, round((zb - za) / 0.18))
    nx, ny = uy * w / 2, -ux * w / 2
    for k in range(n):
        d0, d1, z1 = L * k / n, L * (k + 1) / n, za + (zb - za) * (k + 1) / n
        z0 = za + (zb - za) * k / n
        q = [(ax + ux * d + nx * s_, ay + uy * d + ny * s_) for d, s_ in ((d0, 1), (d1, 1), (d1, -1), (d0, -1))]
        st.face([(*c, z1) for c in q], "tread")
        st.face([(*q[3], z0), (*q[0], z0), (*q[0], z1), (*q[3], z1)], "concrete")
    for s_ in (1, -1):
        a, c = (ax + nx * s_ * 1.08, ay + ny * s_ * 1.08), (bx + nx * s_ * 1.08, by + ny * s_ * 1.08)
        la, lc = min(za, ground_z(*a)) - 0.8, min(zb, ground_z(*c)) - 0.8
        st.ramp(a, c, 0.2, za + 0.3, zb + 0.35, la, lc, "white")
        st.rail([(*a, za + 0.3), (*c, zb + 0.35)], height=0.75, bars=3)
st.finish("ground_steps")

h = Mesh()
for x0, y0, x1, y1, z in md["hedges"]:
    h.box(X(x0), Y(y1), X(x1), Y(y0), z - 0.6, z + 0.95, "hedge")
h.finish("ground_hedges")

# ---------------------------------------------------------------- planters, pools and the lounge
w = Mesh()


def agave(mesh, cx, cy, z, size):
    for k in range(9):
        a = k * 2 * math.pi / 9 + cx
        r = size * (1 if k % 2 else 0.6)
        mesh.face([(cx - 0.07 * math.sin(a), cy + 0.07 * math.cos(a), z), (cx + 0.07 * math.sin(a), cy - 0.07 * math.cos(a), z),
                   (cx + r * math.cos(a), cy + r * math.sin(a), z + size * (0.75 if k % 2 else 1.25))], "agave")


for q in md["planters"]:
    w.prism(q["p"], q["z"] - 0.4, q["z"] + 0.35, "planter", "hedge")
for b in md["buildings"]:
    for i, (x0, y0, x1, y1) in enumerate(b["planters"]):
        c = b["court"]
        x0, y0, x1, y1 = X(x0), Y(y1), X(x1), Y(y0)
        w.box(x0, y0, x1, y1, c, c + 0.75, "planter")
        w.face([(x0 + 0.16, y0 + 0.16, c + 0.76), (x1 - 0.16, y0 + 0.16, c + 0.76), (x1 - 0.16, y1 - 0.16, c + 0.76), (x0 + 0.16, y1 - 0.16, c + 0.76)], "gravel")
        n = max(1, int((x1 - x0) // 1.5))
        for k in range(n):
            agave(w, x0 + (k + 0.5) * (x1 - x0) / n, (y0 + y1) / 2, c + 0.75, 0.75 if (k + i) % 2 else 0.5)


def slab(mesh, x0, y0, x1, y1, z0, z1, material):
    """Box from plan corners."""
    mesh.box(X(min(x0, x1)), Y(max(y0, y1)), X(max(x0, x1)), Y(min(y0, y1)), z0, z1, material, bottom=True)


def canopy(mesh, x0, y0, x1, y1, z, h=2.9):
    """Black steel roof on posts, as over the pool stair."""
    slab(mesh, x0, y0, x1, y1, z + h, z + h + 0.22, "canopy")
    for x in (x0 + 0.9, x1 - 0.9):
        for y in (y0 + 0.9, y1 - 0.9):
            slab(mesh, x - 0.2, y - 0.2, x + 0.2, y + 0.2, z, z + h, "canopy")


def lounger(mesh, x, y, z, turn):
    """White pool chair with a teal head cushion; turn is the plan direction the feet point."""
    dx, dy = turn
    a, c = (x - dx * 1.7 - dy * 0.6, y - dy * 1.7 - dx * 0.6), (x + dx * 1.7 + dy * 0.6, y + dy * 1.7 + dx * 0.6)
    slab(mesh, *a, *c, z + 0.3, z + 0.4, "frame")
    a, c = (x - dx * 1.9 - dy * 0.6, y - dy * 1.9 - dx * 0.6), (x - dx * 1.1 + dy * 0.6, y - dy * 1.1 + dx * 0.6)
    slab(mesh, *a, *c, z + 0.4, z + 0.85, "cushion")


def fence(mesh, pts, z, height=1.9):
    """Upright grey slats."""
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        a, c = (X(x0), Y(y0)), (X(x1), Y(y1))
        L = math.dist(a, c)
        n = max(1, int(L / 0.3))
        ux, uy = (c[0] - a[0]) / L, (c[1] - a[1]) / L
        for k in range(n):
            m = (k + 0.5) * L / n
            q, r = (a[0] + ux * (m - 0.06), a[1] + uy * (m - 0.06)), (a[0] + ux * (m + 0.06), a[1] + uy * (m + 0.06))
            mesh.face([(*q, z), (*r, z), (*r, z + height), (*q, z + height)], "rail")
        mesh.face([(*a, z + height - 0.1), (*c, z + height - 0.1), (*c, z + height), (*a, z + height)], "rail")


def grow(ring, d):
    """Ring pushed outwards by d plan points (corners only need to look right)."""
    ring = [p for p, q in zip(ring, ring[1:] + ring[:1]) if math.dist(p, q) > 0.01]
    n, out = len(ring), []
    sgn = 1 if area(ring) > 0 else -1
    for i in range(n):
        a, b, c = ring[i - 1], ring[i], ring[(i + 1) % n]
        e1, e2 = (b[0] - a[0], b[1] - a[1]), (c[0] - b[0], c[1] - b[1])
        l1, l2 = math.hypot(*e1), math.hypot(*e2)
        n1, n2 = (e1[1] / l1 * sgn, -e1[0] / l1 * sgn), (e2[1] / l2 * sgn, -e2[0] / l2 * sgn)
        k = 1 + n1[0] * n2[0] + n1[1] * n2[1]
        out.append([b[0] + (n1[0] + n2[0]) * d / max(k, 0.3), b[1] + (n1[1] + n2[1]) * d / max(k, 0.3)])
    return out


DECK = 13.4
for q in md["water"]:
    z = q["z"]
    xs = [a[0] for a in q["p"]]
    if abs(min(xs) - 547.61) < 0.1:
        continue  # the inner outline of the spa
    if abs(min(xs) - 544.13) < 0.1:  # spa: smaller than its tiles
        w.prism(q["p"], z - 0.6, z + 0.03, "wood", "wood")
        q = {"p": [[545.2, 352.2], [552.8, 352.2], [552.8, 359.4], [545.2, 359.4]]}
    w.prism(grow(q["p"], 0.8), z - 0.2, z + 0.1, "frame", "frame")
    w.prism(q["p"], z + 0.1, z + 0.14, "water", "water")
# Main pool, from the two pool photos: chairs along the water, the stair under its black roof with
# the grey wall and slat fence, the bar wall opposite, and the two fireplaces marked on the plan
for y in (313, 317, 321, 326, 330, 338, 342):
    lounger(w, 557.2, y, DECK, (-1, 0))
for y in (327.5, 331):
    lounger(w, 541.3, y, DECK, (1, 0))
for x in (537, 541):
    lounger(w, x, 356.5, DECK, (0, -1))
for x in (548, 551.5):
    lounger(w, x, 348.2, DECK, (0, -1))
slab(w, 526.8, 331.8, 538.3, 332.6, DECK, 18.0, "sign")
slab(w, 526.8, 345.4, 538.3, 346.2, DECK, 18.0, "sign")
slab(w, 537.6, 331.8, 538.4, 346.2, DECK, 18.0, "sign")
canopy(w, 528.5, 333.5, 538.8, 344.5, 17.0, 3.4)
fence(w, [(531.8, 347), (536.5, 347), (536.5, 350.5), (531.8, 350.5)], DECK)
slab(w, 560.6, 307, 562.4, 320.5, DECK, DECK + 2.0, "sign")
canopy(w, 557.6, 306.5, 562.8, 321, DECK, 2.5)
slab(w, 536.8, 347.2, 543.2, 348.2, DECK, DECK + 1.5, "wood")
slab(w, 538.2, 348.2, 541.8, 348.3, DECK + 0.5, DECK + 0.9, "fire")
slab(w, 533.6, 371.4, 541.4, 372.6, DECK, DECK + 2.0, "wood")
slab(w, 535.0, 371.2, 540.0, 371.4, DECK + 0.6, DECK + 1.15, "dark")
slab(w, 535.4, 371.1, 539.6, 371.25, DECK + 0.62, DECK + 0.85, "fire")
for x in (542.6, 547.0):  # day beds by the fireplace
    slab(w, x, 366, x + 3.4, 369.4, DECK, DECK + 0.5, "cushion")
    slab(w, x - 0.1, 365.9, x + 3.5, 369.5, DECK + 2.1, DECK + 2.25, "grey")
    for px in (x, x + 3.2):
        for py in (366, 369.2):
            slab(w, px, py, px + 0.2, py + 0.2, DECK, DECK + 2.1, "canopy")
# Umbrella at the far end of the pool
ux_, uy_ = X(556), Y(303.5)
for k in range(8):
    a, c = k * math.pi / 4, (k + 1) * math.pi / 4
    w.face([(ux_ + 1.5 * math.cos(a), uy_ + 1.5 * math.sin(a), DECK + 2.2), (ux_ + 1.5 * math.cos(c), uy_ + 1.5 * math.sin(c), DECK + 2.2), (ux_, uy_, DECK + 2.75)], "cushion")
w.box(ux_ - 0.04, uy_ - 0.04, ux_ + 0.04, uy_ + 0.04, DECK, DECK + 2.3, "rail")
# East pool: the pavilion with the dark hip roof and the white building beside it, seen from above


def hip(mesh, x0, y0, x1, y1, z, rise, flat=0.0, material="tile"):
    """Four-sided roof over plan corners; flat keeps that share of it level at the top."""
    cx, cy, k = (x0 + x1) / 2, (y0 + y1) / 2, max(flat, 0.02)
    lo = [(X(x0), Y(y1)), (X(x1), Y(y1)), (X(x1), Y(y0)), (X(x0), Y(y0))]
    hi = [(X(cx + (x - cx) * k), Y(cy + (y - cy) * k)) for x, y in ((x0, y1), (x1, y1), (x1, y0), (x0, y0))]
    for i in range(4):
        j = (i + 1) % 4
        mesh.face([(*lo[i], z), (*lo[j], z), (*hi[j], z + rise), (*hi[i], z + rise)], material)
    mesh.face([(*q, z + rise) for q in hi], material)
    mesh.face([(*q, z) for q in reversed(lo)], "white")


pz = ground_z(X(183), Y(258))
for px in (178.5, 187):
    for py in (251, 265):
        slab(w, px - 0.4, py - 0.4, px + 0.4, py + 0.4, pz - 1, pz + 2.7, "white")
hip(w, 177, 249.5, 188.5, 266.5, pz + 2.7, 1.7)
hz = ground_z(X(162), Y(252))
slab(w, 152, 243.5, 173, 261.5, hz - 2.5, hz + 3.4, "white")
slab(w, 153, 244.5, 172, 260.5, hz + 3.4, hz + 3.45, "roof")
for k in range(4):
    slab(w, 156 + k * 3.6, 248, 158.4 + k * 3.6, 256, hz + 3.4, hz + 4.5, "metal")
# The east driveway's fence and posts, from the photo at 20458 Ventura
fence(w, [(90, 440), (106.3, 448.1)], ground_z(X(102), Y(446)), 1.7)
fence(w, [(121.4, 456.1), (136, 462)], ground_z(X(124), Y(457)), 1.7)
for px, py in ((106.3, 448.1), (121.4, 456.1)):
    slab(w, px - 1, py - 1, px + 1, py + 1, ground_z(X(px), Y(py)) - 0.5, ground_z(X(px), Y(py)) + 2.1, "sign")
w.finish("site_details")


# ---------------------------------------------------------------- trees: a few shapes, placed many times
def clump(mesh, cx, cy, cz, r, rz, material, seed):
    """Leafy clump: an icosphere pushed in and out a little."""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1)
    for v in bm.verts:
        k = 1 + 0.13 * math.sin(v.co.x * 5.1 + seed) * math.cos(v.co.y * 4.3 + seed * 2) + 0.08 * math.sin(v.co.z * 7 + seed)
        v.co = Vector((cx + v.co.x * r * k, cy + v.co.y * r * k, cz + v.co.z * rz * k))
    for fc in bm.faces:
        mesh.face([tuple(v.co) for v in fc.verts], material)
    bm.free()


def trunk(mesh, x, y, z0, z1, r, lean=0.0, sides=5):
    q = [(r * math.cos(a * 2 * math.pi / sides), r * math.sin(a * 2 * math.pi / sides)) for a in range(sides)]
    for i in range(sides):
        a, b = q[i], q[(i + 1) % sides]
        mesh.face([(x + a[0], y + a[1], z0), (x + b[0], y + b[1], z0), (x + lean + b[0] * 0.65, y + b[1] * 0.65, z1), (x + lean + a[0] * 0.65, y + a[1] * 0.65, z1)], "trunk")


def tree_shape(i):
    """A tree with a crown about one metre in radius, scaled when placed."""
    m = Mesh()
    trunk(m, 0, 0, -0.3, 1.1, 0.07)
    for k, (dx, dy, dz, r) in enumerate([(0, 0, 1.55, 0.62), (0.42, 0.1, 1.3, 0.46), (-0.3, 0.36, 1.35, 0.48), (-0.15, -0.42, 1.28, 0.46)]):
        a = i * 2.1
        clump(m, dx * math.cos(a) - dy * math.sin(a), dx * math.sin(a) + dy * math.cos(a), dz, r, r * 0.8, "leaf2" if k == 3 or (k == 1 and i % 2) else "leaf", i * 3 + k)
    return m.finish(f"tree_shape_{i}")


def palm_shape(name, h, size, fronds, r, droop):
    m = Mesh()
    lean = 0.35 if h > 8 else 0.1
    trunk(m, 0, 0, -0.4, h, r, lean)
    for ringno, (lift, length) in enumerate(((0.55, 0.85), (0.1, 1.0), (-0.35, 0.8))):
        for k in range(fronds):
            a = k * 2 * math.pi / fronds + ringno * 0.4
            ca, sa = math.cos(a), math.sin(a)
            L = size * length
            at = lambda d, dz, off: (lean + ca * d - sa * off, sa * d + ca * off, h + dz)
            wd = size * 0.16
            b0, m1, tip = at(0, 0, 0), at(L * 0.55, L * lift * 0.6, 0), at(L, L * (lift - droop), 0)
            l, rr = at(L * 0.6, L * lift * 0.6 - 0.18 * size, wd), at(L * 0.6, L * lift * 0.6 - 0.18 * size, -wd)
            for tri in ((b0, l, m1), (b0, m1, rr), (m1, l, tip), (m1, tip, rr)):
                m.face(list(tri), "palm")
    if h > 8:  # skirt of old fronds under the crown
        for k in range(6):
            a, c = k * math.pi / 3, (k + 1) * math.pi / 3
            m.face([(lean * 0.95 + 0.45 * math.cos(a), 0.45 * math.sin(a), h - 1.3), (lean * 0.95 + 0.45 * math.cos(c), 0.45 * math.sin(c), h - 1.3), (lean, 0, h + 0.1)], "trunk")
    return m.finish(name)


def conifer_shape():
    """Tall dark conifer, one metre in radius and five high, scaled when placed."""
    m = Mesh()
    trunk(m, 0, 0, -0.3, 0.6, 0.12)
    n = 9
    rings = [(0.45, 0.5), (1.0, 0.9), (0.62, 1.9), (0.8, 2.1), (0.42, 3.2), (0.52, 3.4), (0.0, 5.0)]
    for i, ((r0, z0), (r1, z1)) in enumerate(zip(rings, rings[1:])):
        for k in range(n):
            a, c = k * 2 * math.pi / n, (k + 1) * 2 * math.pi / n
            j = lambda ang, r, q: (r * (1 + 0.14 * math.sin(ang * 3 + q)) * math.cos(ang), r * (1 + 0.14 * math.sin(ang * 3 + q)) * math.sin(ang))
            q = [(*j(a, r0, i), z0), (*j(c, r0, i), z0), (*j(c, r1, i + 1), z1), (*j(a, r1, i + 1), z1)]
            m.face(q[:3] if r1 == 0 else q, "conifer")
    return m.finish("conifer_shape")


CONIFER = conifer_shape()
TREES = [tree_shape(i) for i in range(3)]
TALL = [palm_shape("palm_tall_a", 13.5, 2.1, 9, 0.24, 0.6), palm_shape("palm_tall_b", 11.5, 2.0, 9, 0.22, 0.6)]
SHORT = palm_shape("palm_short", 3.8, 1.5, 8, 0.15, 0.5)
DATE = palm_shape("palm_date", 5.2, 3.8, 11, 0.5, 0.75)


def place(shape, name, x, y, z, k=1.0, kz=None, turn=0.0):
    o = bpy.data.objects.new(name, shape.data)
    o.location, o.scale, o.rotation_euler = (x, y, z), (k, k, kz or k), (0, 0, turn)
    scene.collection.objects.link(o)


for i, (x, y, r, z) in enumerate(md["trees"]):
    rad = r * S * 0.85
    if 372 < y < 392 and x < 520 and i % 2:  # the row of tall conifers between the two front streets of buildings
        place(CONIFER, f"tree_{i}", X(x), Y(y), z, 2.6 + i % 3 * 0.35, 2.9 + i % 4 * 0.22, i * 1.7)
        continue
    place(TREES[i % 3], f"tree_{i}", X(x), Y(y), z, rad, max(rad, 2.6), i * 1.7)
# Woods round the edge of the site and scattered trees on the hill, as in the aerial pictures
spots = [(x, y, 3.4) for x in range(-60, 16, 13) for y in range(215, 500, 17)] + [(x, y, 3.2) for x in range(778, 830, 13) for y in range(170, 490, 16)]
spots += [(x, y, 3.0) for x in range(-60, 170, 19) for y in range(60, 205, 21)] + [(235 + k * 97 % 440, 20 + k * 53 % 100, 2.4) for k in range(16)]
for i, (x, y, rad) in enumerate(spots):
    x, y = x + (i * 37 % 11) - 5, y + (i * 53 % 13) - 6
    if 85 < x < 125 and y > 255:
        continue  # the east driveway
    z = far_z(x, y)
    k = rad * (0.85 + (i * 29 % 10) / 30)
    place(CONIFER if i % 7 == 3 else TREES[i % 3], f"tree_edge_{i}", X(x), Y(y), z, k * (0.7 if i % 7 == 3 else 1), k * (0.75 if i % 7 == 3 else 1.1), i * 1.3)
for i, (x, y, z) in enumerate(md["palms"]):
    in_court = any(inside((x, y), pod) for pod in pods)
    place(SHORT if in_court else TALL[i % 2], f"palm_{i}", X(x), Y(y), z, 0.95 + (i * 37 % 10) / 70, turn=i * 1.3)
for i, y in enumerate((446, 474)):  # the two date palms in front of the AVALON wall
    place(DATE, f"palm_gate_{i}", X(535.8), Y(y), ground_z(X(535.8), Y(y)), 1.0, turn=i)
for o in (*TREES, *TALL, SHORT, DATE, CONIFER):
    bpy.data.objects.remove(o)


# ---------------------------------------------------------------- numbers and signs
def number(mesh, text, cx, cy, z, size):
    """Digits flat on the roof, reading with the hill at the top."""
    wd = size * 0.62
    x0 = cx - wd * len(text) / 2
    for i, ch in enumerate(text):
        k = int(ch)
        a, b = x0 + i * wd, x0 + (i + 1) * wd
        mesh.face([(a, cy - size / 2, z), (b, cy - size / 2, z), (b, cy + size / 2, z), (a, cy + size / 2, z)], "digits",
                  [(k / 10 + 0.004, 0), ((k + 1) / 10 - 0.004, 0), ((k + 1) / 10 - 0.004, 1), (k / 10 + 0.004, 1)])


def words(mesh, text, origin, ux, size, material, depth=0.05):
    """Raised letters standing on a wall: origin is the centre, ux the direction the text runs."""
    cu = bpy.data.curves.new("t", "FONT")
    cu.body, cu.size, cu.align_x, cu.align_y, cu.resolution_u = text, size, "CENTER", "CENTER", 2
    o = bpy.data.objects.new("t", cu)
    scene.collection.objects.link(o)
    bpy.context.view_layer.update()
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    nx, ny = ux[1], -ux[0]
    for poly in me.polygons:
        pts = []
        for vi in poly.vertices:
            c = me.vertices[vi].co
            pts.append((origin[0] + ux[0] * c.x + nx * depth, origin[1] + ux[1] * c.x + ny * depth, origin[2] + c.y))
        n = Vector(pts[1]) - Vector(pts[0])
        n = n.cross(Vector(pts[2]) - Vector(pts[0]))
        mesh.face(pts if n.x * nx + n.y * ny > 0 else pts[::-1], material)
    bpy.data.objects.remove(o)


# ---------------------------------------------------------------- buildings
BACK = 1.35 / S  # how far the covered walkways go in under the floor above, plan points
TERRACE = 2.2  # depth of the street terraces in front of the top floors, plan points
STREET_STEP, COURT_STEP, STEP_DOWN = 4.4, 2.6, 1.3  # lower strips of roof along both sides of the long rows
# Rows 13-17 seen from the street, as shares of their length: end, bay, gap, teal bay, middle, and mirrored
END_PARTS = [(0.0, 0.085, "end"), (0.085, 0.205, "white"), (0.205, 0.29, "gap"), (0.29, 0.435, "bay"), (0.435, 0.565, "gap"),
             (0.565, 0.71, "bay"), (0.71, 0.795, "gap"), (0.795, 0.915, "white"), (0.915, 1.0, "end")]


def clip(ring, axis, value, keep):
    """The part of a ring on one side of a line: axis 0 for x, 1 for y; keep +1 above the value."""
    out = []
    for a, b in zip(ring, ring[1:] + ring[:1]):
        ia, ib = (a[axis] - value) * keep >= 0, (b[axis] - value) * keep >= 0
        if ia:
            out.append(a)
        if ia != ib:
            k = (value - a[axis]) / (b[axis] - a[axis])
            out.append([a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k])
    return out


def span(ring):
    xs, ys = [q[0] for q in ring], [q[1] for q in ring]
    return min(xs), min(ys), max(xs), max(ys)


def reach(ring, x0, x1, side):
    """How far a ring comes out towards one side (+1 down the plan) between two x positions."""
    ys = []
    for k in range(5):
        x = x0 + (x1 - x0) * (k + 0.5) / 5
        for a, b in zip(ring, ring[1:] + ring[:1]):
            if (a[0] > x) != (b[0] > x):
                ys.append(a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]))
    return (max if side > 0 else min)(ys)


class Wall:
    """A stretch of wall to hang windows on, from plan point p to q with the outside on the right.

    Distances along it are metres."""

    def __init__(self, mesh, p, q):
        self.m, self.p, self.q = mesh, (X(p[0]), Y(p[1])), (X(q[0]), Y(q[1]))
        self.L = math.dist(self.p, self.q)

    def panel(self, a, b, z0, z1, out, material):
        self.m.wallquad(self.p, self.q, a, b, z0, z1, out, material)

    def window(self, c, z, w=1.5, h=1.4, panes=2):
        self.panel(c - w / 2 - 0.09, c + w / 2 + 0.09, z - 0.09, z + h + 0.09, 0.03, "frame")
        for k in range(panes):
            a = c - w / 2 + k * w / panes
            self.panel(a + 0.03, a + w / panes - 0.03, z, z + h, 0.05, "glass")

    def loft(self, c, z, w=1.5):
        """Tall street window: three panes under three small ones."""
        self.panel(c - w / 2 - 0.1, c + w / 2 + 0.1, z - 0.1, z + 2.5, 0.03, "frame")
        for k in range(3):
            a = c - w / 2 + k * w / 3
            self.panel(a + 0.04, a + w / 3 - 0.04, z, z + 1.55, 0.05, "glass")
            self.panel(a + 0.04, a + w / 3 - 0.04, z + 1.67, z + 2.4, 0.05, "glass")

    def door(self, c, z, w=0.95):
        self.panel(c - w / 2, c + w / 2, z, z + 2.1, 0.04, "door")

    def lamp(self, c, z):
        self.panel(c - 0.1, c + 0.1, z, z + 0.45, 0.1, "letter")


def wall_at(mesh, x0, x1, y, side):
    """Wall along the plan's x axis, facing down the plan (side +1) or up."""
    return Wall(mesh, (x0, y), (x1, y)) if side > 0 else Wall(mesh, (x1, y), (x0, y))


def outer_edges(ring, others):
    """Edges of a ring that are outside walls (not shared with a neighbour), as metre points."""
    pts = ccw(ring)
    res = []
    for i in range(len(pts)):
        a, b = pts[i], pts[(i + 1) % len(pts)]
        L = math.dist(a, b)
        if L < 0.5:
            continue
        ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
        mid = ((a[0] + b[0]) / 2 + uy * 0.5, (a[1] + b[1]) / 2 - ux * 0.5)
        if not any(inside(mid, o) for o in others):
            res.append((a, b, L))
    return res


def side_windows(mesh, ring, others, z):
    """Windows on the outside walls of a ring that face left or right on the plan."""
    for a, c, L in outer_edges(ring, others):
        if abs(a[0] - c[0]) < 0.3 and L > 2.6:
            n = max(1, int(L // 5))
            for k in range(n):
                m = (k + 0.5) * L / n
                mesh.wallquad(a, c, m - 0.6, m + 0.6, z + 0.8, z + 2.3, 0.03, "frame")
                mesh.wallquad(a, c, m - 0.5, m + 0.5, z + 0.9, z + 2.2, 0.05, "glass")


def middle(ring):
    """Centre and size of the clear roof of a unit, ignoring the small jogs in its outline."""
    ys = sorted(q[1] for q in ring)
    cy = (ys[0] + ys[-1]) / 2
    spans = []
    for k in (0.3, 0.5, 0.7):
        y = ys[0] + (ys[-1] - ys[0]) * k
        xs = sorted(a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) for a, b in zip(ring, ring[1:] + ring[:1]) if (a[1] > y) != (b[1] > y))
        if len(xs) > 1:
            spans.append((xs[0], xs[-1]))
    lo, hi = max(a for a, _ in spans), min(b for _, b in spans)
    return (lo + hi) / 2, cy, hi - lo, ys[-1] - ys[0]


def top_body(ring, side, edge):
    """Outline of a top floor, set back behind the gallery and the street terrace."""
    far = (min if side > 0 else max)(q[1] for q in ring)
    return clip(clip(ring, 1, edge - side * BACK, -side), 1, far + side * TERRACE, side)


def high_roof(ring, side, edge):
    """The raised middle of a long row's roof; the strips on both sides of it are lower."""
    body = top_body(ring, side, edge)
    far = (min if side > 0 else max)(q[1] for q in ring)
    return clip(clip(body, 1, edge - side * (BACK + COURT_STEP), -side), 1, far + side * (TERRACE + STREET_STEP), side)


def row_unit(m, ring, others, lev, levels, top, court, side, edge, i, last=False):
    """Rows 01-05 and 18-23, from the courtyard photos: a covered walk behind columns at courtyard
    level, plain white walls with windows above it, then open galleries with bar railings.
    side is the way to the courtyard (+1 down the plan), edge the courtyard wall of the whole row."""
    x0, _, x1, _ = span(ring)
    wm = (x1 - x0) * S
    street = -side
    town = top and lev == 0  # two storeys with nothing above: a roof terrace
    for L in range(2 if town else levels):
        a, za = lev + L, court + (lev + L) * F
        sy = reach(ring, x0 + 0.3, x1 - 0.3, street)
        if a == 0:
            body = clip(ring, 1, edge - side * BACK, -side)
            m.prism(body, za, za + F, "white")
            wl = wall_at(m, x0, x1, reach(body, x0 + 0.3, x1 - 0.3, side), side)
            wl.door(wl.L * (0.28 if i % 2 else 0.72), za)
            wl.window(wl.L * (0.7 if i % 2 else 0.3), za + 0.9, min(1.2, wm * 0.3), 1.2)
            for x in (x0, x1):  # columns
                cx, cy = X(x), Y(edge - side * 0.5)
                m.box(cx - 0.22, cy - 0.26, cx + 0.22, cy + 0.26, za, za + F, "column")
            lw = wall_at(m, x0, x1, edge - side * 0.02, side)
            lw.lamp(lw.L - 0.12 if i % 2 else 0.12, za + 1.9)
            slab(m, x0 - 0.35, sy, x0 + 0.35, sy + street * 0.5, za, za + (2 * F if levels > 1 or town else F), "white")  # pilaster
        elif a == 1:
            body = ring
            m.prism(ring, za, za + F, "white", "concrete", bottom=True)
            wl = wall_at(m, x0, x1, edge, side)
            for k in (0.27, 0.73) if wm > 3.4 else (0.5,):
                wl.window(wl.L * k, za + 0.75, 1.25, 1.6)
        else:
            body = top_body(ring, side, edge)
            zb = za + F + (LOFT if top else 0)
            back_y = Y((min if side > 0 else max)(q[1] for q in body))
            # Teal along the street between the two white ends, on the Ventura rows
            teal = "bay" if side < 0 and not last else "white"
            m.prism(body, za, zb - (STEP_DOWN if top else 0), lambda p, q: teal if abs(p[1] - q[1]) < 0.02 and abs(p[1] - back_y) < 1.2 else "white", "roof")
            if top:
                m.prism(high_roof(ring, side, edge), zb - STEP_DOWN, zb, "white", "roof")
            m.prism(ring, za - 0.22, za, "white", "concrete", bottom=True)
            wl = wall_at(m, x0, x1, reach(body, x0 + 0.3, x1 - 0.3, side), side)
            wl.door(wl.L * (0.3 if i % 2 else 0.7), za)
            wl.window(wl.L * (0.72 if i % 2 else 0.28), za + 0.9, min(1.3, wm * 0.3), 1.2)
            yc = edge - side * 0.12
            if i % 3 == 1:  # stretch of solid wall with a square opening, as in the photo of 10
                k = x0 + (x1 - x0) * 0.45
                slab(m, x0, edge, k, edge - side * 0.35, za, za + F, "white")
                pw = wall_at(m, x0, k, edge, side)
                pw.panel(pw.L * 0.5 - 0.45, pw.L * 0.5 + 0.45, za + 1.0, za + 2.2, 0.02, "column")
                m.rail([(X(k), Y(yc)), (X(x1), Y(yc))], za)
                slab(m, x0, edge, x1, edge - side * BACK * 0.98, za + F - 0.2, za + F, "white")
            else:
                m.rail([(X(x0), Y(yc)), (X(x1), Y(yc))], za)
            # Street side: white terrace wall in front of the teal top floor
            slab(m, x0, sy, x1, sy + side * 0.35, za, za + 0.95, "white")
            sy = reach(body, x0 + 0.3, x1 - 0.3, street)
        sw = wall_at(m, x0, x1, sy, street)
        if a < 2:
            sw.window(sw.L * 0.5, za + 0.85, min(1.5, wm * 0.42), 1.4)
        else:  # glass doors to the terrace, and a small square window above them
            sw.window(sw.L * 0.5, za + 0.05, min(1.9, wm * 0.5), 2.1)
            if top:
                sw.window(sw.L * 0.5, za + F - 0.1, 0.75, 0.75, 1)
        if a == 1 and not town and wm > 3:  # balcony
            by = sy + street * 1.6
            slab(m, x0 + 0.8, sy, x1 - 0.8, by, za - 0.15, za + 0.02, "white")
            m.rail([(X(x0 + 0.8), Y(sy)), (X(x0 + 0.8), Y(by)), (X(x1 - 0.8), Y(by)), (X(x1 - 0.8), Y(sy))], za)
        if a >= 2 and top:  # three slim windows on the end walls
            for p, q, L in outer_edges(body, others):
                if abs(p[0] - q[0]) < 0.3 and L > 6:
                    for k in (-0.85, 0, 0.85):
                        c = L / 2 + k
                        m.wallquad(p, q, c - 0.25, c + 0.25, za + 1.0, za + 2.4, 0.04, "canopy")
        else:
            side_windows(m, body, others, za)
    if town:
        zt = court + (lev + 2) * F
        for a, c, _ in outer_edges(ring, []):
            m.rail([a, c], zt, 1.0, 4)
        return zt
    return court + (lev + levels) * F + (LOFT if top else 0)


def end_unit(m, ring, others, za, top, row):
    """Rows 13-17 on the street: tall white and teal bays with white gaps, balconies in the gaps and at
    both ends, the same from either end. row is (x0, x1) of the whole row."""
    x0, _, x1, _ = span(ring)
    far = max(reach(ring, x0 + (x1 - x0) * (k + 0.1) / 4, x0 + (x1 - x0) * (k + 0.9) / 4, 1) for k in range(4))
    front = far - 2.4
    body = clip(ring, 1, front, -1)
    zb = za + F + (LOFT if top else 0)
    m.prism(body, za, zb, "white", "roof" if top else None)
    for a, c, kind in END_PARTS:
        a, c = row[0] + (row[1] - row[0]) * a, row[0] + (row[1] - row[0]) * c
        mid, lo, hi = (a + c) / 2, max(a, x0), min(c, x1)
        if hi - lo < 0.3:
            continue
        mine = x0 <= mid < x1  # windows go in the unit that holds the middle of the bay
        if kind in ("white", "bay"):
            slab(m, lo, front - 0.1, hi, far, za, zb + (0.35 if top else 0), kind)
            if mine:
                wl, at = wall_at(m, lo, hi, far, 1), (mid - lo) * S
                wl.window(at, za + 0.7, 1.4, 1.3)
                if top:
                    wl.loft(at, za + 2.65, 1.75)
        else:
            wl, at = wall_at(m, lo, hi, front, 1), (mid - lo) * S
            slab(m, lo, front, hi, far - 0.4, za - 0.18, za, "white")
            m.rail([(X(lo), Y(far - 0.5)), (X(hi), Y(far - 0.5))], za)
            if mine:
                wl.window(at, za + 0.06, 1.5, 2.05)
                if top:
                    wl.window(at, za + F + 0.7, 0.7, 0.7, 1)
    # Courtyard side
    cw = wall_at(m, x0, x1, reach(ring, x0 + 0.4, x1 - 0.4, -1), -1)
    cw.door(cw.L * 0.28, za)
    cw.window(cw.L * 0.68, za + 0.85, 1.5, 1.3)
    side_windows(m, body, others, za)
    return zb


def end_roof(roof, ring, row, i, z):
    """Dark roofs over white flat ones: a small hip at each end, two gables, and a big hip in the
    middle. Returns the clear spot for the numbers: centre, width, depth, height."""
    x0, y0, x1, y1 = span(ring)
    L, at = row[1] - row[0], lambda k: row[0] + (row[1] - row[0]) * k
    if i in (0, 4):
        a, c = (at(0.005), at(0.105)) if i == 0 else (at(0.895), at(0.995))
        slab(roof, a, y0 + 5, c, y0 + 13, z, z + 0.5, "white")
        hip(roof, a - 0.3, y0 + 4.7, c + 0.3, y0 + 13.3, z + 0.5, 1.4)
        lo, hi = (at(0.115), x1) if i == 0 else (x0, at(0.885))
        return (lo + hi) / 2, (y0 + y1) / 2, hi - lo, y1 - y0 - 6, z
    if i in (1, 3):
        a, c = (at(0.2), at(0.3)) if i == 1 else (at(0.7), at(0.8))
        ya, yb, zr, xm = y0 + 3, y1 - 1.8, z + 1.7, (a + c) / 2
        lo, hi = z + 0.1, zr
        roof.face([(X(a), Y(yb), lo), (X(xm), Y(yb), hi), (X(xm), Y(ya), hi), (X(a), Y(ya), lo)], "tile")
        roof.face([(X(xm), Y(yb), hi), (X(c), Y(yb), lo), (X(c), Y(ya), lo), (X(xm), Y(ya), hi)], "tile")
        roof.face([(X(a), Y(yb), z - 0.1), (X(c), Y(yb), z - 0.1), (X(c), Y(yb), lo), (X(xm), Y(yb), hi), (X(a), Y(yb), lo)], "white")
        roof.face([(X(c), Y(ya), z - 0.1), (X(a), Y(ya), z - 0.1), (X(a), Y(ya), lo), (X(xm), Y(ya), hi), (X(c), Y(ya), lo)], "white")
        lo, hi = (c, x1) if i == 1 else (x0, a)
        return (lo + hi) / 2, (y0 + y1) / 2, hi - lo, y1 - y0 - 5, z
    hip(roof, at(0.4), y0 + 2.5, at(0.6), y1 - 1.6, z + 0.1, 1.9, 0.5)
    return (x0 + x1) / 2, (y0 + y1) / 2 + 0.4, (x1 - x0) * 0.5, (y1 - y0) * 0.45, z + 2.0


def big_unit(m, ring, others, z0, z1, top, col, open_wall=None, back_row=False):
    """Units 06 to 12: white and light grey walls, one balcony each. open_wall is the x of the wall
    behind the galleries beside the tower, which has a door instead of windows."""
    hill_y = max(Y(q[1]) for q in ring)

    def colour(p, q):
        """White, with the teal bay of 06 on the hill side of 9 to 12 and the teal recess by 12."""
        if back_row and col == 6 and p[1] > hill_y - 0.6 and q[1] > hill_y - 0.6:
            return "bay"
        if col == 9 and abs(p[0] - q[0]) < 0.05 and math.dist(p, q) > 1.5:
            return "bay"
        return "white"

    m.prism(ring, z0, z1, colour, "roof" if top else "concrete")
    for a, c, L in outer_edges(ring, others):
        if L < 2.2 or (open_wall is not None and abs(a[0] - open_wall) < 0.3 and abs(c[0] - open_wall) < 0.3):
            continue
        ux, uy = (c[0] - a[0]) / L, (c[1] - a[1]) / L
        n = max(1, int(L // 3.9))
        for k in range(n):
            d = (k + 0.5) * L / n
            balcony = L > 6 and k == n // 2 and col != 7
            lo, hi = (0.05, 2.1) if balcony else (0.8, 2.2)
            m.wallquad(a, c, d - 0.85, d + 0.85, z0 + lo, z0 + hi + 0.05, 0.03, "frame")
            m.wallquad(a, c, d - 0.77, d - 0.03, z0 + lo + 0.08, z0 + hi - 0.03, 0.05, "glass")
            m.wallquad(a, c, d + 0.03, d + 0.77, z0 + lo + 0.08, z0 + hi - 0.03, 0.05, "glass")
            if balcony:
                q = [(a[0] + ux * al + uy * o, a[1] + uy * al - ux * o) for al, o in ((d - 1.5, 0), (d - 1.5, 1.1), (d + 1.5, 1.1), (d + 1.5, 0))]
                m.face([(*v, z0 + 0.02) for v in q], "concrete")
                m.face([(*v, z0 - 0.2) for v in reversed(q)], "white")
                for v, r in zip(q, q[1:]):
                    m.face([(*v, z0 - 0.2), (*r, z0 - 0.2), (*r, z0 + 0.02), (*v, z0 + 0.02)], "white")
                m.rail(q, z0)


for b in md["buildings"]:
    bid, court, cf, right = b["id"], b["court"], b["courtFloor"], b["right"]
    parts = []

    def part(name, mesh):
        parts.append(mesh.finish(name))

    # Garage levels: walls down into the hill, with dark openings, and the paved courtyard on top
    pod = Mesh()
    low = min(tz(int((x - AX0) / t["cell"]), int((y - AY0) / t["cell"])) for x, y in b["podium"]) - 1.5
    pod.prism(b["podium"], min(low, court - 3), court, "base", "ground")
    pts = ccw(b["podium"])
    for i in range(len(pts)):
        a, c = pts[i], pts[(i + 1) % len(pts)]
        L = math.dist(a, c)
        if L < 2.6 or (bid == 7 and min(a[0], c[0]) > X(531) and max(a[1], c[1]) < Y(347)):
            continue  # the second is the leasing office, below
        n = max(1, round(L / 3.8))
        ux, uy = (c[0] - a[0]) / L, (c[1] - a[1]) / L
        for k in range(n):
            m = (k + 0.5) * L / n
            px, py = a[0] + ux * m, a[1] + uy * m
            gz = ground_z(px + uy * 1.5, py - ux * 1.5)
            z = court - 2.0
            while z > gz + 0.7:
                pod.wallquad(a, c, m - 1.2, m + 1.2, z, z + 1.25, 0.03, "dark")
                pod.wallquad(a, c, m - 0.04, m + 0.04, z, z + 1.25, 0.05, "base")
                z -= 3.0
    if bid == 7:
        # Leasing office and fitness center: glass along the pool, with a terrace on the roof
        lx, ex = md["leasing"], 531.5
        pod.prism([[ex - 0.5, 348.6], [ex + 0.6, 348.6], [ex + 0.6, 375.4], [ex - 0.5, 375.4]], 12.5, court, "grey", "concrete")
        lw = Wall(pod, (ex + 0.6, 375.4), (ex + 0.6, 348.6))
        for k in range(2):
            lw.panel(0.9 + k * 6.6, 6.9 + k * 6.6, 17.0, 19.1, 0.04, "canopy")
            lw.panel(1.0 + k * 6.6, 6.8 + k * 6.6, 17.1, 19.0, 0.06, "glass")
        lw.panel(1.2, 6.4, 13.6, 16.0, 0.04, "canopy")
        lw.panel(1.3, 6.3, 13.7, 15.9, 0.06, "glass")
        lw.panel(8.4, 12.6, 13.6, 16.0, 0.04, "dark")
        pod.rail([(X(lx), Y(349)), (X(ex + 0.4), Y(349)), (X(ex + 0.4), Y(375)), (X(lx), Y(375))], court)
    pod.finish(f"ground_podium_{bid}")

    shell = Mesh()
    row = next(q for q in b["wings"] if q["kind"] == "row")
    lowr = next(q for q in b["wings"] if q["kind"] == "low")
    ry, ly = max(q[1] for q in row["poly"]), min(q[1] for q in lowr["poly"])
    for wg in b["wings"]:
        if wg["kind"] == "end" and wg["floors"][0] > cf:  # this row stands on one more garage level
            shell.prism(wg["poly"], court, court + F, "white")
            x0, _, x1, _ = span(wg["poly"])
            for k in range(5):
                a, c = x0 + (x1 - x0) * k / 5, x0 + (x1 - x0) * (k + 1) / 5
                wl = wall_at(shell, a, c, reach(wg["poly"], a + 0.5, c - 0.5, 1), 1)
                wl.panel(wl.L * 0.5 - 1.3, wl.L * 0.5 + 1.3, court + 1.0, court + 2.3, 0.03, "dark")
                wl.panel(wl.L * 0.5 - 0.05, wl.L * 0.5 + 0.05, court + 1.0, court + 2.3, 0.05, "white")
    # Bridges: white beams with bar railings over the open end of the courtyard
    rx0, _, rx1, _ = span(row["poly"])
    lx0, _, lx1, _ = span(lowr["poly"])
    if bid == 7:
        lx1 = md["leasing"]
    cx0, cx1 = max(rx0, lx0), min(rx1, lx1)
    open_x = cx1 - 4.6 if right else cx0 + 1.2
    mid_x = open_x - 17 if right else open_x + 17
    levels = sorted({u["floor"] - cf for u in b["units"] if u["kind"] in ("row", "low") and u["floor"] - cf >= 2})
    for x, lv in [(open_x, lv) for lv in levels] + ([(mid_x, 2)] if bid in (9, 12) else []):
        z = court + lv * F
        slab(shell, x, ry - 0.2, x + 3.4, ly + 0.2, z - 0.6, z, "white")
        for xx in (x + 0.1, x + 3.3):
            shell.rail([(X(xx), Y(ry)), (X(xx), Y(ly))], z, 1.1)
        if lv == 2:
            for xx in (x, x + 3.4):
                for yy in (ry - 0.3, ly + 0.3):
                    slab(shell, xx - 0.45, yy - 0.5, xx + 0.45, yy + 0.5, court, z - 0.6, "column")
            if x == open_x:  # the directory sign on the column, as photographed on 9 and 10
                sw = Wall(shell, (x + 3.87, ly + 0.8), (x + 3.87, ly - 0.2)) if right else Wall(shell, (x - 0.47, ly - 0.2), (x - 0.47, ly + 0.8))
                sw.panel(0.02, 0.5, court + 1.4, court + 1.85, 0.03, "ink")
    part(f"shell_{bid}", shell)

    by_kind = {}
    for u in b["units"]:
        by_kind.setdefault((u["kind"], u["floor"]), []).append(u)
    tops = {}
    for (kind, floor), us in sorted(by_kind.items()):
        us.sort(key=lambda u: sum(q[0] for q in u["poly"]) / len(u["poly"]))
        rings = [ccw(u["poly"]) for u in us]
        for i, u in enumerate(us):
            lev, top = floor - cf, u["next"] is None
            others = [q for j, q in enumerate(rings) if j != i]
            z0 = court + lev * F
            m, ring = Mesh(), u["poly"]
            levels = 1 if top else u["next"] - floor
            if kind in ("row", "low"):
                side, edge = (1, ry) if kind == "row" else (-1, ly)
                z1 = row_unit(m, ring, others, lev, levels, top, court, side, edge, i, i in (0, len(us) - 1))
                if lev >= 2:
                    ring = high_roof(ring, side, edge)
            elif kind == "end":
                all_x = [q[0] for v in us for q in v["poly"]]
                z1 = end_unit(m, ring, others, z0, top, (min(all_x), max(all_x)))
            else:
                open_wall = None
                if u["unit"].endswith("07"):  # the galleries beside the tower are open
                    g0, _, g1, _ = b["gallery"]
                    ring = clip(ring, 0, g0 if right else g1, -1 if right else 1)
                    open_wall = X(g0 if right else g1)
                z1 = z0 + F * levels + (LOFT * 0.5 if top else 0)
                big_unit(m, ring, others, z0, z1, top, int(u["unit"][1:]), open_wall, bid >= 9)
            part(f"unit_{bid}_{u['unit']}", m)
            tops[u["unit"]] = (z1, ring, kind, top, lev)
    end_x = [q[0] for v in b["units"] if v["kind"] == "end" for q in v["poly"]]
    end_row = (min(end_x), max(end_x))
    for sk in b["stacks"]:
        ids = [str(v) for v in sk["units"]]
        z1, poly, kind, is_top, lev = tops[ids[-1]]
        if not is_top:
            continue  # another unit sits on it (9 and 12)
        roof, lab = Mesh(), Mesh()
        x0, y0, x1, y1 = span(poly)
        cx, cy, wd, dp = middle(poly)
        if kind == "end":
            cx, cy, wd, dp, z1 = end_roof(roof, poly, end_row, min(4, int(((x0 + x1) / 2 - end_row[0]) / (end_row[1] - end_row[0]) * 5)), z1)
        elif not (kind in ("row", "low") and lev == 0):
            # White parapet along the outside of each flat roof, not between neighbours
            near = [ccw(o[1]) for k, o in tops.items() if k != ids[-1] and o[2] == kind and o[3] and o[4] > 0]
            for a, c, _ in outer_edges(poly, near):
                roof.ramp(a, c, 0.24, z1 + 0.4, z1 + 0.4, z1 - 0.05, z1 - 0.05, "frame")
        if kind in ("row", "low") and lev > 0:  # a pair of slanted screens on every unit, towards the hill
            ax, ay = X(cx), Y(y0 + (y1 - y0) * 0.2)
            for k in (-0.75, 0.15):
                roof.face([(ax + k, ay - 0.8, z1), (ax + k + 0.6, ay - 0.8, z1), (ax + k + 0.6, ay + 0.2, z1 + 1.0), (ax + k, ay + 0.2, z1 + 1.0)], "metal")
                roof.face([(ax + k + 0.6, ay + 0.6, z1), (ax + k, ay + 0.6, z1), (ax + k, ay + 0.2, z1 + 1.0), (ax + k + 0.6, ay + 0.2, z1 + 1.0)], "metal")
            cy, dp = cy + dp * 0.16, dp * 0.66
        if kind == "ell":
            col = int(ids[-1][1:])
            up = -1 if col in (6, 8, 10) else 1  # raised boxes over the window bays, on the outer wall
            if col in (6, 7, 8, 9, 10):
                ey = reach(poly, cx - 2, cx + 2, up)
                bh = 1.15 if up < 0 else 0.45  # low on the courtyard side, so it does not hide the numbers
                slab(roof, cx - 3.2, ey, cx + 3.2, ey - up * 4.6, z1, z1 + bh, "white")
                slab(roof, cx - 2.7, ey - up * 0.5, cx + 2.7, ey - up * 4.1, z1 + bh, z1 + bh + 0.05, "roof")
                # Numbers keep clear of the box, more so when it stands in front of them
                cy, dp = (cy - 3.9, dp - 8.2) if up > 0 else (cy + 1.9, dp - 7.4)
                slab(roof, x0 + 1.2, cy - up * 1.5, x0 + 2.6, cy + up * 1.2, z1, z1 + 0.9, "metal")
            elif bid <= 8:  # dark hip roofs at the outer end, on 1 to 8 only
                out = 1 if (x0 + x1) / 2 > (b["gallery"][0] + b["gallery"][2]) / 2 else -1
                ex = x1 if out > 0 else x0
                if col == 11:
                    a, c = sorted((ex - out * 0.4, ex - out * 6.8))
                    slab(roof, a + 0.4, cy - 2.9, c - 0.4, cy + 2.9, z1, z1 + 0.9, "bay")
                    hip(roof, a, cy - 3.3, c, cy + 3.3, z1 + 0.9, 1.0, 0.25)
                    cx, wd = cx - out * 3.4, wd - 6.6
                else:
                    a, c = sorted((ex - out * 0.4, ex - out * 6.2))
                    slab(roof, a + 0.4, y1 - 6.4, c - 0.4, y1 - 0.9, z1, z1 + 0.6, "white")
                    hip(roof, a, y1 - 6.8, c, y1 - 0.5, z1 + 0.6, 1.4)
                    cy, dp = cy - 4.0, dp - 8.0
        if roof.f:
            part(f"roof_{sk['id']}", roof)
        size = min(2.3, wd * S * 0.9 / (3 * 0.62), dp * S * 0.96 / len(ids))
        for i, n in enumerate(ids):  # floor 1 at the bottom, like the plan
            number(lab, n, X(cx), Y(cy) + (i - (len(ids) - 1) / 2) * size * 1.04, z1 + 0.06, size)
        part(f"label_{sk['id']}", lab)

    # Teal elevator tower with its pyramid roof, number and street number; behind it the galleries with
    # a door on each floor under a white roof, and the stair (the plan draws one there in all 12)
    tw = Mesh()
    x0, y0, x1, y1 = b["tower"]
    g0, gy0, g1, gy1 = b["gallery"]
    storeys = max(int(u["floor"]) for u in b["units"]) - cf + 1
    zt = court + storeys * F + 1.6
    mid = (x0 + x1) / 2
    tw.box(X(x0), Y(y1), X(x1), Y(y0), court, zt, "teal", None)
    hip(tw, x0 - 0.5, y0 - 0.5, x1 + 0.5, y1 + 0.5, zt, 1.3)
    fx, run = (X(x1), (0, 1)) if right else (X(x0), (0, -1))
    cy = Y((y0 + y1) / 2)
    words(tw, str(bid), (fx, cy, court + 5.2), run, 1.3, "ink")
    words(tw, str(b["address"]), (fx, cy, court + 4.1), run, 1.05, "ink")
    front = Wall(tw, (x1, y1), (x1, y0)) if right else Wall(tw, (x0, y0), (x0, y1))
    k = front.L * (0.78 if right else 0.22)
    front.panel(k - 0.11, k + 0.11, court + 1.1, court + 1.75, 0.05, "frame")
    back = Wall(tw, (x0, y0), (x0, y1)) if right else Wall(tw, (x1, y1), (x1, y0))
    wall_x, rear = (g0, x0) if right else (g1, x1)
    for lv in range(storeys + 1):  # the last one is the roof over the top gallery
        z = court + lv * F
        if lv < storeys:
            back.panel(back.L * 0.5 - 0.5, back.L * 0.5 + 0.5, z + 0.02, z + 2.15, 0.04, "sign")
            back.panel(back.L * 0.5 - 0.02, back.L * 0.5 + 0.02, z + 0.02, z + 2.15, 0.06, "dark")
            door = Wall(tw, (wall_x, gy0 + 9), (wall_x, gy0)) if right else Wall(tw, (wall_x, gy0), (wall_x, gy0 + 9))
            door.door(door.L * (0.7 if right else 0.3), z, 1.0)
            door.lamp(door.L * (0.4 if right else 0.6), z + 1.7)
        if lv:
            slab(tw, mid, ry, wall_x, y0, z - 0.3, z, "white")
            slab(tw, g0, gy0, g1, ry, z - 0.3, z, "white")
            slab(tw, rear, y0, wall_x, y1, z - 0.3, z, "white")
            if lv < storeys:
                tw.rail([(X(mid), Y(ry)), (X(mid), Y(y0))], z, 1.1)
    number(tw, str(bid), X((mid + wall_x) / 2), Y((ry + y0) / 2), court + storeys * F + 0.06, 2.2)
    if b["stair"]:
        sx0, sy0, sx1, sy1 = b["stair"]
        n = 16
        for lv in range(storeys - 1):
            z = court + lv * F
            for k in range(n):
                ya, yb = Y(sy0 + (sy1 - sy0) * k / n), Y(sy0 + (sy1 - sy0) * (k + 1) / n)
                tw.box(X(sx0), yb, X(sx1), ya, z + F * (k + 1) / n - 0.22, z + F * (k + 1) / n, "tread", bottom=True)
            for x in (sx0, sx1):
                tw.rail([(X(x), Y(sy0), z), (X(x), Y(sy1), z + F)], height=1.0, bars=4)
            slab(tw, sx0, sy1, sx1, sy1 + 2.2, z + F - 0.22, z + F, "white")
        slab(tw, sx0, sy1 + 2.0, sx1, sy1 + 2.4, court, court + (storeys - 1) * F + 1.0, "white")
    part(f"stair_b{bid}", tw)

    holder = bpy.data.objects.new(f"detail_{bid}", None)
    scene.collection.objects.link(holder)
    for o in parts:
        o.parent = holder

# ---------------------------------------------------------------- walls with names on them
sg = Mesh()
# The AVALON wall, up the left of the driveway from Ventura
wx = X(533.2)
sg.box(wx - 0.4, Y(474), wx, Y(400), -0.5, 8.4, "sign", "sign")
cy = Y(461)
words(sg, "AVALON", (wx, cy, 4.2), (0, 1), 1.5, "letter")
lx = wx + 0.05
for a, c, z0, z1 in ((-0.75, 0.75, 6.65, 6.75), (-0.75, 0.75, 5.25, 5.35), (-0.75, -0.65, 5.25, 6.75), (0.65, 0.75, 5.25, 6.75)):
    sg.face([(lx, cy + a, z0), (lx, cy + c, z0), (lx, cy + c, z1), (lx, cy + a, z1)], "letter")
sg.face([(lx, cy - 0.5, 5.4), (lx, cy - 0.3, 5.4), (lx, cy + 0.5, 6.6), (lx, cy + 0.3, 6.6)], "letter")
sg.face([(lx, cy + 0.3, 5.4), (lx, cy + 0.5, 5.4), (lx, cy + 0.5, 6.6), (lx, cy + 0.3, 6.6)], "letter")
for y in range(404, 476, 3):  # hedge along its foot
    z = ground_z(X(536.4), Y(y))
    sg.box(wx + 0.4, Y(y + 3), wx + 1.5, Y(y), z - 0.5, z + 0.8, "hedge")


def street_sign(fl, number_, address):
    """Grey wall stepping up in front of a stair that climbs along the street, with the number and
    street number on it (photographed on 11, beside Villa Terraza)."""
    (x0, y0), (x1, y1) = fl["a"], fl["b"]
    za, zb = fl["z"]
    yf = max(y0, y1) + fl["w"] / 2 + 0.6
    lo, hi = min(x0, x1) - 1, max(x0, x1) + 3
    up = x1 > x0
    cuts = (0, 0.15, 0.3, 0.45, 1)  # the last, tallest part is the widest and carries the numbers
    for k in range(4):
        a, c = (lo + (hi - lo) * v if up else hi - (hi - lo) * v for v in cuts[k : k + 2])
        slab(sg, a, yf, c, yf + 0.7, za - 1.5, za + (zb - za) * (k + 1) / 4 + 1.3, "sign")
    mx = X(lo + (hi - lo) * (0.72 if up else 0.28))
    words(sg, str(number_), (mx, Y(yf + 0.7), zb + 0.45), (1, 0), 1.1, "ink")
    words(sg, str(address), (mx, Y(yf + 0.7), zb - 0.6), (1, 0), 0.95, "ink")


signs = []
for b in md["buildings"]:
    if not b["stair"]:
        continue
    sx, sy = b["stair"][0], max(q[1] for q in b["podium"])
    best = [fl for fl in md["flights"] if abs(fl["a"][1] - fl["b"][1]) < 1 and abs(fl["a"][1] - sy) < 6
            and min(abs(fl["a"][0] - sx), abs(fl["b"][0] - sx)) < 9 and fl["z"][1] - fl["z"][0] > 2]
    if best:
        street_sign(best[0], b["id"], b["address"])
        signs.append(b["id"])
sg.finish("entrance_sign")
print("street signs at", signs)

# ---------------------------------------------------------------- export
bpy.ops.export_scene.gltf(filepath=OUT_PATH, export_format="GLB", export_yup=True, export_apply=True, export_extras=False,
                          export_normals=False, export_cameras=False, export_lights=False, export_image_format="AUTO")
print(f"Exported {OUT_PATH} with {len(scene.objects)} objects, {sum(len(o.data.polygons) for o in scene.objects if o.type == 'MESH')} faces")
