"""Builds the Burbank complex 3D model from src/data/burbank-site.json and exports a GLB.

Run with Blender 4.3 or later, last built with 5.3 (no window opens):
  "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup \
      --python scripts/burbank/build_model.py -- src/data/burbank-site.json public/models/burbank.glb

Objects the app looks for
  detail_<cluster>        one group of joined buildings, with its parts as children (the app joins
                          the parts of every group but the destination's into one piece, for speed):
    unit_<number>         every unit on every floor (unit_48, unit_217)
    roof_<stack id>, label_<stack id>
    stair_<stack id>      the stairs two stacks share, under the first one's id (`stairOf`)
    shell_<cluster>       corridors and the garage level
  roof_rec-room, label_rec-room, building_rec-room
Everything else (ground, streets, trees, cars) is scenery.

Looks follow the aerial pictures of the site: flat white roofs with sunken stair openings, beige
stucco, red tile only over the balconies, the garage level under the North block. Balconies of the
three-storey block are where OpenStreetMap's outline has them. Window positions, trees and cars are
approximate. Neighbouring houses and streets come from around.json (OpenStreetMap contributors).

Blender is Z-up; the glTF exporter turns that into Y-up, so in the app x = east and z = south,
both in metres from the layout origin. Sizes below are points of the traced picture (0.1064 m), the
same as in build-layout.mjs, unless they say metres.
"""

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if len(argv) < 2:
    raise SystemExit("usage: blender --background --python build_model.py -- site.json out.glb")
SITE_PATH, OUT_PATH = argv[0], argv[1]
site = json.loads(Path(SITE_PATH).read_text(encoding="utf-8"))
around = json.loads((Path(__file__).parent / "around.json").read_text(encoding="utf-8"))
SCALE, (OX, OY), H = site["scale"], site["origin"], site["floorHeight"]
P = 0.1064
LOW = -3.0  # the garage level under and north of the North block, metres

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def X(u):
    return (255 - OX) * SCALE + (u - 202) * P


def Y(v):
    return -((58 - OY) * SCALE + (v - 215) * P)


def back(rect):
    """Layout rect to picture points."""
    a, b, c, d = rect
    f = lambda x, y: ((x - 255) * SCALE / P + 202, (y - 58) * SCALE / P + 215)
    return (*f(a, b), *f(c, d))


def srgb(h):
    out = []
    for i in (1, 3, 5):
        c = int(h[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return (*out, 1.0)


def mat(name, color, rough=0.85, two_sided=False):
    m = bpy.data.materials.new(name)
    if not m.use_nodes:
        m.use_nodes = True
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = srgb(color)
    bsdf.inputs["Roughness"].default_value = rough
    m.diffuse_color = srgb(color)
    m.use_backface_culling = not two_sided
    return m


M = {
    "wall": mat("Stucco", "#e8d8c1"),
    "wall2": mat("StuccoShade", "#dccab1"),
    "roof": mat("RoofWhite", "#f2f1ee", 0.95),
    "rim": mat("RoofEdge", "#fbfaf8"),
    "unit": mat("RoofUnits", "#9b9fa3", 0.7),
    "tile": mat("RoofTile", "#b9583c"),
    "tile2": mat("RoofTileDark", "#8f4330"),
    "glass": mat("Glass", "#3e4c57", 0.3),
    "frame": mat("Frame", "#f7f6f2", 0.6),
    "recess": mat("Recess", "#6d6358"),
    "dark": mat("Opening", "#26292c"),
    "rail": mat("Railing", "#7f8f92", 0.5, True),
    "stair": mat("Stair", "#cfc8bb"),
    "stairrail": mat("StairRailing", "#3f8f8c", 0.5, True),
    "concrete": mat("Concrete", "#cfcabf"),
    "asphalt": mat("Asphalt", "#565b61"),
    "road": mat("Road", "#6a6f75"),
    "deck": mat("ParkingDeck", "#cdbfa8"),
    "stripe": mat("Stripe", "#f1f0ea"),
    "yellow": mat("RoadLine", "#d9a441"),
    "sidewalk": mat("Sidewalk", "#d6d0c4"),
    "path": mat("Path", "#ddc9a8"),
    "court": mat("Courtyard", "#7f9d62"),
    "ground": mat("Ground", "#93a878"),
    "pave": mat("PoolDeck", "#dcc7a8"),
    "water": mat("Water", "#35b6d6", 0.08),
    "leaf": mat("Leaves", "#5b8a48"),
    "leaf2": mat("LeavesDark", "#416f3e"),
    "conifer": mat("LeavesConifer", "#35603c"),
    "olive": mat("LeavesGrey", "#75866a"),
    "red": mat("LeavesRed", "#9c4a44"),
    "trunk": mat("Trunk", "#7d6249"),
    "around": mat("Around", "#dad5cb"),
    "around2": mat("AroundWall", "#c9c1b3"),
    "carwhite": mat("CarWhite", "#eceded", 0.4),
    "cargrey": mat("CarGrey", "#7e858c", 0.4),
    "cardark": mat("CarDark", "#2f3439", 0.4),
    "carred": mat("CarRed", "#b8332c", 0.4),
    "plate": mat("LabelPlate", "#ffffff", 0.5),
    "ink": mat("LabelInk", "#1b1b1b"),
}


def area(p):
    return sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p))) / 2


