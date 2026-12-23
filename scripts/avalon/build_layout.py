"""Builds the Avalon Woodland Hills layout from scripts/avalon/plan.json.

  python scripts/avalon/build_layout.py            (needs numpy, scipy, shapely, pillow)

Writes
  src/data/avalon-site.json        what the app routes and searches on
  scripts/avalon/build/model.json  geometry for build_model.py (Blender)
  scripts/avalon/build/*.jpg       ground picture and number atlas for the model

Layout points are plan points: x to the right (west-south-west), y down (towards Ventura Blvd).

Where things come from
- Outlines, unit positions, paths, roads and every stair tread: the community plan PDF.
- Scale, rotation and GPS position: the plan outlines fitted onto the building footprints in
  OpenStreetMap (LA County survey). They match to well under a metre.
- Courtyard heights: county roof heights less the storeys. Road heights are estimated from the same
  data and the street photos, so slopes are right in shape but only good to a metre or two.
- Elevators: the boxes the plan marks "M". Seen from straight above, all 12 buildings have a small
  tower with a dark pyramid roof there; the courtyard photos of 9 and 10 show it is the teal tower
  with the building number.
- Courtyard level of Buildings 9 and 12: the signs in the photo of 9 send you to 218-223 from the
  courtyard, and its upper bridges are where floors 4 and 5 would be, so that courtyard is floor 2.
  12 has the same units and is taken to be the same.
"""

import base64
import json
import math
import re
from pathlib import Path

import numpy as np
import shapely
from PIL import Image, ImageDraw, ImageFont
from scipy.interpolate import RBFInterpolator
from scipy.ndimage import binary_dilation, label
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

HERE = Path(__file__).parent
ROOT = HERE.parent.parent
OUT = HERE / "build"
OUT.mkdir(exist_ok=True)
plan = json.loads((HERE / "plan.json").read_text(encoding="utf-8"))

SCALE = 0.5224  # metres per plan point, from the footprint fit
UP_BEARING = 162.9  # compass bearing of "up" on the plan: the hill is to the south-south-east
ORIGIN = (440.0, 335.0)
_LAT, _LNG = 34.16708, -118.57930
CENTER = {"latitude": round(_LAT + 5.99423 / 110540, 7),
          "longitude": round(_LNG - 7.80951 / (111320 * math.cos(math.radians(_LAT))), 7)}
FLOOR = 3.0  # storey height, metres
LOFT = 2.4  # top floor lofts and parapet above the last full storey

ADDRESS = {int(k): v for k, v in plan["buildings"].items()}
# Building: (box on the plan, courtyard height in metres above Ventura Blvd, street-side +1 = units 01 on the right)
BUILD = {
    1: ((578, 393, 702, 468), 8.0), 2: ((407, 392, 533, 467), 7.5),
    3: ((279, 392, 403, 466), 6.0), 4: ((148, 391, 273, 465), 4.5),
    5: ((148, 300, 273, 375), 16.5), 6: ((279, 301, 403, 376), 17.0),
    7: ((409, 302, 533, 377), 20.5), 8: ((592, 302, 717, 377), 14.3),
    9: ((608, 203, 733, 277), 23.0), 10: ((477, 202, 602, 277), 23.0),
    11: ((343, 202, 468, 276), 22.5), 12: ((212, 201, 337, 275), 23.5),
}
# Floor number at courtyard level, where it is not 1
COURT_FLOOR = {9: 2, 12: 2}
# Boxes marked "M" on the plan: the elevator towers
LIFT = {1: (622, 433), 2: (487, 431), 3: (323, 431), 4: (228, 431), 5: (228, 340), 6: (323, 341),
        7: (488, 342), 8: (637, 342), 9: (652, 243), 10: (557, 242), 11: (388, 242), 12: (291, 241)}

# ------------------------------------------------------------------ unit positions
units = {b: {} for b in BUILD}
for num, spots in plan["numbers"].items():
    for x, y in spots:
        b = next(b for b, ((x0, y0, x1, y1), _) in BUILD.items() if x0 <= x <= x1 and y0 <= y <= y1)
        assert num not in units[b], (b, num)
        units[b][num] = (x, y)
assert sum(map(len, units.values())) == 663

# ------------------------------------------------------------------ building shapes
walls = [Polygon(s).buffer(0) for s in plan["walls"]]
vlines, hlines = [], []
for s in plan["lines"]:
    for a, b in zip(s, s[1:]):
        (vlines if abs(a[0] - b[0]) < 0.6 and abs(a[1] - b[1]) > 4 else
         hlines if abs(a[1] - b[1]) < 0.6 and abs(a[0] - b[0]) > 8 else []).append((a, b))


def split_x(xa, xb, y0, y1):
    """Printed divider between two neighbouring units, or half way when the plan has none."""
    lo, hi = sorted((xa, xb))
    hits = [a[0] for a, b in vlines if lo < a[0] < hi and min(a[1], b[1]) < y1 and max(a[1], b[1]) > y0]
    mid = (lo + hi) / 2
    return min(hits, key=lambda x: abs(x - mid)) if hits else mid


def biggest(g):
    if g.is_empty:
        return None
    return max(getattr(g, "geoms", [g]), key=lambda p: p.area)


def row_cells(wing, anchors):
    """Splits a wing into side by side units by their printed dividers."""
    order = sorted(anchors.items(), key=lambda kv: kv[1][0])
    x0, y0, x1, y1 = wing.bounds
    cuts = [x0 - 1] + [split_x(a[1][0], b[1][0], a[1][1] - 6, a[1][1] + 6) for a, b in zip(order, order[1:])] + [x1 + 1]
    return {k: biggest(wing.intersection(box(cuts[i], y0 - 1, cuts[i + 1], y1 + 1))) for i, (k, _) in enumerate(order)}


