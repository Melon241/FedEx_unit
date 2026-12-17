"""Builds the Burbank complex 3D model from src/data/burbank-site.json and exports a GLB.

Run with Blender 4.3 or later, last built with 5.3 (no window opens):
  "C:/Program Files/Blender Foundation/Blender 5.3/blender.exe" --background --factory-startup \
      --python scripts/burbank/build_model.py -- src/data/burbank-site.json public/models/burbank.glb [preview.png]

Every unit on every floor is its own object named unit_<number> (unit_48, unit_217), so the app
can highlight one unit. Roofs are roof_<stack id>, roof labels label_<stack id>, stairwells
stair_<stack id>. Everything else
(ground, roads, parking, pool, trees) is merged into a few objects to keep the file small.

Blender is Z-up; the glTF exporter turns that into Y-up, so in the app x = east and z = south,
both in metres from the layout origin.
"""

import json
import math
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if len(argv) < 2:
    raise SystemExit("usage: blender --background --python build_model.py -- site.json out.glb [preview.png]")
SITE_PATH, OUT_PATH = argv[0], argv[1]
PREVIEW_PATH = argv[2] if len(argv) > 2 else None

with open(SITE_PATH, encoding="utf-8") as f:
    site = json.load(f)

S = site["scale"]
OX, OY = site["origin"]
H = site["floorHeight"]


def px(x, y):
    """Layout pixels to Blender metres (X east, Y north)."""
    return (x - OX) * S, -(y - OY) * S


# ---------------------------------------------------------------- scene and materials
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

_materials = {}


def mat(name, rgb, rough=0.8, alpha=1.0):
    if name in _materials:
        return _materials[name]
    m = bpy.data.materials.new(name)
    if hasattr(m, "use_nodes") and not m.use_nodes:
        m.use_nodes = True  # always on from Blender 5
    bsdf = m.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Roughness"].default_value = rough
    m.diffuse_color = (*rgb, 1.0)
    _materials[name] = m
    return m


def srgb(hexstr):
    """Hex colour to linear RGB, which is what Blender stores."""
    h = hexstr.lstrip("#")
    out = []
    for i in (0, 2, 4):
        c = int(h[i : i + 2], 16) / 255
        out.append(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4)
    return tuple(out)


M = {
    "lawn": mat("Lawn", srgb("#8fc46a")),
    "walk": mat("Walkway", srgb("#e6dcc4")),
    "asphalt": mat("Asphalt", srgb("#5d6166")),
    "road": mat("Road", srgb("#45484c")),
    "stripe": mat("Stripe", srgb("#f4f4f0")),
    "yellow": mat("RoadLine", srgb("#e8c53a")),
    "sidewalk": mat("Sidewalk", srgb("#d9d4c7")),
    "wall": mat("Wall", srgb("#ead9b8")),
    "trim": mat("Trim", srgb("#b9a27c")),
    "window": mat("Window", srgb("#3c4a57"), rough=0.3),
    "roof": mat("Roof", srgb("#a6503a")),
    "deck": mat("PoolDeck", srgb("#d8d8d2")),
    "water": mat("Water", srgb("#4fb3e0"), rough=0.1),
    "fence": mat("Fence", srgb("#3a3a3a")),
    "trunk": mat("Trunk", srgb("#7a5534")),
    "leaf": mat("Leaves", srgb("#3f8f3a")),
    "palm": mat("Palm", srgb("#4d9a44")),
    "plate": mat("LabelPlate", srgb("#ffffff"), rough=0.5),
    "ink": mat("LabelInk", srgb("#1b1b1b")),
    "stair": mat("Stair", srgb("#cfc8bb")),
    "rail": mat("Railing", srgb("#3f8f8c"), rough=0.5),
}