class Mesh:
    """Vertices and faces with one material per face. Points are metres unless a method says plan."""

    def __init__(self):
        self.v, self.f, self.m, self.slots = [], [], [], []

    def face(self, pts, material):
        i = len(self.v)
        self.v += pts
        self.f.append(tuple(range(i, i + len(pts))))
        if material not in self.slots:
            self.slots.append(material)
        self.m.append(self.slots.index(material))

    def box(self, u0, v0, u1, v1, z0, z1, material, top=None, bottom=False):
        """Box from plan corners."""
        x0, x1 = sorted((X(u0), X(u1)))
        y0, y1 = sorted((Y(v0), Y(v1)))
        c = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        for i in range(4):
            p, q = c[i], c[(i + 1) % 4]
            self.face([(*p, z0), (*q, z0), (*q, z1), (*p, z1)], material)
        self.face([(*p, z1) for p in c], top or material)
        if bottom:
            self.face([(*p, z0) for p in reversed(c)], material)

    def flat(self, ring, z, material):
        """Flat area from a plan ring."""
        pts = [(X(u), Y(v)) for u, v in ring]
        for t in tessellate_polygon([[Vector((*p, 0)) for p in pts]]):
            t = list(t)
            if area([pts[k] for k in t]) < 0:
                t.reverse()
            self.face([(*pts[k], z) for k in t], material)

    def prism(self, ring, z0, z1, side, top):
        pts = [(X(u), Y(v)) for u, v in ring]
        if area(pts) < 0:
            pts.reverse()
        for i in range(len(pts)):
            p, q = pts[i], pts[(i + 1) % len(pts)]
            self.face([(*p, z0), (*q, z0), (*q, z1), (*p, z1)], side)
        for t in tessellate_polygon([[Vector((*p, 0)) for p in pts]]):
            t = list(t)
            if area([pts[k] for k in t]) < 0:
                t.reverse()
            self.face([(*pts[k], z1) for k in t], top)

    def ribbon(self, pts, width, z, material):
        """Path along plan points, width in metres."""
        q = [(X(u), Y(v)) for u, v in pts]
        left, right = [], []
        for i, (x, y) in enumerate(q):
            a, b = q[max(0, i - 1)], q[min(len(q) - 1, i + 1)]
            L = math.dist(a, b) or 1
            nx, ny = -(b[1] - a[1]) / L * width / 2, (b[0] - a[0]) / L * width / 2
            left.append((x + nx, y + ny, z))
            right.append((x - nx, y - ny, z))
        for i in range(len(q) - 1):
            self.face([right[i], right[i + 1], left[i + 1], left[i]], material)

    def rail(self, pts, z=None, height=1.05, bars=4, material="rail"):
        """Bar railing along metre points (x, y) or (x, y, z)."""
        for p, q in zip(pts, pts[1:]):
            L = math.dist(p[:2], q[:2])
            if L < 0.1:
                continue
            za, zb = (z, z) if z is not None else (p[2], q[2])
            ux, uy = (q[0] - p[0]) / L, (q[1] - p[1]) / L
            for k in range(bars):
                h, t = height * (k + 1) / bars, 0.07 if k == bars - 1 else 0.04
                self.face([(p[0], p[1], za + h - t), (q[0], q[1], zb + h - t), (q[0], q[1], zb + h), (p[0], p[1], za + h)], material)
            o = 0.035
            self.face([(p[0] - uy * o, p[1] + ux * o, za + height), (p[0] + uy * o, p[1] - ux * o, za + height),
                       (q[0] + uy * o, q[1] - ux * o, zb + height), (q[0] - uy * o, q[1] + ux * o, zb + height)], material)

    def finish(self, name):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        for s in self.slots:
            me.materials.append(M[s])
        me.polygons.foreach_set("material_index", self.m)
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.001)
        bm.to_mesh(me)
        bm.free()
        o = bpy.data.objects.new(name, me)
        scene.collection.objects.link(o)
        return o


class Wall:
    """One side of a building, to hang things on: side is N, S, E or W, at a plan coordinate, between
    a and b along it. Distances in metres from the end that is on the left when seen from outside."""

    def __init__(self, mesh, side, at, a, b):
        self.m, self.side = mesh, side
        a, b = min(a, b), max(a, b)
        p, q = {"S": ((a, at), (b, at)), "N": ((b, at), (a, at)), "E": ((at, b), (at, a)), "W": ((at, a), (at, b))}[side]
        self.p, self.q = (X(p[0]), Y(p[1])), (X(q[0]), Y(q[1]))
        self.L = math.dist(self.p, self.q)
        self.u = ((self.q[0] - self.p[0]) / self.L, (self.q[1] - self.p[1]) / self.L)
        self.n = (self.u[1], -self.u[0])

    def at(self, d, out=0.0):
        return self.p[0] + self.u[0] * d + self.n[0] * out, self.p[1] + self.u[1] * d + self.n[1] * out

    def panel(self, a, b, z0, z1, out, material):
        A, B = self.at(a, out), self.at(b, out)
        self.m.face([(*A, z0), (*B, z0), (*B, z1), (*A, z1)], material)

    def window(self, c, z, w=1.3, h=1.2):
        self.panel(c - w / 2 - 0.07, c + w / 2 + 0.07, z - 0.07, z + h + 0.07, 0.03, "frame")
        self.panel(c - w / 2, c - 0.03, z, z + h, 0.05, "glass")
        self.panel(c + 0.03, c + w / 2, z, z + h, 0.05, "glass")

    def balcony(self, a, b, z, depth):
        """One storey of a projecting balcony stack: side walls, floor, rail and a dark glass back."""
        self.panel(a, b, z + 0.05, z + H - 0.35, 0.04, "recess")
        n = max(1, round((b - a) / 2.6))
        for k in range(n):
            c, w = a + (k + 0.5) * (b - a) / n, (b - a) / n
            self.panel(c - w * 0.36, c + w * 0.36, z + 0.08, z + 2.2, 0.07, "glass")
        for d in (a, b):  # side walls, seen from both sides
            i, o = self.at(d), self.at(d, depth)
            self.m.face([(*i, z), (*o, z), (*o, z + H), (*i, z + H)], "wall2")
            self.m.face([(*o, z), (*i, z), (*i, z + H), (*o, z + H)], "wall2")
        q = [self.at(a), self.at(a, depth), self.at(b, depth), self.at(b)]
        self.m.face([(*v, z + 0.04) for v in q], "concrete")
        self.m.face([(*v, z - 0.22) for v in reversed(q)], "wall2")
        self.panel(a, b, z - 0.22, z + 0.04, depth, "wall")
        self.m.rail([(*self.at(a, depth - 0.05), z), (*self.at(b, depth - 0.05), z)], height=1.0)

    def tiles(self, mesh, a, b, z, depth, rise=0.75):
        """Sloped strip of red tile over the balconies, up to the roof edge."""
        i0, i1, o0, o1 = self.at(a), self.at(b), self.at(a, depth + 0.25), self.at(b, depth + 0.25)
        lo, hi = z - 0.35, z + rise - 0.35
        mesh.face([(*o0, lo), (*o1, lo), (*i1, hi), (*i0, hi)], "tile")
        mesh.face([(*o0, lo - 0.15), (*o1, lo - 0.15), (*o1, lo), (*o0, lo)], "tile2")
        mesh.face([(*i0, lo - 0.15), (*i1, lo - 0.15), (*o1, lo - 0.15), (*o0, lo - 0.15)][::-1], "wall2")
        mesh.face([(*i0, lo - 0.15), (*o0, lo - 0.15), (*o0, lo), (*i0, hi)], "tile2")
        mesh.face([(*o1, lo - 0.15), (*i1, lo - 0.15), (*i1, hi), (*o1, lo)], "tile2")