def hill_cells(wing, anchors):
    """The L-shaped end of the hillside wing: 06, 08, 10 at the back, 07 and 09 on the courtyard, 11, 12 at the end."""
    at = {k[1:]: v for k, v in anchors.items()}
    x0, y0, x1, y1 = wing.bounds
    left = at["11"][0] < at["06"][0]
    ends = [k for k in anchors if k[1:] in ("11", "12")]
    xc = split_x(at["11"][0], at["10"][0], at["11"][1] - 8, at["11"][1] + 4)
    end_box = box(x0 - 1, y0 - 1, xc, y1 + 1) if left else box(xc, y0 - 1, x1 + 1, y1 + 1)
    main_box = box(xc, y0 - 1, x1 + 1, y1 + 1) if left else box(x0 - 1, y0 - 1, xc, y1 + 1)
    ys = [a[1] for a, b in hlines if at["11"][1] < a[1] < at["12"][1]
          and abs((a[0] + b[0]) / 2 - at["11"][0]) < 10]
    ye = ys[0] if ys else (at["11"][1] + at["12"][1]) / 2 - 1
    # Top of the two courtyard units
    ym = min(min(q[1] for q in s) for s in plan["lines"]
             if len(s) == 12 and Polygon(s).buffer(1).contains(Point(at["07"])) or
             len(s) == 12 and abs(min(q[0] for q in s) - min(at["07"][0], at["09"][0])) < 25
             and abs(min(q[1] for q in s) - at["07"][1]) < 20)
    out = {}
    for k in ends:
        yy = box(x0 - 1, y0 - 1, x1 + 1, ye) if k.endswith("11") else box(x0 - 1, ye, x1 + 1, y1 + 1)
        out[k] = biggest(wing.intersection(end_box).intersection(yy))
    back = {k: v for k, v in anchors.items() if k[1:] in ("06", "08", "10")}
    front = {k: v for k, v in anchors.items() if k[1:] in ("07", "09")}
    if back:
        out.update(row_cells(wing.intersection(main_box).intersection(box(x0, y0 - 1, x1, ym)), back))
    if front:
        out.update(row_cells(wing.intersection(main_box).intersection(box(x0, ym, x1, y1 + 1)), front))
    return out


LEASING_X = 522.9
buildings, wings_out, stacks, details = [], [], [], []
for b, (bx, court) in BUILD.items():
    mine = [w for w in walls if box(*bx).contains(w.centroid)]
    hill = max(mine, key=lambda w: w.area)
    low = [w for w in mine if w is not hill]
    assert len(mine) == 3, (b, len(mine))
    us = units[b]
    at = lambda nn: next(v for k, v in us.items() if k[1:] == nn)
    cut = split_x(at("05")[0], at("06")[0], at("05")[1] - 6, at("05")[1] + 6)
    row_right = at("05")[0] > at("06")[0]
    x0, y0, x1, y1 = hill.bounds
    row = biggest(hill.intersection(box(cut, y0 - 1, x1 + 1, y1 + 1) if row_right else box(x0 - 1, y0 - 1, cut, y1 + 1)))
    ell = biggest(hill.difference(row.buffer(0.01)))
    end313 = next(w for w in low if w.distance(Point(at("13"))) < 1)
    row118 = next(w for w in low if w is not end313)
    groups = [("row", row, lambda n: n <= 5), ("ell", ell, lambda n: 6 <= n <= 12),
              ("end", end313, lambda n: 13 <= n <= 17), ("low", row118, lambda n: n >= 18)]
    for kind, shape, want in groups:
        here = {k: v for k, v in us.items() if want(int(k[1:]))}
        floors = sorted({int(k[0]) for k in here})
        wings_out.append({"b": b, "kind": kind, "poly": shape, "floors": floors, "court": court})
        for f in floors:
            anchors = {k: v for k, v in here.items() if int(k[0]) == f}
            if kind == "ell":  # same split on every floor; floor 2 has all of them
                whole = hill_cells(shape, {k: v for k, v in here.items() if k[0] == "2"})
                cells = {k: whole["2" + k[1:]] for k in anchors}
            else:
                cells = row_cells(shape, anchors)
            if b == 7 and "122" in cells:  # the plan draws the leasing office at the end of this row
                cells["122"] = biggest(cells["122"].intersection(box(0, 0, LEASING_X, 999)))
            for k, cell in cells.items():
                assert cell is not None and cell.area > 15, (b, k)
                details.append({"b": b, "kind": kind, "unit": k, "floor": f, "cell": cell})
    buildings.append({"id": b, "court": court, "hill": hill, "low": low, "row": row, "row118": row118, "end": end313})

# Storeys: a unit reaches up to the next unit above it in its wing, or to the roof
for d in details:
    c = d["cell"].representative_point()
    above = [e["floor"] for e in details if e["b"] == d["b"] and e["kind"] == d["kind"] and e["floor"] > d["floor"]
             and e["cell"].intersection(d["cell"]).area > 4]
    d["next"] = min(above) if above else None
    d["base"] = BUILD[d["b"]][1]

# Units above each other share a stack; the end rows of 9 and 12 have a different split on each floor
groups = {}
for d in details:
    mixed = d["b"] in (9, 12) and d["kind"] in ("row", "low")
    groups.setdefault(f"{d['b']}-{d['unit'] if mixed else d['unit'][1:]}", []).append(d)

# ------------------------------------------------------------------ ground classes, one cell per plan point
X0, Y0, X1, Y1 = 20, 150, 772, 546
COLS, ROWS = X1 - X0, Y1 - Y0
SS = 4
KINDS = ["none", "road", "sidewalk", "paving", "paver", "brick", "planter", "water", "spa", "dogpark", "garden", "wall"]
big = Image.new("L", (COLS * SS, ROWS * SS), 0)
dr = ImageDraw.Draw(big)
to = lambda pts: [((x - X0) * SS, (y - Y0) * SS) for x, y in pts]
for g in plan["ground"]:
    dr.polygon(to(g["p"]), fill=KINDS.index(g["k"]))
dr.polygon(to([(28, 540), (28, 546), (772, 546), (772, 496), (760, 496), (28, 505)]), fill=0)
dr.polygon(to([(20, 546), (20, 524), (33, 506.5), (95, 500), (130, 501), (222, 497), (270, 488), (400, 488),
               (440, 495), (760, 496.5), (772, 496.5), (772, 546)]), fill=KINDS.index("road"))
for g in plan["ground"]:  # sidewalks and lawns along Ventura go back on top
    if g["k"] == "sidewalk" and max(p[1] for p in g["p"]) > 480:
        dr.polygon(to(g["p"]), fill=KINDS.index("sidewalk"))
# Two short links the plan draws as outlines only: down to Ventura beside 118 in 3, up to Villa Terraza by 6 and 7
for link in ((331.4, 463, 334.4, 477), (405.4, 296, 411.4, 300)):
    dr.rectangle([to([link[:2]])[0], to([link[2:]])[0]], fill=KINDS.index("sidewalk"))
for w in walls:
    dr.polygon(to(w.exterior.coords), fill=KINDS.index("wall"))
def tower_of(B):
    """The open galleries beside unit 07, and the elevator tower in the courtyard in front of them."""
    us = units[B["id"]]
    x7, y7 = us["107"]
    x5 = us[next(k for k in us if k.endswith("05"))][0]
    right = x5 > x7
    s = min((s for s in plan["lines"] if len(s) == 12), key=lambda s: Polygon(s).distance(Point(x7, y7)))
    xs = [q[0] for q in s]
    y0 = min(q[1] for q in s)
    xe = max(xs) if right else min(xs)
    gallery = [xe - 5.2, y0 + 0.2, xe, y0 + 9.4] if right else [xe, y0 + 0.2, xe + 5.2, y0 + 9.4]
    # Against the Ventura row, about 2.8 by 3.6 m, as measured on the pictures from above
    mx, low_y = LIFT[B["id"]][0], B["row118"].bounds[1]
    shaft = [mx - 2.7, low_y - 7.0, mx + 2.7, low_y - 0.1]
    return gallery, shaft, right