class Batch:
    """Collects geometry for one object, with one material slot per material used."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.slots = []

    def _slot(self, material):
        if material not in self.slots:
            self.slots.append(material)
        return self.slots.index(material)

    def _tag(self, faces, material):
        idx = self._slot(material)
        for face in faces:
            face.material_index = idx

    def box(self, x0, y0, x1, y1, z0, z1, material, grow=0.0):
        """Box from a layout pixel rect, z in metres; grow (metres) widens it on every side."""
        ax, ay = px(min(x0, x1), max(y0, y1))
        bx, by = px(max(x0, x1), min(y0, y1))
        ax, ay, bx, by = ax - grow, ay - grow, bx + grow, by + grow
        self.box_m(ax, ay, bx, by, z0, z1, material)

    def box_m(self, ax, ay, bx, by, z0, z1, material):
        before = set(self.bm.faces)
        size = Vector((bx - ax, by - ay, z1 - z0))
        centre = Vector(((ax + bx) / 2, (ay + by) / 2, (z0 + z1) / 2))
        m = Matrix.Translation(centre) @ Matrix.Diagonal((*size, 1.0))
        bmesh.ops.create_cube(self.bm, size=1.0, matrix=m)
        self._tag(set(self.bm.faces) - before, material)

    def sphere(self, cx, cy, z, r, material, squash=1.0, subdiv=1):
        before = set(self.bm.faces)
        m = Matrix.Translation((cx, cy, z)) @ Matrix.Diagonal((1, 1, squash, 1))
        bmesh.ops.create_icosphere(self.bm, subdivisions=subdiv, radius=r, matrix=m)
        self._tag(set(self.bm.faces) - before, material)

    def cylinder(self, cx, cy, z0, z1, r, material, segments=8):
        before = set(self.bm.faces)
        m = Matrix.Translation((cx, cy, (z0 + z1) / 2))
        bmesh.ops.create_cone(
            self.bm, cap_ends=True, segments=segments, radius1=r, radius2=r, depth=z1 - z0, matrix=m
        )
        self._tag(set(self.bm.faces) - before, material)

    def mesh_from(self, obj, material):
        """Adds another object's evaluated mesh (e.g. converted text) in world space."""
        depsgraph = bpy.context.evaluated_depsgraph_get()
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        mesh.transform(obj.matrix_world)
        before = set(self.bm.faces)
        self.bm.from_mesh(mesh)
        evaluated.to_mesh_clear()
        self._tag(set(self.bm.faces) - before, material)

    def finish(self):
        mesh = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        for m in self.slots:
            mesh.materials.append(m)
        obj = bpy.data.objects.new(self.name, mesh)
        scene.collection.objects.link(obj)
        return obj


# ---------------------------------------------------------------- ground, roads, parking
ground = Batch("ground")
gx0, gy0, gx1, gy1 = site["ground"]
ground.box(gx0, gy0, gx1, gy1, -0.3, 0.0, M["lawn"])
for x0, y0, x1, y1 in site["sidewalks"]:
    ground.box(x0, y0, x1, y1, 0.0, 0.08, M["sidewalk"])
for road in site["roads"]:
    x0, y0, x1, y1 = road["rect"]
    ground.box(x0, y0, x1, y1, 0.0, 0.03, M["road"])
    # Dashed centre line along the long side
    if x1 - x0 < y1 - y0:
        cx = (x0 + x1) / 2
        y = y0
        while y < y1:
            ground.box(cx - 0.7, y, cx + 0.7, min(y + 18, y1), 0.03, 0.045, M["yellow"])
            y += 36
    else:
        cy = (y0 + y1) / 2
        x = x0
        while x < x1:
            ground.box(x, cy - 0.7, min(x + 18, x1), cy + 0.7, 0.03, 0.045, M["yellow"])
            x += 36