def cut(rects, hole):
    """Rects less one rect."""
    out = []
    a, b, c, d = hole
    for x0, y0, x1, y1 in rects:
        i0, j0, i1, j1 = max(x0, a), max(y0, b), min(x1, c), min(y1, d)
        if i0 >= i1 or j0 >= j1:
            out.append((x0, y0, x1, y1))
            continue
        out += [r for r in ((x0, y0, x1, j0), (x0, j1, x1, y1), (x0, j0, i0, j1), (i1, j0, x1, j1)) if r[2] - r[0] > 0.01 and r[3] - r[1] > 0.01]
    return out


# ---------------------------------------------------------------- ground, streets and parking
g = Mesh()
# The site is level but for the garage level north of the block and the drive east of the pool block
NORTH_LOT, DRIVE, RAMP = (92, 96, 1455, 408), (1263, 408, 1300, 772), (92, 408, 202, 495)
area_all = [(-900, -900, 2600, 2300)]
for hole in (NORTH_LOT, DRIVE, RAMP):
    area_all = cut(area_all, hole)
for r in area_all:
    g.flat([(r[0], r[1]), (r[2], r[1]), (r[2], r[3]), (r[0], r[3])], 0.0, "ground")
g.flat([(92, 96), (1455, 96), (1455, 408), (92, 408)], LOW, "asphalt")
g.flat([(1263, 408), (1300, 408), (1300, 700), (1263, 700)], LOW, "asphalt")
g.face([(X(1263), Y(772), 0), (X(1300), Y(772), 0), (X(1300), Y(700), LOW), (X(1263), Y(700), LOW)], "asphalt")
g.face([(X(92), Y(495), 0), (X(202), Y(495), 0), (X(202), Y(408), LOW), (X(92), Y(408), LOW)], "deck")
for (u0, v0), (u1, v1) in (((92, 96), (1455, 96)), ((1455, 96), (1455, 408)), ((92, 408), (92, 96)), ((1455, 408), (1300, 408)),
                           ((1300, 408), (1300, 772)), ((1263, 772), (1263, 408)), ((1263, 408), (202, 408))):  # retaining walls
    q = [(X(u0), Y(v0), LOW), (X(u1), Y(v1), LOW), (X(u1), Y(v1), 0.0), (X(u0), Y(v0), 0.0)]
    g.face(q, "concrete"), g.face(q[::-1], "concrete")
for u in (92, 202):
    tri = [(X(u), Y(495), 0), (X(u), Y(408), LOW), (X(u), Y(408), 0)]
    g.face(tri, "concrete"), g.face(tri[::-1], "concrete")

# Streets, from the public map, with sidewalks
for road in around["roads"]:
    wide = {"motorway": 17.0, "primary": 21.0, "residential": 13.0}[road["k"]]
    if road["k"] != "motorway":
        g.ribbon(road["p"], wide + 6.5, 0.02, "sidewalk")
for road in around["roads"]:
    wide = {"motorway": 17.0, "primary": 21.0, "residential": 13.0}[road["k"]]
    g.ribbon(road["p"], wide, 0.05 if road["k"] == "primary" else 0.045, "road")
g.flat([(1490, 1300), (1615, 1300), (1615, 1520), (1490, 1520)], 0.055, "road")


def dashes(pts, z, material, length=3.0, gap=6.0, w=0.14, shift=0.0):
    """Dashed line along plan points, shifted sideways by some metres."""
    q = [(X(u), Y(v)) for u, v in pts]
    for a, b in zip(q, q[1:]):
        L = math.dist(a, b)
        if L < 1:
            continue
        ux, uy = (b[0] - a[0]) / L, (b[1] - a[1]) / L
        d = 0.0
        while d < L:
            e = min(L, d + length)
            n = lambda t, s: (a[0] + ux * t - uy * (shift + s), a[1] + uy * t + ux * (shift + s), z)
            g.face([n(d, -w), n(e, -w), n(e, w), n(d, w)], material)
            d += length + gap


for road in around["roads"]:
    if road["k"] == "residential":
        dashes(road["p"], 0.07, "yellow")
    elif road["k"] == "primary":
        dashes(road["p"], 0.07, "yellow", 400, 0, 0.1, 0.25)
        dashes(road["p"], 0.07, "yellow", 400, 0, 0.1, -0.25)
        for s in (5.2, -5.2):
            dashes(road["p"], 0.07, "stripe", shift=s)
for k in range(9):  # crosswalks at Etiwanda and Burbank
    g.flat([(1500 + k * 11, 1266), (1505 + k * 11, 1266), (1505 + k * 11, 1303), (1500 + k * 11, 1303)], 0.08, "stripe")
    g.flat([(1432, 1318 + k * 14), (1474, 1318 + k * 14), (1474, 1324 + k * 14), (1432, 1324 + k * 14)], 0.08, "stripe")

# Parking: the north lot, the deck on the west side with the lower strip beside it, the drive out to Burbank
STALL = 2.7 / P
u = 215.0
while u < 1440:
    g.flat([(u, 100), (u + 1.2, 100), (u + 1.2, 150), (u, 150)], LOW + 0.03, "stripe")
    u += STALL
g.flat([(96, 495), (268, 495), (268, 1058), (96, 1058)], 0.04, "deck")
g.flat([(270, 498), (308, 498), (308, 1058), (270, 1058)], 0.03, "asphalt")
g.box(268, 495, 271, 1058, 0, 0.9, "deck")
g.box(94, 495, 97, 1058, 0, 0.9, "deck")
v = 505.0
while v < 1050:
    for a, b in ((99, 145), (220, 266)):
        g.flat([(a, v), (b, v), (b, v + 1.2), (a, v + 1.2)], 0.07, "stripe")
    v += STALL
for v in (656, 881):
    g.flat([(150, v), (218, v), (218, v + 4), (150, v + 4)], 0.075, "yellow")
