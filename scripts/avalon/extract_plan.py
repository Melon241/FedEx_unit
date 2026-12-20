"""Reads the Avalon Woodland Hills community plan (vector PDF) into scripts/avalon/plan.json.

  python scripts/avalon/extract_plan.py avalon-woodland-hills-sp.pdf

Needs PyMuPDF. Only run it again if the plan changes; plan.json is checked in. Coordinates are PDF
points as printed: x to the right, y down. Ventura Blvd is at the bottom of the plan, the hill at
the top. Every unit number is read with its printed position.
"""

import json
import math
import re
import sys
from pathlib import Path

import pymupdf

OUT = Path(__file__).with_name("plan.json")
BUILDINGS = {1: 20560, 2: 20540, 3: 20520, 4: 20500, 5: 20504, 6: 20524,
             7: 20544, 8: 20564, 9: 20568, 10: 20548, 11: 20528, 12: 20508}
FILLS = {
    (0.77, 0.8, 0.83): "road",
    (0.89, 0.88, 0.9): "sidewalk",
    (0.87, 0.82, 0.75): "paving",
    (0.8, 0.79, 0.77): "paver",
    (0.87, 0.67, 0.6): "brick",
    (0.65, 0.76, 0.67): "planter",
    (0.87, 0.8, 0.65): "paving",
    (0.8, 0.75, 0.64): "paving",
    (0.78, 0.71, 0.61): "paving",
    (0.57, 0.83, 0.96): "water",
    (0.79, 0.91, 0.98): "spa",
    (0.85, 0.62, 0.55): "dogpark",
    (1.0, 1.0, 1.0): "garden",
}
WALL = (0.95, 0.88, 0.77)


def outlines(drawing):
    """Sub-paths of a drawing as point lists; curves become 8 short lines."""
    subs, cur = [], None
    for item in drawing["items"]:
        if item[0] == "re":
            r = item[1]
            subs.append([(r.x0, r.y0), (r.x1, r.y0), (r.x1, r.y1), (r.x0, r.y1)])
            cur = None
            continue
        if item[0] == "qu":
            q = item[1]
            subs.append([(p.x, p.y) for p in (q.ul, q.ur, q.lr, q.ll)])
            cur = None
            continue
        a = item[1]
        if cur is None or abs(cur[-1][0] - a.x) + abs(cur[-1][1] - a.y) > 0.01:
            cur = [(a.x, a.y)]
            subs.append(cur)
        if item[0] == "l":
            cur.append((item[2].x, item[2].y))
        else:
            b, c, e = item[2], item[3], item[4]
            for k in range(1, 9):
                t = k / 8
                u = 1 - t
                cur.append(tuple(u**3 * p + 3 * u * u * t * q + 3 * u * t * t * r + t**3 * s
                                 for p, q, r, s in zip(a, b, c, e)))
    return [[[round(x, 2), round(y, 2)] for x, y in s] for s in subs]


def main(path):
    page = pymupdf.open(path)[0]
    ground, walls, lines, treads, trees, palms, barriers = [], [], [], [], [], [], []
    for d in page.get_drawings():
        r = d["rect"]
        if r.y1 < 150 and r.y0 < 150:
            continue
        fill = tuple(round(v, 2) for v in d["fill"]) if d["fill"] else None
        subs = outlines(d)
        if fill in FILLS:
            ground += [{"k": FILLS[fill], "p": s} for s in subs[:1] if len(s) > 2]
        elif fill == WALL:
            for s in subs:
                wide = r.x1 - r.x0 > 25
                (walls if len(s) >= 12 and wide and r.y1 - r.y0 > 12 else lines).append(s)
        elif fill == (0.33, 0.5, 0.31) and len(subs) == 7:
            trees.append([round((r.x0 + r.x1) / 2, 1), round((r.y0 + r.y1) / 2, 1), round((r.x1 - r.x0) / 2, 1)])
        elif fill == (0.62, 0.4, 0.08):
            palms.append([round((r.x0 + r.x1) / 2, 1), round((r.y0 + r.y1) / 2, 1)])
        elif d["type"] == "s" and (d["width"] or 0) < 0.3:
            for s in subs:
                if len(s) == 2 and 1.5 < math.dist(*s) < 7:
                    treads.append(s)

        # Low walls, planter edges and railings are drawn heavier than treads, lighter than kerbs
        if d["type"] == "s" and fill is None and 0.36 <= (d["width"] or 0) <= 0.56 and d["color"] and max(d["color"]) < 0.2:
            barriers += [s for s in subs if len(s) > 1]

    # Unit numbers: each belongs to the building whose printed outlines are nearest
    spots = {}
    for w in page.get_text("words"):
        if re.fullmatch(r"\d{3}", w[4]):
            spots.setdefault(w[4], []).append([round((w[0] + w[2]) / 2, 1), round((w[1] + w[3]) / 2, 1)])
    data = {"buildings": BUILDINGS, "ground": ground, "walls": walls, "lines": lines, "treads": treads, "barriers": barriers,
            "trees": trees, "palms": palms, "numbers": spots}
    OUT.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
    print({k: len(v) for k, v in data.items()}, "units", sum(map(len, spots.values())))


if __name__ == "__main__":
    main(sys.argv[1])