# Towers and planters stand in the courtyard: nobody walks through them
COURT_PLANTERS = {}
for B in buildings:
    b = B["id"]
    B["gallery"], B["tower"], B["right"] = tower_of(B)
    row_y, low_y = B["row"].bounds[3], B["row118"].bounds[1]
    mine = []
    for g in plan["ground"]:
        if g["k"] == "planter":
            q = Polygon(g["p"]).buffer(0)
            if q.area < 30 and row_y - 1 < q.centroid.y < low_y + 1 and B["row"].bounds[0] < q.centroid.x < B["row"].bounds[2]:
                mine.append(q.bounds)
    if not mine and b in (1, 8):  # drawn here as outlines only
        c = (B["row"].bounds[0] + B["row"].bounds[2]) / 2
        mine = [(c - 4.5, row_y + 2.8, c + 4.5, row_y + 5.1), (c - 4.5, low_y - 3.4, c + 4.5, low_y - 1.1)]
    if mine:  # the photos show the plan's pair of planters repeated along the courtyard
        x0, x1 = min(m[0] for m in mine), max(m[2] for m in mine)
        ys = sorted({(round(m[1], 1), round(m[3], 1)) for m in mine})
        lo, hi = B["row"].bounds[0] + 2, B["row"].bounds[2] - 2
        spots = [(x0, x1)] + [(c - 2.6, c + 2.6) for c in ((x0 - 9), (x1 + 9)) if lo < c - 2.6 and c + 2.6 < hi]
        COURT_PLANTERS[b] = [[a, y0, c, y1] for a, c in spots for y0, y1 in ys if not (b == 2 and y0 > 430 and c > 515)]
for b, d in ((9, -1), (10, 1)):  # and one in front of the tower in both courtyard photos
    x, y = LIFT[b][0] + d * 5.2, next(B["tower"][1] for B in buildings if B["id"] == b)
    COURT_PLANTERS[b].append([x - 1.4, y - 2.5, x + 1.4, y + 2.0])
for rect in [B["tower"] for B in buildings] + [q for qs in COURT_PLANTERS.values() for q in qs]:
    dr.rectangle([to([rect[:2]])[0], to([rect[2:]])[0]], fill=KINDS.index("wall"))
cls4 = np.asarray(big)
share = lambda m: m.reshape(ROWS, SS, COLS, SS).mean(axis=(1, 3))

WALK = [KINDS.index(k) for k in ("road", "sidewalk", "paving", "paver", "brick")]
walk = share(np.isin(cls4, WALK)) >= 0.5
# Walls and railings: nobody steps over these lines
bar = Image.new("L", (COLS * SS, ROWS * SS), 0)
bd = ImageDraw.Draw(bar)
for s in plan["barriers"]:
    bd.line(to(s), fill=1, width=1)
# The plan closes the top of two stairs with a line, but they can only lead into the courtyard:
# beside 121 in Building 1, and up from Villa Terraza by 118 in Building 10
for x0, y0, x1, y1 in ((593.1, 441, 595.2, 443.4), (531.4, 274.6, 534, 277.2)):
    bd.rectangle([to([(x0, y0)])[0], to([(x1, y1)])[0]], fill=0)
# Building 2's courtyard ends at the AVALON wall, above the driveway
bd.line(to([(531.6, 392), (531.6, 443.4)]), fill=1, width=3)
bar4 = np.asarray(bar) == 1
road = share(cls4 == KINDS.index("road")) >= 0.5

# Stairs: short parallel strokes close together, each stroke a tread edge
tread_lines = [LineString(t) for t in plan["treads"]]
tread_lines = [t for t in tread_lines if 160 < t.centroid.y < 505]
hatch = unary_union([t.buffer(0.75, cap_style="flat") for t in tread_lines]).buffer(0.05)
flights = []
for g in getattr(hatch, "geoms", [hatch]):
    inside = [t for t in tread_lines if g.contains(t.centroid)]
    if len(inside) >= 5:
        flights.append({"poly": g, "treads": inside})
im = Image.new("L", (COLS * SS, ROWS * SS), 0)
sd = ImageDraw.Draw(im)
for f in flights:
    sd.polygon(to(f["poly"].exterior.coords), fill=1)
stairs = share(np.asarray(im) == 1) >= 0.4
walk |= stairs & ~(share(cls4 == KINDS.index("wall")) >= 0.5)
stairs &= walk

# The driveway between buildings 10 and 11 is their garage ramp, not a way in on foot
rx = lambda x0, y0, x1, y1: (slice(int(y0 - Y0), int(y1 - Y0)), slice(int(x0 - X0), int(x1 - X0)))
NOT_A_WAY_IN = [
    (466, 256, 480, 272),
    # Pool decks are fenced, for residents
    (530, 294, 566, 374), (172, 190, 213, 258),
]
# Ventura Blvd itself is traffic: people use the sidewalk and the two driveways
yy, xx = np.mgrid[Y0:Y1, X0:X1] + 0.5
ventura = road & (((xx > 520) & (xx < 575) & (yy > 496)) | ((xx >= 575) | (xx <= 520)) & (yy > 486) & (xx > 130) | (xx <= 130) & (yy > 496))
walk &= ~ventura

# ------------------------------------------------------------------ heights
court = np.zeros((ROWS, COLS), bool)
fixed = np.full((ROWS, COLS), np.nan)
for B in buildings:
    b = B["id"]
    (x0, y0, x1, y1), h = BUILD[b]
    ylow = B["row118"].bounds[1] + 1
    hx0, _, hx1, _ = B["hill"].bounds
    m = np.zeros_like(walk)
    m[rx(max(hx0, x0), B["gallery"][1] - 2, min(hx1, x1), ylow)] = True
    m &= walk & ~road & ~stairs & ~((b == 7) & (xx > 526.9))
    court |= m
    fixed[m] = h