g.flat([(100, 1058), (308, 1058), (340, 1115), (342, 1255), (470, 1262), (478, 1420), (300, 1425), (190, 1290), (110, 1130)], 0.035, "asphalt")

# Courtyard: planting, the paths between the buildings and the pool deck
g.flat([(308, 408), (1437, 408), (1437, 1150), (1300, 1262), (1187, 1290), (735, 1370), (480, 1400), (455, 1262), (308, 1110)], 0.015, "court")
g.flat([(203, 408), (460, 408), (460, 470), (203, 470)], 0.03, "path")
for pts, w in (
    ([(462, 415), (460, 560), (468, 690), (462, 790), (458, 900), (478, 1010), (496, 1120), (486, 1230), (490, 1390)], 2.6),
    ([(455, 436), (700, 440), (870, 432), (960, 425), (1052, 436)], 2.8),
    ([(455, 786), (610, 792), (745, 792), (900, 756), (1040, 738), (1052, 788), (1284, 789)], 2.6),
    ([(735, 792), (728, 900), (742, 1060)], 2.2),
    ([(478, 1062), (600, 1075), (742, 1090), (860, 1105), (1010, 1108), (1190, 1080), (1206, 990), (1196, 800)], 2.6),
    ([(742, 1090), (738, 1112)], 2.2), ([(1200, 1080), (1240, 1120), (1244, 1150)], 2.8), ([(1276, 790), (1282, 1110), (1240, 1120)], 1.8),
    ([(738, 1210), (735, 1350)], 2.4), ([(1300, 1200), (1400, 1262), (1470, 1290)], 3.2), ([(1052, 436), (1053, 790)], 1.0)):
    g.ribbon(pts, w, 0.035, "path")
g.flat([(890, 418), (985, 418), (1040, 470), (1046, 716), (950, 716), (935, 640), (930, 500)], 0.045, "pave")
WATER = [(972, 538), (1016, 538), (1038, 640), (1024, 652), (1020, 707), (974, 707), (962, 560)]
rim = [(970, 534), (1019, 534), (1042, 641), (1028, 654), (1024, 711), (970, 711), (958, 559)]
g.prism(rim, 0.0, 0.14, "rim", "rim")
g.flat(WATER, 0.16, "water")
spa = [(967 + 19 * math.cos(k * math.pi / 8), 485 + 19 * math.sin(k * math.pi / 8)) for k in range(16)]
g.prism(spa, 0, 0.35, "rim", "rim")
g.flat([(967 + (a - 967) * 0.78, 485 + (b - 485) * 0.78) for a, b in spa], 0.37, "water")
for k in range(7):  # loungers along the west side
    g.box(938, 580 + k * 12, 954, 586 + k * 12, 0.3, 0.42, "water", bottom=True)
for a, b in (((953, 716), (1044, 716)), ((1044, 716), (1044, 530)), ((953, 716), (953, 672))):
    g.rail([(X(a[0]), Y(a[1])), (X(b[0]), Y(b[1]))], 0.05, 1.4, 5)
g.finish("ground")

# Neighbouring houses, plain
nb = Mesh()
for b in around["buildings"]:
    cx, cy = sum(p[0] for p in b["p"]) / len(b["p"]), sum(p[1] for p in b["p"]) / len(b["p"])
    if 60 < cx < 1470 and 90 < cy < 1300:
        continue
    nb.prism(b["p"], -0.2, min(b["h"], 12), "around2", "around")
nb.finish("neighbours")


# ---------------------------------------------------------------- trees and cars: a few shapes, placed many times
def clump(mesh, cx, cy, cz, r, rz, material, seed):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=1)
    for v_ in bm.verts:
        k = 1 + 0.13 * math.sin(v_.co.x * 5.1 + seed) * math.cos(v_.co.y * 4.3 + seed * 2) + 0.08 * math.sin(v_.co.z * 7 + seed)
        v_.co = Vector((cx + v_.co.x * r * k, cy + v_.co.y * r * k, cz + v_.co.z * rz * k))
    for fc in bm.faces:
        mesh.face([tuple(v_.co) for v_ in fc.verts], material)
    bm.free()


def trunk(mesh, z1, r):
    q = [(r * math.cos(a * 2 * math.pi / 5), r * math.sin(a * 2 * math.pi / 5)) for a in range(5)]
    for i in range(5):
        a, b = q[i], q[(i + 1) % 5]
        mesh.face([(*a, -0.2), (*b, -0.2), (b[0] * 0.7, b[1] * 0.7, z1), (a[0] * 0.7, a[1] * 0.7, z1)], "trunk")


def tree_shape(name, colours, seed):
    """A tree with a crown about one metre in radius, scaled when placed."""
    m = Mesh()
    trunk(m, 1.1, 0.07)
    for k, (dx, dy, dz, r) in enumerate([(0, 0, 1.5, 0.66), (0.4, 0.1, 1.25, 0.48), (-0.3, 0.36, 1.3, 0.5), (-0.15, -0.42, 1.2, 0.48)]):
        clump(m, dx * math.cos(seed) - dy * math.sin(seed), dx * math.sin(seed) + dy * math.cos(seed), dz, r, r * 0.85, colours[k % len(colours)], seed + k)
    return m.finish(name)


def conifer_shape(name, slim):
    m = Mesh()
    trunk(m, 0.5, 0.1)
    rings = [(0.5, 0.35), (1.0, 0.9), (0.85, 2.2), (0.6, 3.6), (0.0, 5.0)] if slim else [(0.45, 0.5), (1.0, 0.9), (0.62, 1.9), (0.8, 2.1), (0.42, 3.2), (0.52, 3.4), (0.0, 5.0)]
    n = 9
    at = lambda k, r, z, q: (r * (1 + 0.12 * math.sin(k * 2.1 + q)) * math.cos(k * 2 * math.pi / n), r * (1 + 0.12 * math.sin(k * 2.1 + q)) * math.sin(k * 2 * math.pi / n), z)
    for i, ((r0, z0), (r1, z1)) in enumerate(zip(rings, rings[1:])):
        for k in range(n):
            j = (k + 1) % n
            q = [at(k, r0, z0, i), at(j, r0, z0, i), at(j, r1, z1, i + 1), at(k, r1, z1, i + 1)]
            m.face(q[:3] if r1 == 0 else q, "conifer")
    return m.finish(name)