STALL_PX = 2.7 / S
for lot in site["parking"]:
    x0, y0, x1, y1 = lot["rect"]
    ground.box(x0, y0, x1, y1, 0.0, 0.04, M["asphalt"])
    if lot["stalls"] == "x":
        x = x0
        while x <= x1:
            ground.box(x - 0.5, y0 + 2, x + 0.5, y0 + (y1 - y0) * 0.75, 0.04, 0.055, M["stripe"])
            x += STALL_PX
    else:
        y = y0
        while y <= y1:
            # Stalls on both sides of the aisle when the lot is wide enough
            depth = min(x1 - x0, 5.2 / S)
            ground.box(x0 + 2, y - 0.5, x0 + depth, y + 0.5, 0.04, 0.055, M["stripe"])
            if x1 - x0 > 2.2 * depth:
                ground.box(x1 - depth, y - 0.5, x1 - 2, y + 0.5, 0.04, 0.055, M["stripe"])
            y += STALL_PX

# Courtyard walkways: a light band around every building
for st in site["stacks"] + site["solids"]:
    x0, y0, x1, y1 = st["rect"]
    ground.box(x0, y0, x1, y1, 0.0, 0.02, M["walk"], grow=1.4)

pool = site["pool"]
ground.box(*pool["fence"], 0.0, 0.06, M["deck"])
ground.box(*pool["water"], 0.06, 0.09, M["water"])
fx0, fy0, fx1, fy1 = pool["fence"]
for rect in ([fx0, fy0, fx1, fy0 + 2], [fx0, fy1 - 2, fx1, fy1], [fx0, fy0, fx0 + 2, fy1], [fx1 - 2, fy0, fx1, fy1]):
    ground.box(*rect, 0.06, 1.2, M["fence"])
sx, sy, sr = pool["spa"]
cx, cy = px(sx, sy)
ground.cylinder(cx, cy, 0.0, 0.35, sr * S, M["deck"], segments=16)
ground.cylinder(cx, cy, 0.35, 0.38, sr * S * 0.8, M["water"], segments=16)
ground.finish()

# ---------------------------------------------------------------- trees
trees = Batch("trees")
for x, y, r in site["trees"]:
    cx, cy = px(x, y)
    rad = r * S * 0.95
    trees.cylinder(cx, cy, 0.0, 2.4, 0.25, M["trunk"], segments=6)
    trees.sphere(cx, cy, 2.4 + rad * 0.8, rad, M["leaf"], squash=0.85)
for x, y in site["palms"]:
    cx, cy = px(x, y)
    trees.cylinder(cx, cy, 0.0, 7.5, 0.18, M["trunk"], segments=6)
    trees.sphere(cx, cy, 7.6, 2.2, M["palm"], squash=0.35)
trees.finish()


# ---------------------------------------------------------------- buildings
def label_object(stack_id, text, x0, y0, x1, y1, z):
    """White plate with the unit numbers, lying on the roof so it reads from above (north up)."""
    w_m = (x1 - x0) * S
    d_m = (y1 - y0) * S
    char_w = 0.62 if text.isupper() else 0.56
    size = max(0.9, min(2.2, w_m * 0.82 / max(1, len(text) * char_w), d_m * 0.5))
    curve = bpy.data.curves.new(f"txt_{stack_id}", "FONT")
    curve.body = text
    curve.align_x = "CENTER"
    curve.align_y = "CENTER"
    curve.size = size
    curve.resolution_u = 2  # few curve points keep the file small
    curve.fill_mode = "FRONT"
    tobj = bpy.data.objects.new(f"txt_{stack_id}", curve)
    scene.collection.objects.link(tobj)
    cx, cy = px((x0 + x1) / 2, (y0 + y1) / 2)
    tobj.location = (cx, cy, z + 0.12)
    bpy.context.view_layer.update()

    b = Batch(f"label_{stack_id}")
    tw = len(text) * size * char_w + 0.6
    th = size + 0.5
    b.box_m(cx - tw / 2, cy - th / 2, cx + tw / 2, cy + th / 2, z, z + 0.1, M["plate"])
    b.mesh_from(tobj, M["ink"])
    bpy.data.objects.remove(tobj)
    return b.finish()


