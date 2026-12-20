"""Builds the Avalon Woodland Hills 3D model from scripts/avalon/build/ and exports a GLB.

Run after build_layout.py, with Blender 4.3 or later (no window opens):
  "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup \
      --python scripts/avalon/build_model.py -- public/models/avalon.glb [preview.png]

Objects the app looks for
  detail_<building>             one building, with its parts as children (the app joins the parts of
                                every building but the destination into one piece, for speed):
    unit_<building>_<unit>        one unit (unit_5_312)
    roof_<stack id>, label_<stack id>
    stair_b<building>             the lift and stair tower
    shell_<building>              garage level, railings, windows that belong to no unit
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
PREVIEW = argv[1] if len(argv) > 1 else None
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
    m.use_backface_culling = name not in ("PalmLeaves", "LeavesDark")
    if image:
        tex = m.node_tree.nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(str(BUILD / image))
        m.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return m


M = {
    "ground": mat("Ground", "#8fb47a", 0.95, "ground.jpg"),
    "digits": mat("Numbers", "#ffffff", 0.7, "digits.png"),
    "white": mat("StuccoWhite", "#e2dfd7"),
    "grey": mat("StuccoGrey", "#b9bab8"),
    "teal": mat("StuccoTeal", "#3f7788"),
    "base": mat("GarageWall", "#d9d8d3"),
    "sign": mat("SignWall", "#8f8d8b"),
    "dark": mat("Opening", "#23272b", 0.6),
    "glass": mat("Glass", "#4f7f86", 0.25),
    "frame": mat("Frame", "#f4f4f2", 0.6),
    "rail": mat("Railing", "#5c6468", 0.5),
    "roof": mat("Roof", "#cfccc4", 0.95),
    "tile": mat("RoofGrey", "#8b8782", 0.9),
    "concrete": mat("Concrete", "#b9b4aa"),
    "tread": mat("Tread", "#d8d4ca"),
    "planter": mat("Planter", "#77757a"),
    "leaf": mat("Leaves", "#4f8a45"),
    "leaf2": mat("LeavesDark", "#3c7440"),
    "palm": mat("PalmLeaves", "#5d9a4a"),
    "trunk": mat("Trunk", "#8a7258"),
    "water": mat("Water", "#36b3d6", 0.08),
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
        """Upright prism from a plan ring. side may be a function of the edge index."""
        pts = [(X(x), Y(y)) for x, y in ring]
        if area(pts) < 0:
            pts.reverse()
        n = len(pts)
        for i in range(n):
            p, q = pts[i], pts[(i + 1) % n]
            self.face([(*p, z0), (*q, z0), (*q, z1), (*p, z1)], side)
        tris = tessellate_polygon([[Vector((*p, 0)) for p in pts]])
        for t in tris:
            t = list(t)
            if area([pts[k] for k in t]) < 0:
                t.reverse()
            if top is not None:
                self.face([(*pts[k], z1) for k in t], top)
            if bottom:
                self.face([(*pts[k], z0) for k in reversed(t)], side)

    def wallquad(self, p, q, a, b, z0, z1, out, material):
        """Flat panel on the wall from p to q (outside on the right), between distances a and b."""
        L = math.dist(p, q)
        ux, uy = (q[0] - p[0]) / L, (q[1] - p[1]) / L
        nx, ny = uy * out, -ux * out
        A = (p[0] + ux * a + nx, p[1] + uy * a + ny)
        B = (p[0] + ux * b + nx, p[1] + uy * b + ny)
        self.face([(*A, z0), (*B, z0), (*B, z1), (*A, z1)], material)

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

cells = {(c, r): z for c, r, z in md["paths"]}
stair_cells = {tuple(q) for q in md["stairs"]}
p = Mesh()


def corner(c, r, own):
    zs = [cells[k] for k in ((c, r), (c - 1, r), (c, r - 1), (c - 1, r - 1)) if k in cells and abs(cells[k] - own) < 1.2]
    return sum(zs) / len(zs)


for (c, r), z in cells.items():
    if (c, r) in stair_cells:
        continue
    x, y = AX0 + c, AY0 + r
    q = [(X(x), Y(y + 1), corner(c, r + 1, z)), (X(x + 1), Y(y + 1), corner(c + 1, r + 1, z)),
         (X(x + 1), Y(y), corner(c + 1, r, z)), (X(x), Y(y), corner(c, r, z))]
    p.face(q, "ground")
    for (dc, dr), (i, j) in {(0, 1): (0, 1), (1, 0): (1, 2), (0, -1): (2, 3), (-1, 0): (3, 0)}.items():
        nb = cells.get((c + dc, r + dr))
        if nb is None or nb < z - 1.2 or (c + dc, r + dr) in stair_cells:
            a, b = q[i], q[j]
            low = 0.9 if nb is None else z - nb + 0.3 if nb < z else 0.9
            p.face([(a[0], a[1], a[2] - low), (b[0], b[1], b[2] - low), b, a], "concrete")
p.finish("ground_paths")

st = Mesh()
for x0, y0, x1, y1, z in md["steps"]:
    a, b = (X(x0), Y(y0)), (X(x1), Y(y1))
    if abs(a[0] - b[0]) > abs(a[1] - b[1]):  # tread runs left to right
        lo, hi = sorted((a[0], b[0]))
        st.box(lo, a[1] - 0.2, hi, a[1] + 0.2, z - 0.7, z + 0.04, "tread")
    else:
        lo, hi = sorted((a[1], b[1]))
        st.box(a[0] - 0.2, lo, a[0] + 0.2, hi, z - 0.7, z + 0.04, "tread")
st.finish("ground_steps")

# ---------------------------------------------------------------- water, planters, trees
w = Mesh()
for q in md["water"]:
    w.prism(q["p"], q["z"], q["z"] + 0.12, "water", "water")
for q in md["planters"]:
    w.prism(q["p"], q["z"], q["z"] + 0.65, "planter", "leaf2")
    xs, ys = [a[0] for a in q["p"]], [a[1] for a in q["p"]]
    n = max(1, int((max(xs) - min(xs)) / 2.5))
    for i in range(n):
        cx = X(min(xs) + (i + 0.5) * (max(xs) - min(xs)) / n)
        cy = Y((min(ys) + max(ys)) / 2)
        for k in range(5):
            a = k * 2 * math.pi / 5
            w.face([(cx - 0.12 * math.sin(a), cy + 0.12 * math.cos(a), q["z"] + 0.65), (cx + 0.12 * math.sin(a), cy - 0.12 * math.cos(a), q["z"] + 0.65),
                    (cx + 0.7 * math.cos(a), cy + 0.7 * math.sin(a), q["z"] + 1.5)], "palm")
w.finish("site_details")

tr = Mesh()


def blob(cx, cy, cz, r, rz, material):
    """Low poly crown: an octagon ring between two smaller ones."""
    rings = [(0.55, -0.75), (1.0, -0.1), (0.62, 0.7)]
    pts = [[(cx + r * k * math.cos(a * math.pi / 3.5), cy + r * k * math.sin(a * math.pi / 3.5), cz + rz * h) for a in range(7)] for k, h in rings]
    for lo, hi in zip(pts, pts[1:]):
        for i in range(7):
            j = (i + 1) % 7
            tr.face([lo[i], lo[j], hi[j], hi[i]], material)
    tr.face(pts[0][::-1], material)
    top = (cx, cy, cz + rz)
    for i in range(7):
        tr.face([pts[2][i], pts[2][(i + 1) % 7], top], material)


def trunk(cx, cy, z0, z1, r):
    q = [(r * math.cos(a * math.pi / 2), r * math.sin(a * math.pi / 2)) for a in range(4)]
    for i in range(4):
        a, b = q[i], q[(i + 1) % 4]
        tr.face([(cx + a[0], cy + a[1], z0), (cx + b[0], cy + b[1], z0), (cx + b[0] * 0.7, cy + b[1] * 0.7, z1), (cx + a[0] * 0.7, cy + a[1] * 0.7, z1)], "trunk")


for i, (x, y, r, z) in enumerate(md["trees"]):
    cx, cy, rad = X(x), Y(y), r * S * 0.95
    h = 2.2 + (i * 37 % 10) / 10
    trunk(cx, cy, z - 0.3, z + h + 0.5, 0.22)
    blob(cx, cy, z + h + rad * 0.75, rad, rad * 0.85, "leaf" if i % 3 else "leaf2")
for i, (x, y, z) in enumerate(md["palms"]):
    cx, cy = X(x), Y(y)
    # Tall fan palms along the streets, short ones in the courtyards
    in_court = any(inside((x, y), pod) for pod in pods)
    h = 3.6 if in_court else 9.5 + (i * 53 % 10) / 3
    trunk(cx, cy, z - 0.3, z + h, 0.2)
    size = 1.5 if in_court else 2.1
    for k in range(9):
        a = k * 2 * math.pi / 9 + i
        ca, sa = math.cos(a), math.sin(a)
        mid = (cx + ca * size * 0.6, cy + sa * size * 0.6, z + h + size * 0.28)
        tip = (cx + ca * size, cy + sa * size, z + h - size * 0.25)
        wd = size * 0.2
        for s in (-1, 1):
            e = (mid[0] - sa * wd * s, mid[1] + ca * wd * s, mid[2] - 0.15)
            f = [(cx, cy, z + h), e, tip] if s < 0 else [(cx, cy, z + h), tip, e]
            tr.face(f, "palm")
tr.finish("trees")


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
def outer_edges(ring, others):
    """Edges of a unit that are outside walls (not shared with a neighbour), as metre points."""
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


def dress(mesh, edges, z0, z1, top_floor, code):
    """Windows, and a railed balcony on the widest wall, like the street photos."""
    if not edges:
        return
    widest = max(edges, key=lambda e: e[2])
    levels = max(1, round((z1 - z0) / F - 0.3)) if not top_floor else 1
    for a, b, L in edges:
        if L < 1.6:
            continue
        for lv in range(levels):
            z = z0 + lv * F
            n = max(1, int(L // 3.6))
            for i in range(n):
                m = (i + 0.5) * L / n
                if (a, b, L) == widest and i == code % n and L > 3:
                    mesh.wallquad(a, b, m - 1.0, m + 1.0, z + 0.1, z + 2.2, 0.03, "glass")
                    ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
                    nx, ny = uy, -ux
                    for h0, h1 in ((0.0, 0.14), (0.45, 0.5), (0.7, 0.75), (0.95, 1.02)):
                        mesh.wallquad(a, b, m - 1.25, m + 1.25, z + h0, z + h1, 0.75, "rail")
                        mesh.wallquad(b, a, L - m - 1.25, L - m + 1.25, z + h0, z + h1, -0.75, "rail")
                    c0 = (a[0] + ux * (m - 1.25), a[1] + uy * (m - 1.25))
                    c1 = (a[0] + ux * (m + 1.25), a[1] + uy * (m + 1.25))
                    slab = [c0, (c0[0] + nx * 0.75, c0[1] + ny * 0.75), (c1[0] + nx * 0.75, c1[1] + ny * 0.75), c1]
                    mesh.face([(*q, z + 0.12) for q in slab], "concrete")
                else:
                    mesh.wallquad(a, b, m - 0.72, m + 0.72, z + 0.85, z + 2.25, 0.025, "frame")
                    mesh.wallquad(a, b, m - 0.62, m + 0.62, z + 0.95, z + 2.15, 0.04, "glass")
            if top_floor and L > 2.6:  # tall loft windows
                for i in range(max(1, int(L // 4.2))):
                    m = (i + 0.5) * L / max(1, int(L // 4.2))
                    mesh.wallquad(a, b, m - 0.8, m + 0.8, z + 2.75, z + 4.1, 0.025, "frame")
                    mesh.wallquad(a, b, m - 0.7, m - 0.04, z + 2.85, z + 4.0, 0.04, "glass")
                    mesh.wallquad(a, b, m + 0.04, m + 0.7, z + 2.85, z + 4.0, 0.04, "glass")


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


for b in md["buildings"]:
    bid, court = b["id"], b["court"]
    parts = []

    def part(name, mesh):
        o = mesh.finish(name)
        parts.append(o)

    # Garage levels: walls down into the hill, with dark openings, and the paved courtyard on top
    pod = Mesh()
    low = min(tz(int((x - AX0) / t["cell"]), int((y - AY0) / t["cell"])) for x, y in b["podium"]) - 1.5
    pod.prism(b["podium"], min(low, court - 3), court, "base", "ground")
    pts = ccw(b["podium"])
    for i in range(len(pts)):
        a, c = pts[i], pts[(i + 1) % len(pts)]
        L = math.dist(a, c)
        if L < 3.5:
            continue
        n = int(L // 4.2) or 1
        for k in range(n):
            m = (k + 0.5) * L / n
            px, py = a[0] + (c[0] - a[0]) * m / L, a[1] + (c[1] - a[1]) * m / L
            ux, uy = (c[0] - a[0]) / L, (c[1] - a[1]) / L
            gz = tz(round((px + uy * 1.5) / S + OX - AX0) // t["cell"], round(OY - (py - ux * 1.5) / S - AY0) // t["cell"])
            z = court - 1.9
            while z > gz + 0.9:
                pod.wallquad(a, c, m - 1.25, m + 1.25, z, z + 1.1, 0.03, "dark")
                z -= 3.0
    pod.finish(f"ground_podium_{bid}")

    shell = Mesh()
    for wg in b["wings"]:
        if wg["floors"][0] > 1:  # the rows that start on floor 2 stand on a garage level
            shell.prism(wg["poly"], court, court + F * (wg["floors"][0] - 1), "grey")
            for a, c, L in outer_edges(wg["poly"], []):
                for k in range(int(L // 4.2)):
                    m = (k + 0.5) * L / int(L // 4.2)
                    shell.wallquad(a, c, m - 1.2, m + 1.2, court + 0.9, court + 2.1, 0.03, "dark")
    # Mailbox kiosk
    mx, my = X(b["mail"][0]), Y(b["mail"][1])
    shell.box(mx - 0.9, my - 1.3, mx + 0.9, my + 1.3, court, court + 2.3, "sign", "tile")
    # Upper walkways along the courtyard side of the long rows, and bridges across it
    row = next(w_ for w_ in b["wings"] if w_["kind"] == "row")
    lowr = next(w_ for w_ in b["wings"] if w_["kind"] == "low")
    ry = max(q[1] for q in row["poly"])
    ly = min(q[1] for q in lowr["poly"])
    rx0, rx1 = min(q[0] for q in row["poly"]), max(q[0] for q in row["poly"])
    lx0, lx1 = min(q[0] for q in lowr["poly"]), max(q[0] for q in lowr["poly"])
    cx0, cx1 = max(rx0, lx0) + 1, min(rx1, lx1) - 1
    decks = [f for f in sorted({u["floor"] for u in b["units"] if u["kind"] in ("row", "low")}) if f > 2]
    near = cx0 + 1.5 if b["right"] else cx1 - 1.5 - 3.4
    for f in decks:
        z = court + (f - 1) * F
        for x0, x1, y0, y1 in ((rx0 + 1, rx1 - 1, ry, ry + 2.0), (lx0 + 1, lx1 - 1, ly - 2.0, ly), (near, near + 3.4, ry + 2.0, ly - 2.0)):
            shell.box(X(x0), Y(y1), X(x1), Y(y0), z - 0.25, z, "frame", "concrete", bottom=True)
        for x0, y0, x1, y1 in ((rx0 + 1, ry + 2.0, rx1 - 1, ry + 2.0), (lx0 + 1, ly - 2.0, lx1 - 1, ly - 2.0), (near, ry + 2.0, near, ly - 2.0), (near + 3.4, ry + 2.0, near + 3.4, ly - 2.0)):
            for h0, h1 in ((0.0, 0.1), (0.35, 0.4), (0.65, 0.7), (1.0, 1.08)):
                shell.box(X(x0) - 0.03, Y(y1) - 0.03, X(x1) + 0.03, Y(y0) + 0.03, z + h0, z + h1, "rail")
    part(f"shell_{bid}", shell)

    by_kind = {}
    for u in b["units"]:
        by_kind.setdefault((u["kind"], u["floor"]), []).append(u)
    tops = {}
    for (kind, floor), us in sorted(by_kind.items()):
        us.sort(key=lambda u: sum(q[0] for q in u["poly"]) / len(u["poly"]))
        rings = [ccw(u["poly"]) for u in us]
        for i, u in enumerate(us):
            z0 = court + (floor - 1) * F
            z1 = court + (u["next"] - 1) * F if u["next"] else z0 + F + LOFT + (0.9 if i % 2 else 0)
            code = int(u["unit"])
            # White and grey stucco with teal loft bays, as in the photos
            wall = "teal" if u["next"] is None and kind in ("end", "low", "row") and i % 2 else "white" if (i + floor) % 2 else "grey"
            m = Mesh()
            m.prism(u["poly"], z0 + 0.02, z1, wall, wall)
            dress(m, outer_edges(u["poly"], [q for j, q in enumerate(rings) if j != i]), z0, z1, u["next"] is None, code)
            part(f"unit_{bid}_{u['unit']}", m)
            tops[u["unit"]] = (z1, u["poly"], wall, u["next"] is None)
    for sk in b["stacks"]:
        ids = [str(v) for v in sk["units"]]
        last = ids[-1]
        z1, poly, wall, is_top = tops[last]
        if not is_top:
            continue  # another unit sits on it (9 and 12)
        roof = Mesh()
        roof.prism(poly, z1, z1 + 0.35, wall if wall == "teal" else "frame", "roof")
        part(f"roof_{sk['id']}", roof)
        lab = Mesh()
        cx, cy, wd, dp = middle(poly)
        size = min(2.3, wd * S * 0.9 / (3 * 0.62), dp * S * 0.8 / len(ids))
        mx, my = X(cx), Y(cy)
        for i, n in enumerate(ids):  # floor 1 at the bottom, like the plan
            number(lab, n, mx, my + (i - (len(ids) - 1) / 2) * size * 1.04, z1 + 0.4, size)
        part(f"label_{sk['id']}", lab)

    # Teal lift tower with the building number, facing down the courtyard
    tw = Mesh()
    x0, y0, x1, y1 = b["tower"]
    floors = max(int(u["floor"]) for u in b["units"])
    zt = court + floors * F + LOFT + 2.2
    tw.box(X(x0) - 0.05, Y(y1) - 0.3, X(x1) + 0.05, Y(y0), court, zt, "teal", "tile")
    d = 1 if b["right"] else -1
    fx = X(x1) + 0.05 if d > 0 else X(x0) - 0.05
    run = (0, 1) if d > 0 else (0, -1)
    cy = Y((y0 + y1) / 2) - 0.15
    words(tw, str(bid), (fx, cy, court + 6.6), run, 2.4, "letter")
    words(tw, str(b["address"]), (fx, cy, court + 4.8), run, 1.25, "letter")
    half = 0.65
    a, c = ((fx, cy - half), (fx, cy + half)) if d > 0 else ((fx, cy + half), (fx, cy - half))
    tw.wallquad(a, c, 0, 1.3, court + 0.05, court + 2.2, 0.06, "dark")
    # The same number on the Ventura side, and large on the top
    words(tw, str(bid), (X((x0 + x1) / 2), Y(y1) - 0.3, court + 6.6), (1, 0), 2.0, "letter")
    number(tw, str(bid), X((x0 + x1) / 2), cy, zt + 0.05, 2.4)
    part(f"stair_b{bid}", tw)

    holder = bpy.data.objects.new(f"detail_{bid}", None)
    scene.collection.objects.link(holder)
    for o in parts:
        o.parent = holder

# ---------------------------------------------------------------- the Avalon wall at the entrance
sg = Mesh()
wx = X(533.2)
z = 3.0
sg.box(wx - 0.4, Y(462), wx, Y(400), 0.4, 8.4, "sign", "sign")
words(sg, "AVALON", (wx, Y(450), 4.6), (0, 1), 2.6, "letter")
sg.finish("entrance_sign")

# ---------------------------------------------------------------- export
bpy.ops.export_scene.gltf(filepath=OUT_PATH, export_format="GLB", export_yup=True, export_apply=True, export_extras=False,
                          export_normals=False, export_cameras=False, export_lights=False, export_image_format="AUTO")
print(f"Exported {OUT_PATH} with {len(scene.objects)} objects, {sum(len(o.data.polygons) for o in scene.objects if o.type == 'MESH')} faces")

if PREVIEW:
    scene.render.engine = "BLENDER_WORKBENCH"
    sh = scene.display.shading
    sh.light, sh.color_type, sh.show_shadows, sh.show_cavity = "STUDIO", "TEXTURE", True, True
    scene.render.resolution_x, scene.render.resolution_y = 1700, 1000
    cam = bpy.data.cameras.new("cam")
    cam.clip_end = 2000
    co = bpy.data.objects.new("cam", cam)
    scene.collection.objects.link(co)
    scene.camera = co
    shots = {"top": ((0, -6, 420), (0, -5, 0), 50), "street": ((20, -205, 95), (10, -20, 8), 40),
             "gate": ((70, -108, 14), (50, -40, 9), 28), "court": ((75, 47.5, 27), (115, 47.8, 25), 22),
             "villa": ((-60, 24, 24), (40, 45, 22), 28), "b5": ((-70, -40, 60), (-95, 0, 20), 35)}
    for name, (pos, look, lens) in shots.items():
        co.location = pos
        dv = Vector(look) - Vector(pos)
        co.rotation_euler = dv.to_track_quat("-Z", "Y").to_euler()
        cam.lens = lens
        scene.render.filepath = PREVIEW.replace(".png", f"_{name}.png")
        bpy.ops.render.render(write_still=True)