def car_shape(name, colour):
    m = Mesh()
    k = 1 / P
    ox, oy = -(X(0)), -(Y(0))
    b = lambda x0, y0, x1, y1, z0, z1, c, t=None: m.box((x0 + ox - X(0)) * 0 + x0 * k, -y1 * k, x1 * k, -y0 * k, z0, z1, c, t, True)
    b(-0.9, -2.2, 0.9, 2.2, 0.3, 0.85, colour)
    b(-0.75, -1.3, 0.75, 1.1, 0.85, 1.42, "glass", colour)
    for x in (-0.92, 0.72):
        for y in (-1.6, 1.1):
            b(x, y, x + 0.2, y + 0.62, 0.02, 0.6, "dark")
    m.v = [(x - X(0), y - Y(0), z) for x, y, z in m.v]
    return m.finish(name)


def place(shape, name, u, v, z, k=1.0, kz=None, turn=0.0):
    o = bpy.data.objects.new(name, shape.data)
    o.location, o.scale, o.rotation_euler = (X(u), Y(v), z), (k, k, kz or k), (0, 0, turn)
    scene.collection.objects.link(o)


ROUND = [tree_shape(f"shape_tree_{i}", ("leaf", "leaf", "leaf2"), i * 2.1) for i in range(3)]
GREY, RED = tree_shape("shape_grey", ("olive", "olive", "leaf2"), 1), tree_shape("shape_red", ("red",), 2)
PINE, CYPRESS = conifer_shape("shape_pine", False), conifer_shape("shape_cypress", True)
# Trees read off the picture from above: point and crown radius in picture points
GREEN = [(545, 470, 38), (600, 468, 34), (745, 478, 34), (752, 525, 44), (832, 478, 38), (1040, 505, 30), (372, 458, 22), (480, 535, 18), (490, 635, 28),
         (448, 575, 14), (450, 722, 16), (520, 740, 28), (585, 728, 28), (655, 625, 14), (930, 580, 18), (828, 800, 24), (1000, 800, 18), (1055, 782, 18), (1040, 838, 38),
         (1100, 830, 24), (1150, 830, 24), (1250, 835, 40), (1225, 885, 26), (1235, 955, 34), (478, 850, 34), (440, 900, 16), (437, 990, 20), (447, 1050, 14),
         (625, 828, 24), (715, 805, 26), (716, 888, 18), (716, 945, 20), (510, 1040, 34), (540, 1035, 24), (650, 1062, 24), (750, 1050, 46), (742, 1000, 26), (700, 1098, 24),
         (800, 1120, 20), (850, 1030, 26), (925, 1025, 38), (945, 1122, 22), (1050, 1095, 32), (1110, 1068, 38), (1250, 1090, 48), (520, 1165, 20), (530, 1130, 18), (468, 1145, 16),
         (450, 1280, 30), (515, 1365, 36), (585, 1375, 30), (680, 1350, 30), (740, 1275, 24), (810, 1300, 34), (880, 1300, 34), (950, 1290, 26), (1150, 1275, 48), (1060, 1275, 22),
         (1240, 1272, 18), (1290, 1282, 26), (1350, 1282, 28), (1440, 1210, 34), (1425, 1275, 32), (1455, 1110, 36), (1460, 950, 30), (1465, 640, 28), (1455, 290, 18), (1335, 425, 18),
         (1430, 425, 24), (955, 430, 18), (240, 480, 16), (290, 1090, 26), (52, 540, 46), (68, 625, 28), (70, 740, 42), (70, 885, 36), (75, 1040, 44), (40, 1150, 40), (150, 1330, 50), (90, 1280, 46)]
GREYS = [(95, 105, 36), (175, 95, 18), (280, 95, 38), (345, 95, 42), (400, 95, 30), (510, 90, 22), (980, 95, 26), (1095, 95, 44), (1280, 102, 38), (575, 108, 34), (757, 92, 46)]
REDS = [(1492, 385, 20), (1490, 550, 18), (1478, 692, 24), (1492, 895, 20), (1497, 1040, 24), (1485, 1195, 24), (650, 422, 14), (628, 676, 16), (935, 710, 13), (880, 768, 14)]
# Keep the way into the stair openings clear, so the driver sees them
mouths = [back(s["stair"]) for s in site["stacks"] if s.get("stair")]
GREEN = [t for t in GREEN if not any(q[0] - 30 < t[0] < q[2] + 30 and q[1] - 30 < t[1] < q[3] + 30 for q in mouths)]
for i, (u, v, r) in enumerate(GREEN):
    k = r * P * 0.95
    place(ROUND[i % 3], f"tree_{i}", u, v, 0, k, min(max(k, 2.2), 3.1), i * 1.7)
for i, (u, v, r) in enumerate(GREYS):
    place(GREY, f"tree_n{i}", u, v, LOW if v > 96 else 0, r * P * 0.95, 3.4, i * 1.3)
for i, (u, v, r) in enumerate(REDS):
    place(RED, f"tree_r{i}", u, v, 0, r * P, 2.2, i)
for i, (u, v, r, h, slim) in enumerate(((1462, 505, 14, 15, 1), (1452, 935, 13, 14, 1), (1440, 965, 12, 12, 1), (1255, 740, 34, 15, 0), (1290, 1000, 36, 14, 0), (1420, 1180, 30, 13, 0), (1010, 1290, 42, 12, 0))):
    place(CYPRESS if slim else PINE, f"tree_c{i}", u, v, 0, r * P, h / 5, i)
CARS = [car_shape(f"shape_car_{c}", c) for c in ("carwhite", "cargrey", "cardark", "carred")]
spots = [(240, 545, 0), (240, 580, 1), (243, 620, 3), (238, 748, 1), (125, 748, 0), (125, 800, 0), (125, 825, 0), (238, 825, 2), (125, 850, 1), (125, 875, 2), (238, 905, 0), (240, 940, 0),
         (240, 970, 1), (125, 992, 1), (240, 992, 0), (290, 548, 1), (290, 605, 1), (290, 760, 2), (290, 900, 1), (290, 935, 0)]
for i, (u, v, c) in enumerate(spots):
    place(CARS[c], f"car_{i}", u, v, 0.05, turn=math.pi / 2)
for i, (u, v, c) in enumerate(((380, 135, 1), (740, 145, 0), (762, 145, 0), (852, 143, 0), (1028, 143, 0), (1075, 140, 2), (1230, 138, 0), (1295, 145, 1))):
    place(CARS[c], f"car_n{i}", u, v, LOW + 0.03)