trim = Batch("building_trim")
windows = Batch("windows")


def add_windows(x0, y0, x1, y1, floors):
    """Dark window bands on the two long faces of each floor."""
    w_m, d_m = (x1 - x0) * S, (y1 - y0) * S
    for f in range(floors):
        z0, z1 = f * H + 1.0, f * H + 2.2
        if w_m >= d_m:
            for yy, side in ((y0, -1), (y1, 1)):
                ax, _ = px(x0, yy)
                bx, by = px(x1, yy)
                inset = w_m * 0.18
                off = 0.06 * side
                windows.box_m(ax + inset, by - 0.05 - off, bx - inset, by + 0.05 - off, z0, z1, M["window"])
        else:
            for xx, side in ((x0, -1), (x1, 1)):
                ax, ay = px(xx, y1)
                _, by = px(xx, y0)
                inset = d_m * 0.18
                off = 0.06 * side
                windows.box_m(ax - 0.05 + off, ay + inset, ax + 0.05 + off, by - inset, z0, z1, M["window"])


STEPS = 16
TREAD_M = 0.28


def add_stairs(b, sx0, sy0, sx1, sy1, height):
    """Open stairwell in the east end of a building: stairs climb north from the south edge to a
    landing at the top floor, with a teal railing on the open (east) side, like the street photos."""
    tread = TREAD_M / S
    rise = height / STEPS
    inset = 0.12 / S
    rail = 0.05 / S
    for i in range(STEPS):
        ya, yb = sy1 - (i + 1) * tread, sy1 - i * tread
        top = (i + 1) * rise
        b.box(sx0 + inset, ya, sx1 - inset, yb, top - 0.18, top, M["stair"])
        # Stringers under each tread, so the flight reads as one sloped run
        b.box(sx0 + inset, ya, sx0 + inset + rail * 2, yb, max(0.0, top - 0.55), top, M["stair"])
        b.box(sx1 - inset - rail * 2, ya, sx1 - inset, yb, max(0.0, top - 0.55), top, M["stair"])
        # Handrail on the open side
        b.box(sx1 - inset - rail, ya, sx1 - inset, yb, top + 0.9, top + 0.98, M["rail"])
        if i % 4 == 3 or i == 0:
            b.box(sx1 - inset - rail, ya, sx1 - inset, ya + rail * 2, top, top + 0.98, M["rail"])
    land_y1 = sy1 - STEPS * tread
    # Landing at the top floor, the width of the stairwell
    b.box(sx0, sy0, sx1, land_y1, height - 0.22, height, M["stair"])
    for x0_, y0_, x1_, y1_ in (
        (sx1 - inset - rail, sy0, sx1 - inset, land_y1),
        (sx0, sy0, sx1, sy0 + rail * 2),
    ):
        b.box(x0_, y0_, x1_, y1_, height + 0.9, height + 0.98, M["rail"])
    y = sy0
    while y < land_y1:
        b.box(sx1 - inset - rail, y, sx1 - inset, y + rail * 2, height, height + 0.98, M["rail"])
        y += 1.2 / S
    # Landing columns down to the ground
    for cy in (sy0 + rail * 3, land_y1 - rail * 3):
        b.box(sx1 - inset - rail * 3, cy - rail * 2, sx1 - inset, cy + rail * 2, 0.0, height - 0.22, M["trim"])