ROAD_H = [  # plan point, metres above Ventura Blvd
    (548, 500, 0.4), (548, 480, 1.0), (548, 440, 3.2), (552, 400, 5.4), (560, 385, 6.0), (500, 385, 5.6), (640, 385, 6.4),
    (575, 340, 9.4), (578, 310, 11.4), (578, 288, 12.4), (640, 288, 12.0), (700, 290, 11.4), (735, 295, 11.2), (520, 288, 13.6),
    (470, 288, 15.0), (420, 288, 15.8), (369, 288, 16.0), (300, 288, 15.4), (240, 289, 14.4), (180, 288, 13.0), (180, 300, 13.2),
    (140, 270, 12.0), (110, 285, 10.8), (103, 320, 9.2), (110, 360, 7.4), (122, 385, 6.2), (175, 383, 6.2), (200, 383, 6.4),
    (130, 415, 4.8), (115, 450, 2.6), (102, 480, 0.8), (95, 498, 0.1), (470, 270, 15.6), (301, 276, 15.6), (369, 276, 16.0),
    (695, 280, 11.8), (640, 520, 0.0), (400, 520, 0.0), (150, 520, 0.0), (760, 520, 0.0), (30, 530, -0.4),
]
pts = np.array([(p[0], p[1]) for p in ROAD_H], float)
rbf = RBFInterpolator(pts, np.array([p[2] for p in ROAD_H]), kernel="thin_plate_spline", smoothing=2.0)
road_any = road | ventura
fixed[road_any & ~court] = rbf(np.c_[xx[road_any & ~court], yy[road_any & ~court]])
side = share(cls4 == KINDS.index("sidewalk")) >= 0.5
front = side & (yy > 478) & ~stairs & np.roll(binary_dilation(ventura, iterations=12), 0, 0)
fixed[front & np.isnan(fixed)] = 0.25
fixed[ventura] = np.minimum(fixed[ventura], 0.15)


def settle(region, fixed_h, weight, walls_stop=True):
    """Heights of a region between fixed ones, as if water ran through it: stairs take up the rise."""
    idx = -np.ones(region.shape, int)
    free = region & np.isnan(fixed_h)
    lab, n = label(region)
    ok = np.unique(lab[region & ~np.isnan(fixed_h)])
    free &= np.isin(lab, ok)
    idx[free] = np.arange(free.sum())
    rows, cols, vals, rhs, diag = [], [], [], np.zeros(free.sum()), np.zeros(free.sum())
    for dy, dx in ((0, 1), (1, 0), (0, -1), (-1, 0)):
        nb = np.roll(region, (-dy, -dx), (0, 1))
        edge = np.ones_like(region)
        if dx == 1: edge[:, -1] = False
        if dx == -1: edge[:, 0] = False
        if dy == 1: edge[-1] = False
        if dy == -1: edge[0] = False
        # No flow through a wall line between the two cell centres
        r, c = np.nonzero(free & nb & edge)
        hit = np.zeros(len(r), bool)
        for k in range(SS + 1):
            hit |= bar4[np.clip(r * SS + 2 + dy * k, 0, ROWS * SS - 1), np.clip(c * SS + 2 + dx * k, 0, COLS * SS - 1)]
        if walls_stop:
            r, c = r[~hit], c[~hit]
        w = 2.0 / (1 / weight[r, c] + 1 / weight[r + dy, c + dx])
        i, j = idx[r, c], idx[r + dy, c + dx]
        np.add.at(diag, i, w)
        fx = ~np.isnan(fixed_h[r + dy, c + dx])
        np.add.at(rhs, i[fx], (w * np.nan_to_num(fixed_h[r + dy, c + dx]))[fx])
        both = ~fx & (j >= 0)
        rows.append(i[both]); cols.append(j[both]); vals.append(-w[both])
    n = free.sum()
    A = coo_matrix((np.r_[np.concatenate(vals), diag + 1e-9], (np.r_[np.concatenate(rows), np.arange(n)], np.r_[np.concatenate(cols), np.arange(n)])), shape=(n, n)).tocsr()
    out = fixed_h.copy()
    solved = spsolve(A, rhs)
    solved[diag == 0] = np.nan
    out[free] = solved
    return out


# Building 7's pool deck lies below its courtyard, with a stair platform between them
deck = np.zeros_like(walk)
deck[rx(531, 294, 566, 374)] = True
platform = np.zeros_like(walk)
platform[rx(527, 332, 538, 346)] = True
platform &= walk & ~stairs
deck &= walk & ~road & ~stairs & ~court
fixed[deck] = 13.4
fixed[platform] = 17.0
# Landings between the flights of the stairs from Ventura and at the open end of 8, where the plan's
# lines cut them off from the courtyard. Only the heights use this: routes still stop at the lines.
for x0, y0, x1, y1, z in (
    (401, 471, 404, 475, 1.6), (408.6, 461, 412, 476, 3.4), (384, 468, 386, 472, 5.0), (401, 461, 404, 464, 3.0), (404, 440, 412, 452, 6.6),
    (632, 469, 634, 471, 4.9), (624, 466, 627, 471, 6.0), (632, 463, 634, 468, 7.6), (476, 466, 478, 469, 3.6), (483, 462, 485, 470, 5.0),
    (593, 342, 596, 345, 12.3), (601, 342, 604, 345, 12.9), (593, 330, 597, 333, 10.9)):
    m = np.zeros_like(walk)
    m[rx(x0, y0, x1, y1)] = True
    m &= walk & ~road & ~stairs
    fixed[m] = z
    court &= ~m
path_h = settle(walk | ventura, fixed, np.where(stairs, 0.02, 1.0))
walk &= ~np.isnan(path_h)
paved = walk.copy()  # everything drawn as a path; routes use less of it
for r in NOT_A_WAY_IN:
    walk[rx(*r)] = False

# Bare ground: follows the roads and paths, rises to the hill behind, and runs under the buildings
ground_fix = np.where((road_any | (paved & ~court)), path_h, np.nan)
# The lawns on Ventura slope evenly; stairs and landings stand above them on their own walls
lawn = 0.3 + np.clip(482 - yy, 0, 40) * 0.14
high = ~np.isnan(ground_fix) & ~road_any & (yy > 452) & (ground_fix > lawn)
ground_fix[high] = lawn[high]
edge_y = np.arange(ROWS) + Y0
ground_fix[0, :] = 33
left = np.interp(edge_y, [150, 260, 340, 420, 500, 546], [24, 9, 4, 0.5, -0.8, -1])
right = np.interp(edge_y, [150, 230, 300, 400, 490, 546], [26, 14, 10, 5, 0.3, 0])
ground_fix[:, 0] = np.where(np.isnan(ground_fix[:, 0]), left, ground_fix[:, 0])
ground_fix[:, -1] = np.where(np.isnan(ground_fix[:, -1]), right, ground_fix[:, -1])
ground_fix[52, 190:712] = np.interp(np.arange(190, 712) + X0, [215, 345, 470, 600, 731], [23.5, 24.5, 25, 22.5, 21.5])
terrain = settle(np.ones_like(walk), ground_fix, np.ones(walk.shape), walls_stop=False)
terrain = np.nan_to_num(terrain)