for i, (u, v, c) in enumerate(((1500, 345, 1), (1500, 610, 2), (1500, 715, 3), (1500, 800, 2), (1500, 850, 1), (1500, 1015, 0), (1598, 500, 1), (1598, 575, 0), (1598, 760, 2))):
    place(CARS[c], f"car_e{i}", u, v, 0.05)
for i, (u, v, c, t) in enumerate(((275, 1130, 0, 0.8), (300, 1158, 1, 0.8), (325, 1185, 0, 0.8), (212, 1250, 0, -0.7), (245, 1270, 1, -0.7), (180, 1200, 2, -0.7), (150, 1165, 2, -0.7), (380, 1350, 1, -0.5), (740, 1395, 0, 1.35), (855, 1368, 0, 1.3), (1125, 1335, 2, 1.5))):
    place(CARS[c], f"car_s{i}", u, v, 0.06, turn=t)
for o in (*ROUND, GREY, RED, PINE, CYPRESS, *CARS):
    bpy.data.objects.remove(o)


# ---------------------------------------------------------------- buildings
def label_object(stack_id, text, cu, cv, w_m, d_m, z):
    """White plate with the unit numbers, lying on the roof so it reads from above (north up)."""
    char_w = 0.62 if text.isupper() else 0.56
    size = max(0.9, min(2.4, w_m * 0.86 / max(1, len(text) * char_w), d_m * 0.6))
    curve = bpy.data.curves.new("t", "FONT")
    curve.body, curve.align_x, curve.align_y, curve.size, curve.resolution_u, curve.fill_mode = text, "CENTER", "CENTER", size, 2, "FRONT"
    o = bpy.data.objects.new("t", curve)
    scene.collection.objects.link(o)
    bpy.context.view_layer.update()
    me = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).to_mesh()
    m = Mesh()
    cx, cy = X(cu), Y(cv)
    tw, th = len(text) * size * char_w / 2 + 0.25, size / 2 + 0.2
    m.face([(cx - tw, cy - th, z + 0.05), (cx + tw, cy - th, z + 0.05), (cx + tw, cy + th, z + 0.05), (cx - tw, cy + th, z + 0.05)], "plate")
    for poly in me.polygons:
        pts = [(cx + me.vertices[i].co.x, cy + me.vertices[i].co.y, z + 0.1) for i in poly.vertices]
        m.face(pts if area(pts) > 0 else pts[::-1], "ink")
    bpy.data.objects.remove(o)
    return m.finish(f"label_{stack_id}")


# Balcony stacks with red tile over them: cluster, side, wall, from, to, depth in picture points.
# The first two groups are the public outline's; the others are the tile strips in the pictures.
BAYS = [("north", "N", 228, a, b, 11) for a, b in ((237, 277), (309, 346), (413, 490), (651, 690), (781, 820), (886, 921), (990, 1067), (1136, 1213), (1281, 1316), (1382, 1418))]
BAYS += [("north", "S", 408, a, b, 12) for a, b in ((237, 276), (309, 345), (413, 515), (583, 618), (732, 767), (834, 867), (961, 1039), (1108, 1143), (1221, 1299), (1366, 1402))]
BAYS += [("pool-block", "W", 1062.5, a, b, 12) for a, b in ((554, 594), (663, 740))] + [("pool-block", "E", 1243.5, a, b, 12) for a, b in ((556, 594), (663, 739))]
BAYS += [("west-1", "E", 420, 568, 683, 13), ("west-2", "E", 418, 895, 1010, 13), ("east-1", "W", 1325, 562, 690, 11), ("east-1", "E", 1432, 572, 685, 11),
         ("east-2", "W", 1318, 895, 1010, 12), ("east-2", "E", 1425, 875, 1000, 12),
         ("south-row", "S", 1270, 803, 836, 10), ("south-row", "S", 1266, 838, 868, 10), ("south-row", "S", 1256, 980, 1035, 10), ("south-row", "S", 1250, 1080, 1114, 10), ("south-row", "S", 1250, 1117, 1147, 10),
         ("south-west", "S", 1322, 572, 619, 9), ("south-west", "S", 1322, 622, 645, 9), ("centre-1", "N", 467, 640, 655, 6), ("centre-1", "S", 704, 512, 526, 6), ("centre-1", "S", 780, 703, 718, 6),
         ("centre-1", "E", 910, 545, 562, 6), ("centre-1", "E", 922, 655, 672, 6), ("centre-1", "E", 922, 715, 735, 6), ("centre-2", "N", 807, 562, 580, 6), ("centre-2", "W", 487, 925, 942, 6),
         ("centre-2", "S", 1008, 490, 505, 6), ("centre-2", "S", 1047, 690, 708, 6), ("centre-3", "W", 760, 878, 890, 6), ("centre-3", "S", 1013, 778, 792, 6), ("centre-3", "S", 1013, 838, 855, 6),
         ("centre-3", "S", 1084, 963, 976, 6), ("centre-3", "S", 1042, 1162, 1180, 6), ("centre-3", "N", 843, 1155, 1171, 6)]

stacks = [{**s, "r": back(s["rect"]), "hole": back(s["stair"]) if s.get("stair") else None} for s in site["stacks"]]
cores = [{**s, "r": back(s["rect"])} for s in site["solids"] if not s["label"]]
CORE_OF = {"centre-1-core": "centre-1", "north-core": "north", "pool-core": "pool-block", "south-west-core": "south-west"}
by_cluster = {}
for s in stacks:
    by_cluster.setdefault(s["cluster"], []).append(s)


def open_edges(pieces, others):
    """Stretches of outside wall of some rects: (side, plan coordinate, from, to), leaving out what
    touches the other rects."""
    out = []
    for i, (x0, y0, x1, y1) in enumerate(pieces):
        rest = [r for k, r in enumerate(pieces) if k != i] + others
        for side, at, a, b in (("N", y0, x0, x1), ("S", y1, x0, x1), ("W", x0, y0, y1), ("E", x1, y0, y1)):
            spans = [(a, b)]
            for p, q, r, t in rest:
                lo, hi, near, far = (p, r, q, t) if side in "NS" else (q, t, p, r)
                d = {"N": far >= at - 0.8 and near < at - 0.8, "S": near <= at + 0.8 and far > at + 0.8,
                     "W": far >= at - 0.8 and near < at - 0.8, "E": near <= at + 0.8 and far > at + 0.8}[side]
                if d:
                    spans = [z for c, e in spans for z in ((c, min(e, lo)), (max(c, hi), e)) if z[1] - z[0] > 1.5]
            out += [(side, at, c, e) for c, e in spans]
    return out