for st in site["stacks"]:
    x0, y0, x1, y1 = st["rect"]
    sid = st["id"]
    stair = st.get("stair")
    # Units stop at the stairwell, which is open through every floor
    ux1 = stair[0] if stair else x1
    for f, unit in enumerate(st["units"]):
        b = Batch(f"unit_{unit}")
        b.box(x0, y0, ux1, y1, f * H + 0.04, (f + 1) * H - 0.04, M["wall"], grow=-0.06)
        b.finish()
        if f > 0:
            trim.box(x0, y0, ux1, y1, f * H - 0.12, f * H + 0.12, M["trim"], grow=0.05)
    add_windows(x0, y0, ux1, y1, st["floors"])
    if stair:
        sb = Batch(f"stair_{sid}")
        add_stairs(sb, *stair, (st["floors"] - 1) * H)
        sb.finish()
    top = st["floors"] * H
    roof = Batch(f"roof_{sid}")
    roof.box(x0, y0, x1, y1, top, top + 0.45, M["roof"], grow=0.25)
    roof.finish()
    # Three-storey stacks are narrow: the roof shows the floor 1 number, like the site map
    roof_text = str(st["units"][0]) if st["floors"] >= 3 else st["label"]
    label_object(sid, roof_text, x0, y0, x1, y1, top + 0.45)

POST_PX = 0.35 / S  # half a post, in pixels


def add_posts(b, x0, y0, x1, y1, top):
    """Posts round the edge of a walk-through roof, about every 4 m, with open space between."""
    step = 4.0 / S
    xs = [x0 + POST_PX + i * (x1 - x0 - 2 * POST_PX) / max(1, round((x1 - x0) / step)) for i in range(round((x1 - x0) / step) + 1)]
    ys = [y0 + POST_PX + i * (y1 - y0 - 2 * POST_PX) / max(1, round((y1 - y0) / step)) for i in range(round((y1 - y0) / step) + 1)]
    spots = {(x, y) for x in xs for y in (ys[0], ys[-1])} | {(x, y) for y in ys for x in (xs[0], xs[-1])}
    for x, y in spots:
        b.box(x - POST_PX, y - POST_PX, x + POST_PX, y + POST_PX, 0.0, top - 0.04, M["trim"])


for so in site["solids"]:
    x0, y0, x1, y1 = so["rect"]
    top = so["floors"] * H
    b = Batch(f"building_{so['id']}")
    if so.get("passThrough"):
        # People walk through the Rec Room from the front gate: a paved floor and a roof on posts
        b.box(x0, y0, x1, y1, 0.0, 0.05, M["walk"])
        add_posts(b, x0, y0, x1, y1, top)
    else:
        b.box(x0, y0, x1, y1, 0.0, top - 0.04, M["wall"], grow=-0.06)
    b.finish()
    roof = Batch(f"roof_{so['id']}")
    roof.box(x0, y0, x1, y1, top, top + 0.45, M["roof"], grow=0.25 if so["label"] else 0.0)
    roof.finish()
    if so["label"]:
        if not so.get("passThrough"):
            add_windows(x0, y0, x1, y1, so["floors"])
        label_object(so["id"], so["label"], x0, y0, x1, y1, top + 0.45)

trim.finish()
windows.finish()

# ---------------------------------------------------------------- export
bpy.ops.export_scene.gltf(
    filepath=OUT_PATH,
    export_format="GLB",
    export_yup=True,
    export_apply=True,
    export_extras=False,
    export_cameras=False,
    export_lights=False,
)
print(f"Exported {OUT_PATH} with {len(scene.objects)} objects")

# ---------------------------------------------------------------- optional preview render
if PREVIEW_PATH:
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy = 3.5
    sun_obj = bpy.data.objects.new("sun", sun)
    sun_obj.rotation_euler = (math.radians(40), math.radians(15), math.radians(30))
    scene.collection.objects.link(sun_obj)
    cam = bpy.data.cameras.new("cam")
    cam.type = "ORTHO"
    cam.ortho_scale = 1500 * S
    cam_obj = bpy.data.objects.new("cam", cam)
    cam_obj.location = (0, 0, 200)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "MATERIAL"
    scene.display.shading.show_shadows = True
    scene.render.resolution_x = 1500
    scene.render.resolution_y = 1000
    scene.render.filepath = PREVIEW_PATH
    bpy.ops.render.render(write_still=True)
    print(f"Preview {PREVIEW_PATH}")