# ------------------------------------------------------------------ keep only ground joined to the front gate
GATE = (548, 489)
FC = 2  # route map cells per plan point: 0.26 m, fine enough for walls and narrow stairs
fine = np.isin(cls4, WALK) | (np.asarray(im) == 1) & (cls4 != KINDS.index("wall"))
fine &= np.repeat(np.repeat(walk, SS, 0), SS, 1)
quarter = lambda m: m.reshape(ROWS * FC, SS // FC, COLS * FC, SS // FC)
open2 = (quarter(fine).mean(axis=(1, 3)) >= 0.5) & ~quarter(bar4).any(axis=(1, 3))
lab, _ = label(open2)  # side steps only, like the route finder's no-corner-cutting rule
main = lab[int((GATE[1] - Y0) * FC), int((GATE[0] - X0) * FC)]
reach2 = lab == main
print("open cells", open2.sum(), "joined to the gate", reach2.sum())
stairs2 = np.repeat(np.repeat(stairs, FC, 0), FC, 1) & reach2
reach = reach2.reshape(ROWS, FC, COLS, FC).any(axis=(1, 3))

# ------------------------------------------------------------------ approach points: the courtyard spot nearest each unit
def approach(b, shape, prefer=None):
    (x0, y0, x1, y1), _ = BUILD[b]
    B = next(q for q in buildings if q["id"] == b)
    m = np.zeros_like(walk)
    hx0, _, hx1, _ = B["hill"].bounds
    m[rx(hx0 + 1, B["gallery"][1] - 2, hx1 - 1, B["row118"].bounds[1] + 8)] = True
    m &= reach2.reshape(ROWS, FC, COLS, FC).all(axis=(1, 3)) & ~road & ~stairs & (np.abs(np.nan_to_num(path_h, nan=-99) - BUILD[b][1]) < 0.6)
    ys, xs = np.nonzero(m)
    assert len(xs), b
    c = Point(prefer) if prefer else shape.centroid
    px, py = xs + X0 + 0.5, ys + Y0 + 0.5
    k = np.argmin(np.maximum(2.0, shapely.distance(shape, shapely.points(px, py))) * 4 + 0.25 * np.hypot(px - c.x, py - c.y))
    best = px[k], py[k]
    return [round(float(v), 1) for v in best]


r1 = lambda v: round(float(v), 1)
rect_of = lambda g: [r1(v) for v in g.bounds]
site_stacks, site_buildings, model_b = [], [], []
for B in buildings:
    b = B["id"]
    tower, right, gal = B["tower"], B["right"], B["gallery"]
    (x0, y0, x1, y1), h = BUILD[b]
    # Beside the tower, on the side of the galleries
    gap = Point(LIFT[b][0] + (-3.6 if right else 3.6), tower[1] - 1.4)
    full = unary_union([B["hill"], *B["low"]])
    site_buildings.append({
        "id": str(b), "address": str(ADDRESS[b]), "rect": rect_of(full),
        "label": [r1((LIFT[b][0] + (18 if right else -18))), r1(LIFT[b][1] + 1)],
        "stair": [r1(v) for v in tower], "stairAt": approach(b, gap.buffer(0.5), (gap.x, gap.y)),
        "base": h, "courtFloor": COURT_FLOOR.get(b, 1),
    })
for gid, ds in sorted(groups.items(), key=lambda kv: (int(kv[0].split("-")[0]), int(kv[0].split("-")[1][-2:]), kv[0])):
    ds.sort(key=lambda d: d["floor"])
    b = ds[0]["b"]
    cell = ds[0]["cell"]
    B = next(q for q in buildings if q["id"] == b)
    cx = cell.centroid.x
    hx0, _, hx1, _ = unary_union([B["hill"], *B["low"]]).bounds
    frac = (cx - hx0) / (hx1 - hx0)
    side_name = "hill side" if ds[0]["kind"] in ("row", "ell") else "Ventura side"
    end = "east end" if frac < 0.34 else "west end" if frac > 0.66 else "middle"
    nums = [int(d["unit"]) for d in ds]
    have = {int(k[0]) for k in units[b] if k[1:] == ds[0]["unit"][1:]}
    site_stacks.append({
        "id": gid, "label": " · ".join(map(str, nums)), "building": str(b), "rect": rect_of(cell),
        "floors": max(have), "units": nums, "unitFloors": [d["floor"] for d in ds],
        # Floors with none missing below them; the others may start on another lift button
        # In 9 and 12 only the sign for 218-223 of 9 has been seen
        "sure": [set(range(1, d["floor"] + 1)) <= have if b not in COURT_FLOOR else
                 b == 9 and d["floor"] == 2 and ds[0]["kind"] == "low" or d["floor"] > 2 and set(range(1, d["floor"] + 1)) <= have for d in ds],
        "at": approach(b, cell), "where": f"{side_name} of the courtyard, {end}",
    })

# ------------------------------------------------------------------ app file
def runs(a):
    """Row-major run lengths, starting with a run of zeros."""
    flat = a.ravel().astype(np.uint8)
    cut = np.flatnonzero(np.diff(flat)) + 1
    ends = np.r_[0, cut, flat.size]
    lens = np.diff(ends).tolist()
    return ([0] if flat[0] else []) + lens


HC = 2
hh = np.where(reach, path_h, np.nan)
pad = hh[: ROWS // HC * HC, : COLS // HC * HC].reshape(ROWS // HC, HC, COLS // HC, HC)
with np.errstate(all="ignore"):
    import warnings
    warnings.simplefilter("ignore")
    coarse = np.nanmean(pad, axis=(1, 3))
q8 = np.where(np.isnan(coarse), 0, np.clip(np.round((np.nan_to_num(coarse) + 1) * 8), 1, 255)).astype(np.uint8)

GARAGES = [  # start points beside the garage driveways, as on the plan
    ("g1", (608, 384), "Garage driveway, Building 1", ["1"]),
    ("g2", (507, 384), "Garage driveway, Building 2", ["2"]),
    ("g4", (138, 413), "Garage driveway, Building 4", ["3", "4"]),
    ("g5", (180, 291), "Garage driveway, Building 5", ["5", "6"]),
    ("g7", (503, 291), "Garage driveway, Building 7", ["7"]),
    ("g8", (619, 291), "Garage driveway, Building 8", ["8"]),
    ("g9", (695, 284), "Garage driveway, Building 9", ["9"]),
    ("g10", (470, 284), "Garage driveway, Buildings 10 and 11", ["10"]),
    ("g11", (369, 284), "Garage driveway, Building 11", ["11"]),
    ("g12", (301, 284), "Garage driveway, Building 12", ["12"]),
]
site = {
    "name": "Avalon Woodland Hills",
    "address": "Ventura Blvd, Woodland Hills, CA 91364",
    "center": CENTER,
    "source": "Community plan PDF, fitted to the county building footprints in OpenStreetMap",
    "scale": SCALE, "origin": list(ORIGIN), "upBearing": UP_BEARING, "floorHeight": FLOOR,
    "directions": {"up": "uphill", "down": "towards Ventura Blvd", "left": "east", "right": "west"},
    "walkArea": [X0, Y0, X1, Y1],
    "walkMap": {"cell": 1 / FC, "cols": COLS * FC, "rows": ROWS * FC, "open": runs(reach2), "stairs": runs(stairs2)},
    "heights": {"cell": HC, "cols": COLS // HC, "rows": ROWS // HC, "step": 0.125, "base": -1,
                "data": base64.b64encode(q8.tobytes()).decode()},
    "mapBox": [92, 190, 745, 512],
    "buildings": site_buildings,
    "stacks": site_stacks,
    "solids": [],
    "pool": {"fence": [0, 0, 0, 0], "water": [537, 309, 554, 345], "spa": [549, 356, 3]},
    "entrances": [{"id": "gate", "name": "Community Entrance on Ventura", "point": list(GATE)}]
    + [{"id": i, "name": n, "point": list(p), "buildings": bs} for i, p, n, bs in GARAGES],
}
for e in site["entrances"]:
    x, y = e["point"]
    assert reach2[int((y - Y0) * FC), int((x - X0) * FC)], e
(ROOT / "src/data/avalon-site.json").write_text(json.dumps(site, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

# ------------------------------------------------------------------ pictures for the model
PAL = {"none": "#86ad6a", "road": "#4b4f55", "sidewalk": "#d9d7d1", "paving": "#e3ddd2", "paver": "#d2d0cb",
       "brick": "#d8b7a6", "planter": "#7a9f5e", "water": "#3fb6d8", "spa": "#8fd8ea", "dogpark": "#c98a78",
       "garden": "#8db371", "wall": "#cfcdc7"}
lut = np.zeros((len(KINDS), 3), np.uint8)
for i, k in enumerate(KINDS):
    lut[i] = [int(PAL[k][j : j + 2], 16) for j in (1, 3, 5)]
rgb = lut[cls4]
# The driveway from Ventura up to Villa Terraza is asphalt in the photo, under the plan's pattern
gy4, gx4 = np.mgrid[0:ROWS * SS, 0:COLS * SS] / SS
drive = np.isin(cls4, [KINDS.index(k) for k in ("paving", "paver", "brick")]) & (gx4 + X0 > 533) & (gx4 + X0 < 578) & (gy4 + Y0 > 392)
rgb[drive] = lut[KINDS.index("road")]
rgb[drive & (cls4 == KINDS.index("brick"))] = [104, 100, 100]
# Wood and slate tiles round the main pool
tile = np.isin(cls4, [KINDS.index(k) for k in ("paving", "paver", "brick")]) & (gx4 + X0 > 531.6) & (gx4 + X0 < 566) & (gy4 + Y0 > 294) & (gy4 + Y0 < 374)
rgb[tile] = np.where(((gx4 // 5 + gy4 // 5) % 2 == 0)[tile][:, None], [205, 176, 143], [132, 134, 138])
# Red curbs along Ventura and the two driveways
is_road = (cls4 == KINDS.index("road")) | drive
walkish = cls4 == KINDS.index("sidewalk")
curb = binary_dilation(is_road, iterations=2) & ~is_road & (walkish | np.isin(cls4, [0, KINDS.index("garden")]))
curb &= (gy4 + Y0 > 440) | (gx4 + X0 < 135) & (gy4 + Y0 > 300)
rgb[curb] = [178, 62, 60]
pic = Image.fromarray(rgb)
pd = ImageDraw.Draw(pic)
# Ventura lane lines
for y, c, dash in ((506, "#f1f1ec", 1), (512, "#f1f1ec", 1), (519, "#e8c53a", 0), (526, "#f1f1ec", 1), (533, "#f1f1ec", 1)):
    x = 30
    while x < 770:
        pd.line(to([(x, y), (x + (6 if dash else 8), y)]), fill=c, width=1 + (not dash))
        x += 18 if dash else 8
font = lambda s: ImageFont.truetype("arialbd.ttf", int(s * SS))


def street(text, x, y, size, angle=0):
    f = font(size)
    w, h_ = f.getbbox(text)[2:]
    t = Image.new("L", (w + 8, h_ + 8), 0)
    ImageDraw.Draw(t).text((4, 2), text, font=f, fill=235)
    t = t.rotate(angle, expand=True, resample=Image.BICUBIC)
    px, py = to([(x, y)])[0]
    pic.paste(Image.new("RGB", t.size, "#f4f4f0"), (int(px - t.width / 2), int(py - t.height / 2)), t)


for x in (200, 400, 660):
    street("VENTURA BLVD", x, 515.5, 5)
for x in (235, 420, 650):
    street("VILLA TERRAZA", x, 287.5, 4.5)
street("DOG PARK", 121, 258, 4)
street("STOP", 563, 478, 5)
for x in (194, 350, 486, 602):  # crosswalks over Villa Terraza, from the pictures from above
    for y in range(281, 296):
        if road[y - Y0, x - X0]:
            pd.line(to([(x - 1.2, y), (x + 1.2, y)]), fill="#d9d9d4", width=2)
pic.save(OUT / "ground.jpg", quality=88)
atlas = Image.new("RGB", (64 * 10, 96), "#f4f4f1")
ad = ImageDraw.Draw(atlas)
f = ImageFont.truetype("arialbd.ttf", 92)
for i in range(10):
    ad.text((64 * i + 32, 46), str(i), font=f, fill="#16181a", anchor="mm")
atlas.save(OUT / "digits.png")

# ------------------------------------------------------------------ geometry for Blender
ring = lambda g: [[round(x, 2), round(y, 2)] for x, y in g.simplify(0.05).exterior.coords[:-1]]
for B in buildings:
    b = B["id"]
    (x0, y0, x1, y1), h = BUILD[b]
    tiles = [Polygon(g["p"]).buffer(0) for g in plan["ground"] if g["k"] in ("paving", "paver", "brick")]
    ylow = B["row118"].bounds[1] + 2
    hx0, hy0, hx1, _ = B["hill"].bounds
    band = box(hx0, hy0, hx1, ylow)
    court_shape = unary_union([p.intersection(band) for p in tiles if p.intersects(band)])
    pod = unary_union([B["hill"], B["end"], B["row118"], court_shape.buffer(0.3)])
    # Planting between unit rows sits on the podium too
    ex0, _, ex1, ey1 = B["end"].bounds
    pod = unary_union([pod, box(ex0, hy0 + 35, ex1, ey1 - 12).intersection(box(hx0, 0, hx1, 999))]).buffer(0.6).buffer(-0.6)
    pod = biggest(pod)
    B["pod"] = Polygon(pod.exterior)
    model_b.append({
        "id": b, "address": ADDRESS[b], "court": h, "podium": ring(B["pod"]), "tower": [r1(v) for v in B["tower"]], "gallery": [r1(v) for v in B["gallery"]],
        "courtFloor": COURT_FLOOR.get(b, 1), "planters": COURT_PLANTERS.get(b, []), "right": B["right"],
        "wings": [{"kind": w["kind"], "floors": w["floors"], "poly": ring(biggest(w["poly"]))} for w in wings_out if w["b"] == b],
        "units": [{"unit": d["unit"], "kind": d["kind"], "floor": d["floor"], "next": d["next"], "poly": ring(d["cell"])}
                  for d in details if d["b"] == b],
        "stacks": [{"id": s["id"], "units": s["units"], "rect": s["rect"]} for s in site_stacks if s["building"] == str(b)],
    })
pods = unary_union([B["pod"] for B in buildings])


def height_near(x, y, ref=None):
    """Path height at a point, or at the nearest path cell within a metre and a half."""
    best = None
    for dy in range(-3, 4):
        for dx in range(-3, 4):
            r, c = int(y - Y0) + dy, int(x - X0) + dx
            if not (0 <= r < ROWS and 0 <= c < COLS) or np.isnan(path_h[r, c]):
                continue
            if ref is not None and abs(path_h[r, c] - ref) > 1.0:
                continue
            d = math.hypot(c + 0.5 + X0 - x, r + 0.5 + Y0 - y)
            if best is None or d < best[0]:
                best = (d, float(path_h[r, c]))
    return best[1] if best else None


# Straight flights: treads that follow each other, the same way round
used, runs_of = set(), []
info = []
for t in (t for fl in flights for t in fl["treads"]):
    (ax, ay), (bx_, by_) = t.coords[0], t.coords[-1]
    ang = math.atan2(by_ - ay, bx_ - ax) % math.pi
    info.append((t, ang, t.centroid.x, t.centroid.y, t.length))
for i in range(len(info)):
    if i in used:
        continue
    group, todo = {i}, [i]
    while todo:
        k = todo.pop()
        _, a0, x0, y0, l0 = info[k]
        for j, (_, a1, x1, y1, l1) in enumerate(info):
            if j in group:
                continue
            turn = abs((a1 - a0 + math.pi / 2) % math.pi - math.pi / 2)
            dx, dy = x1 - x0, y1 - y0
            along = dx * math.cos(a0) + dy * math.sin(a0)
            off = abs(-dx * math.sin(a0) + dy * math.cos(a0))
            if turn < 0.15 and abs(along) < 0.9 and off < 1.5:
                group.add(j)
                todo.append(j)
    used |= group
    if len(group) >= 4:
        runs_of.append([info[k] for k in group])
model_flights, inner = [], {}
for run in runs_of:
    a0 = run[0][1]
    nx, ny = -math.sin(a0), math.cos(a0)
    run.sort(key=lambda q: q[2] * nx + q[3] * ny)
    (x0, y0), (x1, y1) = run[0][2:4], run[-1][2:4]
    width = float(np.median([q[4] for q in run]))
    box_ = [min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1)]
    # The stair behind each elevator, beside unit 118, goes up inside the building
    own = next((B for B in buildings if abs((x0 + x1) / 2 - (B["gallery"][0] + B["gallery"][2]) / 2) < 4
                and -3 < min(y0, y1) - B["tower"][3] < 5 and abs(x0 - x1) < 1), None)
    if own:
        inner[own["id"]] = [r1(x0 - width / 2), r1(y0), r1(x0 + width / 2), r1(y1)]
        continue
    if any(box(*B["gallery"]).buffer(3).contains(Point((x0 + x1) / 2, (y0 + y1) / 2)) for B in buildings):
        continue  # shaft outline, not a stair
    za, zb = height_near(x0 - nx * 1.6, y0 - ny * 1.6), height_near(x1 + nx * 1.6, y1 + ny * 1.6)
    if za is None or zb is None:
        za = zb = za if za is not None else zb
    if za is None:
        continue
    if abs(za - zb) < 0.25:
        continue  # the plan gives no way to tell how far it climbs; its ground stays
    if za > zb:
        x0, y0, x1, y1, za, zb = x1, y1, x0, y0, zb, za
    model_flights.append({"a": [round(x0, 2), round(y0, 2)], "b": [round(x1, 2), round(y1, 2)], "w": round(width, 2),
                          "z": [round(za, 2), round(zb, 2)], "n": len(run)})
print("flights", len(model_flights), "inside", sorted(inner))
for m in model_b:
    m["stair"] = inner.get(m["id"])
paths = paved & ~road & ~court
pod_mask = Image.new("L", (COLS, ROWS), 0)
ImageDraw.Draw(pod_mask).polygon([(x - X0, y - Y0) for x, y in ring(biggest(pods))], fill=0)
for B in buildings:
    ImageDraw.Draw(pod_mask).polygon([(x - X0, y - Y0) for x, y in ring(B["pod"])], fill=1)
on_pod = np.asarray(pod_mask) == 1
T = 3
tc, tr = COLS // T + 1, ROWS // T + 1
gy = np.clip(np.arange(tr) * T, 0, ROWS - 1)
gx = np.clip(np.arange(tc) * T, 0, COLS - 1)
near_path = binary_dilation(paths, iterations=3)
# Paths with the plan's own outlines, cut along the ground grid so they follow the slope
taken, parts_ = [], []
from shapely import STRtree, make_valid
tops = [(g["k"], Polygon(g["p"]).buffer(0)) for g in plan["ground"]]
tops += [("sidewalk", box(*q)) for q in ((331.4, 463, 334.4, 477), (405.4, 296, 411.4, 300))]
cover = unary_union([B["pod"].buffer(-0.15) for B in buildings])
for k, q in reversed(tops):
    if k in ("sidewalk", "paving", "paver", "brick") and q.bounds[3] < 520:
        parts_.append(q.difference(cover) if q.intersects(cover) else q)
    if k != "none":
        cover = cover.union(q)
walkway = unary_union([p_.buffer(0.02) for p_ in parts_])
walkway = walkway.difference(unary_union([box(533.5, 392, 577, 520)]).intersection(unary_union([Polygon(g["p"]).buffer(0) for g in plan["ground"] if g["k"] in ("paving", "paver", "brick")])))
for m in model_flights:
    walkway = walkway.difference(LineString([m["a"], m["b"]]).buffer(m["w"] / 2 + 0.2, cap_style="square"))
walkway = walkway.buffer(-0.25, join_style="mitre").buffer(0.25, join_style="mitre").simplify(0.12)
tiles_out = []
G = 2
for poly in getattr(walkway, "geoms", [walkway]):
    if poly.area < 2:
        continue
    bx0, by0, bx1, by1 = poly.bounds
    from shapely.prepared import prep
    pp = prep(poly)
    for gy_ in range(int(by0 // G), int(by1 // G) + 1):
        for gx_ in range(int(bx0 // G), int(bx1 // G) + 1):
            cell = box(gx_ * G, gy_ * G, gx_ * G + G, gy_ * G + G)
            if not pp.intersects(cell):
                continue
            whole = pp.contains(cell)
            piece = cell if whole else poly.intersection(cell)
            for q in getattr(piece, "geoms", [piece]):
                if q.geom_type != "Polygon" or q.area < 0.02:
                    continue
                c = q.representative_point()
                ref = height_near(c.x, c.y)
                if ref is None:
                    continue
                pts_ = []
                for x, y in q.exterior.coords[:-1]:
                    h_ = height_near(x, y, ref)
                    pts_.append([round(x, 2), round(y, 2), round(ref if h_ is None else h_, 2)])
                rim = [] if whole else [i for i in range(len(pts_)) if poly.exterior.distance(
                    Point((pts_[i][0] + pts_[(i + 1) % len(pts_)][0]) / 2, (pts_[i][1] + pts_[(i + 1) % len(pts_)][1]) / 2)) < 0.02]
                tiles_out.append([pts_, rim])
# Hedges along the street side of each building, where there is planting
hedges = []
for B in buildings:
    for w in (B["end"], B["row118"]):
        hx0, _, hx1, _ = w.bounds
        x = hx0 + 1
        while x + 3 < hx1:
            line = B["pod"].intersection(box(x, w.bounds[1], x + 3, 999))
            if not line.is_empty:
                hy = line.bounds[3] + 1.4
                spot = box(x, hy - 0.2, x + 3, hy + 2.2)
                r, c = int(hy + 1 - Y0), int(x + 1.5 - X0)
                clear = not any(LineString([m["a"], m["b"]]).buffer(m["w"] / 2 + 1).intersects(spot) for m in model_flights)
                if clear and not walkway.intersects(spot) and not road_any[r - 1 : r + 2, c - 1 : c + 2].any():
                    hedges.append([round(x, 1), round(hy, 1), round(x + 3, 1), round(hy + 1.8, 1), round(float(terrain[r, c]), 2)])
            x += 3
low_ground = terrain - np.where(near_path & ~road_any, 0.25, 0.0)
model = {
    "scale": SCALE, "origin": ORIGIN, "floor": FLOOR, "loft": LOFT, "area": [X0, Y0, X1, Y1],
    "terrain": {"cell": T, "cols": tc, "rows": tr, "z": [[round(float(v), 2) for v in row] for row in low_ground[np.ix_(gy, gx)]]},
    "paths": tiles_out, "flights": model_flights, "hedges": hedges, "buildings": model_b, "leasing": LEASING_X,
    "trees": [[x, y, r, round(float(terrain[min(ROWS - 1, int(y - Y0)), int(x - X0)]), 2)] for x, y, r in plan["trees"]],
    "palms": [[x, y, 0] for x, y in plan["palms"]],
    "planters": [ring(Polygon(g["p"]).buffer(0)) for g in plan["ground"] if g["k"] == "planter" and Polygon(g["p"]).buffer(0).area < 60
                 and not any(B["row"].bounds[0] < Polygon(g["p"]).centroid.x < B["row"].bounds[2]
                             and B["row"].bounds[3] < Polygon(g["p"]).centroid.y < B["row118"].bounds[1] + 1 for B in buildings)],
    "water": [ring(Polygon(g["p"]).buffer(0)) for g in plan["ground"] if g["k"] in ("water", "spa")],
}


def height_at(x, y):
    """Courtyard, path or bare ground height at a plan point."""
    r, c = min(ROWS - 1, int(y - Y0)), min(COLS - 1, int(x - X0))
    for B in buildings:
        if B["pod"].contains(Point(x, y)):
            return BUILD[B["id"]][1]
    return float(path_h[r, c]) if paved[r, c] else float(terrain[r, c])


model["palms"] = [[x, y, round(height_at(x, y), 2)] for x, y in plan["palms"]]
model["trees"] = [[x, y, r, round(height_at(x, y), 2)] for x, y, r in plan["trees"]]
model["planters"] = [{"p": p, "z": round(height_at(*np.mean(p, axis=0)), 2)} for p in model["planters"]]
model["water"] = [{"p": p, "z": round(height_at(np.mean([q[0] for q in p]), np.mean([q[1] for q in p])), 2)} for p in model["water"]]
(OUT / "model.json").write_text(json.dumps(model, separators=(",", ":")), encoding="utf-8")

# A picture to check by eye
chk = np.zeros((ROWS * FC, COLS * FC, 3), np.uint8) + 40
chk[open2] = (200, 60, 60)
z = np.repeat(np.repeat(np.nan_to_num(path_h), FC, 0), FC, 1)
chk[reach2] = np.stack([z * 9 + 20, 200 - z * 5, 255 - z * 9], -1).clip(0, 255).astype(np.uint8)[reach2]
chk[stairs2] = (255, 0, 255)
ci = Image.fromarray(chk)
cd = ImageDraw.Draw(ci)
for s in site_stacks:
    x, y = s["at"]
    cd.ellipse([(x - X0) * 2 - 2, (y - Y0) * 2 - 2, (x - X0) * 2 + 2, (y - Y0) * 2 + 2], fill="yellow")
    a, b_, c, d_ = s["rect"]
    cd.rectangle([(a - X0) * 2, (b_ - Y0) * 2, (c - X0) * 2, (d_ - Y0) * 2], outline=(90, 90, 110))
for s in site_buildings:
    a, b_, c, d_ = s["stair"]
    cd.rectangle([(a - X0) * 2, (b_ - Y0) * 2, (c - X0) * 2, (d_ - Y0) * 2], fill="cyan")
    x, y = s["stairAt"]
    cd.ellipse([(x - X0) * 2 - 3, (y - Y0) * 2 - 3, (x - X0) * 2 + 3, (y - Y0) * 2 + 3], fill="white")
ci.save(OUT / "check.png")
print("stacks", len(site_stacks), "flights", len(flights), "flights", len(model_flights), "path pieces", len(tiles_out),
      "json KB", (ROOT / "src/data/avalon-site.json").stat().st_size // 1024, (OUT / "model.json").stat().st_size // 1024)