def in_bay(cluster, side, at, a, b):
    return [(p, q, d) for c, s, w, p, q, d in BAYS if c == cluster and s == side and abs(w - at) < 1.5 and q > a + 1 and p < b - 1]


for cluster, members in by_cluster.items():
    parts = []
    cr = [c for c in cores if CORE_OF[c["id"]] == cluster]
    holes = {tuple(s["hole"]): s for s in members if s["hole"]}
    floors = members[0]["floors"]
    top = floors * H
    body = {s["id"]: [s["r"]] for s in members}
    for s in members:
        for h in holes:
            body[s["id"]] = cut(body[s["id"]], h)
    core_body = [c["r"] for c in cr]
    everything = [r for rs in body.values() for r in rs] + core_body

    for s in members:
        mine = body[s["id"]]
        others = [r for k, rs in body.items() if k != s["id"] for r in rs] + core_body
        edges = open_edges(mine, others)
        roof = Mesh()
        for r in mine:
            roof.box(*r, top - 0.02, top + 0.12, "wall", "roof")
        for f, unit in enumerate(s["units"]):
            z = f * H
            m = Mesh()
            for r in mine:
                m.box(*r, z, z + H - 0.02, "wall")
            for side, at, a, b in edges:
                w = Wall(m, side, at, a, b)
                flip = side in "NE"  # distances run the other way along these sides
                pos = lambda t: ((b - t) if flip else (t - a)) * P
                bays = []
                for p, q, d in in_bay(cluster, side, at, a, b):
                    lo, hi = sorted((pos(max(p, a)), pos(min(q, b))))
                    bays.append((lo, hi))
                    w.balcony(lo, hi, z, d * P)
                    if f == floors - 1:
                        w.tiles(roof, lo - 0.05, hi + 0.05, top, d * P)
                in_opening = any(h[0] - 1 <= (at if side in "WE" else (a + b) / 2) <= h[2] + 1 and h[1] - 1 <= ((a + b) / 2 if side in "WE" else at) <= h[3] + 1 for h in holes)
                if in_opening:
                    if w.L > 1.4:  # front door, off the stairs
                        w.panel(w.L / 2 - 0.45, w.L / 2 + 0.45, z + 0.02, z + 2.1, 0.03, "dark")
                    continue
                n = max(1, round(w.L / 3.4)) if w.L > 1.7 else 0
                for k in range(n):
                    c = (k + 0.5) * w.L / n
                    if not any(lo - 0.8 < c < hi + 0.8 for lo, hi in bays):
                        w.window(c, z + 0.95, 1.35 if (k + unit) % 3 else 0.8, 1.2)
            parts.append(m.finish(f"unit_{unit}"))
        for side, at, a, b in edges:  # low white edge round the roof
            w = Wall(roof, side, at, a, b)
            w.panel(0, w.L, top + 0.1, top + 0.5, 0.02, "rim")
            A, B, C, D = w.at(0, 0.02), w.at(w.L, 0.02), w.at(w.L, -0.22), w.at(0, -0.22)
            roof.face([(*q, top + 0.5) for q in (A, B, C, D)], "rim")
            roof.face([(*q, zz) for q, zz in ((C, top + 0.1), (D, top + 0.1), (D, top + 0.5), (C, top + 0.5))][::-1], "rim")
        # Numbers on the largest clear piece of roof, a rooftop unit or two beside them
        r = max(mine, key=lambda q: min(q[2] - q[0], 95) * min(q[3] - q[1], 60))
        cu, cv, wd, dp = (r[0] + r[2]) / 2, (r[1] + r[3]) / 2, r[2] - r[0], r[3] - r[1]
        for k in range(2):
            au, av = r[0] + wd * 0.2 + k * 13, r[1] + dp * (0.17 if floors < 3 else 0.12)
            roof.box(au, av, au + 9, av + 7, top + 0.1, top + 0.75, "unit")
        parts.append(roof.finish(f"roof_{s['id']}"))
        text = str(s["units"][0]) if floors >= 3 else s["label"]
        parts.append(label_object(s["id"], text, cu, cv + dp * 0.12, wd * P, dp * P * 0.72, top + 0.12))

    # Stairs in the openings two stacks share, climbing in from the outside wall to the floor 2 landing
    for h, s in holes.items():
        st = Mesh()
        a, b, c, d = h
        st.flat([(a, b), (c, b), (c, d), (a, d)], 0.05, "stair")
        inside = lambda u_, v_: any(q[0] - 2 <= u_ <= q[2] + 2 and q[1] - 2 <= v_ <= q[3] + 2 for q in everything)
        ends = [("N", inside((a + c) / 2, b - 6)), ("S", inside((a + c) / 2, d + 6))] if (d - b) > (c - a) * 1.3 else [("W", inside(a - 6, (b + d) / 2)), ("E", inside(c + 6, (b + d) / 2))]
        open_side = next((e for e, blocked in ends if not blocked), ends[0][0])
        length = (d - b if open_side in "NS" else c - a) * P
        n = 16
        run = min(length - 1.3, n * 0.28)

        def along(t0, t1, w0, w1):
            """Plan box from distances in metres from the open end and shares of the width."""
            t0, t1 = t0 / P, t1 / P
            if open_side == "N":
                return a + (c - a) * w0, b + t0, a + (c - a) * w1, b + t1
            if open_side == "S":
                return a + (c - a) * w0, d - t1, a + (c - a) * w1, d - t0
            if open_side == "W":
                return a + t0, b + (d - b) * w0, a + t1, b + (d - b) * w1
            return c - t1, b + (d - b) * w0, c - t0, b + (d - b) * w1

        start = max(0.3, length - 1.3 - run)
        for k in range(n):
            t = start + run * k / n
            st.box(*along(t, t + run / n + 0.02, 0.08, 0.62), H * (k + 1) / n - 0.2, H * (k + 1) / n, "stair", bottom=True)
        st.box(*along(start + run, length, 0.02, 0.98), H - 0.2, H, "stair", bottom=True)
        p0, p1 = along(start, start, 0.62, 0.62), along(start + run, start + run, 0.62, 0.62)
        st.rail([(X(p0[0]), Y(p0[1]), H / n), (X(p1[0]), Y(p1[1]), H)], height=0.95, bars=3, material="stairrail")
        q0, q1 = along(start + run, start + run, 0.62, 0.62), along(start + run, start + run, 0.98, 0.98)
        st.rail([(X(q0[0]), Y(q0[1])), (X(q1[0]), Y(q1[1]))], H, 0.95, 3, "stairrail")
        parts.append(st.finish(f"stair_{s['stairOf']}"))

    shell = Mesh()
    for c in cr:
        shell.box(*c["r"], 0, top + 0.12, "wall", "roof")
    if cluster == "north":
        # Garage level: open on the north side, on columns; its other walls go down to the drive
        shell.box(202, 250, 1452, 300, LOW, 0, "dark")
        shell.box(202, 300, 1437, 408, LOW, 0, "wall")
        shell.box(202, 217, 1452, 250, -0.35, 0, "wall2", bottom=True)
        for k in range(31):
            u = 205 + k * 41.2
            shell.box(u, 219, u + 4, 223, LOW, -0.3, "wall")
        # Outside stairs at both ends, with red tile over them, and the taller part over the entrance
        for u0, u1, v0, v1, side, at in ((202, 240, 255, 318, "W", 202), (1414, 1452, 258, 322, "E", 1452)):
            shell.box(u0, v0 + 18, u1, v1 - 18, top, top + 1.9, "wall", "roof")
            w = Wall(shell, side, at, v0 + 20, v1 - 20)
            for lv in range(-1, 3):
                w.panel(0.1, w.L - 0.1, lv * H + 0.5, (lv + 1) * H - 0.1, 0.04, "dark")
                w.panel(0.0, w.L, lv * H + 0.1, lv * H + 0.5, 0.06, "rim")
            w.tiles(shell, 0, w.L, top + 1.9, 0.5, 0.9)
        shell.box(650, 345, 697, 410, 0, top + 2.4, "wall", "roof")
        w = Wall(shell, "S", 410, 650, 697)
        w.tiles(shell, 0, w.L, top + 1.0, 0.9, 1.4)
        for lv in range(3):
            w.panel(w.L / 2 - 1.1, w.L / 2 + 1.1, lv * H + 0.1, lv * H + 2.4, 0.04, "recess" if lv else "dark")
        for q in ((1192, 295, 1255, 299), (1192, 361, 1255, 365), (1192, 295, 1196, 365), (1251, 295, 1255, 365)):
            shell.box(*q, top + 0.1, top + 1.3, "rim")
        shell.box(1205, 318, 1240, 350, top + 0.1, top + 1.0, "unit")
        # Link to the pool block
        shell.box(1144, 408, 1189, 463, H, top + 1.6, "wall", "roof", True)
        shell.box(1144, 408, 1150, 463, 0, H, "wall2")
    if cluster == "pool-block":
        shell.box(1062.5, 463, 1243.5, 775, LOW, 0.0, "wall")
        w = Wall(shell, "E", 1243.5, 463, 700)
        for k in range(6):
            w.panel(0.8 + k * 4.1, 3.8 + k * 4.1, LOW + 0.5, LOW + 2.4, 0.04, "dark")
        shell.box(1143, 698, 1166, 777, 0, top + 2.6, "wall", "roof")
        w = Wall(shell, "S", 777, 1143, 1166)
        w.tiles(shell, 0, w.L, top + 1.2, 0.5, 1.2)
        for lv in range(3):
            w.panel(0.3, w.L - 0.3, lv * H + 0.4, lv * H + 2.5, 0.04, "dark")
    if shell.f:
        parts.append(shell.finish(f"shell_{cluster}"))
    holder = bpy.data.objects.new(f"detail_{cluster}", None)
    scene.collection.objects.link(holder)
    for o in parts:
        o.parent = holder

# ---------------------------------------------------------------- the Rec Room and the office sign
for so in site["solids"]:
    if so["id"] == "office":
        a, b, c, d = back(so["rect"])
        m = Mesh()
        for u in (a + 2, c - 4):
            m.box(u, (b + d) / 2, u + 2, (b + d) / 2 + 2, 0, 2.6, "unit")
        m.finish("building_office")
        label_object("office", "OFFICE", (a + c) / 2, (b + d) / 2, 6.5, 3.2, 2.6)
    elif so["id"] == "rec-room":
        a, b, c, d = back(so["rect"])
        m = Mesh()
        m.flat([(a, b), (c, b), (c, d), (a, d)], 0.05, "path")
        for k in range(6):
            for v in (b + 3, d - 6):
                u = a + 3 + k * (c - a - 9) / 5
                m.box(u, v, u + 4, v + 4, 0, 3.0, "wall")
        m.finish("building_rec-room")
        roof = Mesh()  # red tile, hipped, as seen from above
        lo = [(a - 4, d + 4), (c + 4, d + 4), (c + 4, b - 4), (a - 4, b - 4)]
        hi = [(a + 48, (b + d) / 2 + 10), (c - 48, (b + d) / 2 + 10), (c - 48, (b + d) / 2 - 10), (a + 48, (b + d) / 2 - 10)]
        for i in range(4):
            j = (i + 1) % 4
            roof.face([(X(lo[i][0]), Y(lo[i][1]), 3.0), (X(lo[j][0]), Y(lo[j][1]), 3.0), (X(hi[j][0]), Y(hi[j][1]), 5.2), (X(hi[i][0]), Y(hi[i][1]), 5.2)], "tile")
        roof.face([(X(u), Y(v), 5.2) for u, v in hi], "tile")
        roof.finish("roof_rec-room")
        label_object("rec-room", "REC ROOM", (a + c) / 2, (b + d) / 2, 12, 3.6, 5.2)

# ---------------------------------------------------------------- export
bpy.ops.export_scene.gltf(filepath=OUT_PATH, export_format="GLB", export_yup=True, export_apply=True, export_extras=False,
                          export_normals=False, export_cameras=False, export_lights=False)
print(f"Exported {OUT_PATH} with {len(scene.objects)} objects, {sum(len(o.data.polygons) for o in scene.objects if o.type == 'MESH')} faces")
