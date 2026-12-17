/**
 * Walking routes inside a site (the Burbank complex), from the layout in src/data/burbank-site.json.
 * Layout points are pixels on the top-down site render: x to the east, y to the south.
 * The route ends at the edge of the target building. Two-storey buildings have an open stairwell
 * at their east end (`stair`), so routes to a floor 2 unit end at the stairs; doors are not known.
 * Routes stay in the courtyard inside the outer ring of buildings (`interior`): outside that ring
 * is the road around the complex. The Rec Room is walked through, from the front gate.
 */
import { distanceMeters, type Coords } from './geo.ts';

export type Rect = [number, number, number, number];
export type Pt = [number, number];

export type SiteStack = {
  id: string;
  label: string;
  building: string;
  rect: Rect;
  floors: number;
  /** units[i] is on floor i + 1 (the lower number is floor 1) */
  units: number[];
  /** Open stairwell inside the building's east end, where it has one */
  stair?: Rect;
};
export type SiteSolid = {
  id: string;
  label: string;
  rect: Rect;
  floors: number;
  /** A roof on posts that people walk through, like the Rec Room at the front gate */
  passThrough?: boolean;
};
export type SiteEntrance = { id: string; name: string; point: Pt };

export type Site = {
  name: string;
  center: Coords;
  scale: number;
  origin: Pt;
  floorHeight: number;
  walkArea: Rect;
  /** Courtyard outline inside the outer ring of buildings; routes stay inside it */
  interior?: Pt[];
  /** Open ground outside the courtyard on a way in, such as the gate to the Rec Room */
  passages?: { id: string; rect: Rect }[];
  stacks: SiteStack[];
  solids: SiteSolid[];
  pool: { fence: Rect; water: Rect; spa: [number, number, number] };
  entrances: SiteEntrance[];
};

/** What a pin points at in the site: a stack of units, or another building such as the rec room. */
export type SiteTarget = {
  id: string;
  label: string;
  rect: Rect;
  floors: number;
  /** Units from floor 1 up; empty for buildings without units */
  units: number[];
  /** Set when the pin names one unit only */
  unit: number | null;
  /** The building's stairwell, where it has one */
  stair?: Rect;
};

const normalise = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');

export const matchPinTarget = (site: Site, name: string): SiteTarget | null => {
  const numbers = (name.match(/\d+/g) ?? []).map(Number);
  if (numbers.length === 0) {
    const key = normalise(name);
    const solid = key ? site.solids.find((s) => s.label && normalise(s.label) === key) : undefined;
    return solid ? { id: solid.id, label: solid.label, rect: solid.rect, floors: solid.floors, units: [], unit: null } : null;
  }
  // Only names that are unit numbers ("57 · 58", "Unit 48", "#117"); "Suite 140" is something else
  if (/[a-z]/i.test(name.replace(/\b(units?|apt|apartment)\b/gi, ''))) return null;
  const stack = site.stacks.find((s) => numbers.every((n) => s.units.includes(n)));
  if (!stack) return null;
  return {
    id: stack.id,
    label: stack.label,
    rect: stack.rect,
    floors: stack.floors,
    units: stack.units,
    unit: numbers.length === 1 ? numbers[0] : null,
    ...(stack.stair ? { stair: stack.stair } : {}),
  };
};

/** True when the pin is a unit or building of this site and lies within 1 km of it. */
export const pinInSite = (site: Site, pin: { name: string; latitude: number; longitude: number }) =>
  matchPinTarget(site, pin.name) !== null && distanceMeters(site.center, pin) <= 1000;

// ------------------------------------------------------------------ grid

export type Grid = { cell: number; cols: number; rows: number; x0: number; y0: number; blocked: Uint8Array };

const inRect = ([x, y]: Pt, [a, b, c, d]: Rect) => x >= a && x <= c && y >= b && y <= d;

/** Point in polygon, by counting edge crossings of a ray to the east. */
const inPolygon = ([x, y]: Pt, poly: Pt[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** Ground a route may use, before buildings: the courtyard, the ways in, and walk-through roofs. */
export const isWalkableGround = (site: Site, p: Pt) => {
  if (!inRect(p, site.walkArea)) return false;
  if (!site.interior) return true;
  return (
    inPolygon(p, site.interior) ||
    (site.passages ?? []).some((pa) => inRect(p, pa.rect)) ||
    site.solids.some((s) => s.passThrough && inRect(p, s.rect))
  );
};

/**
 * Blocks everything outside the courtyard and its ways in, then buildings (grown by `padPx` so
 * routes keep off the walls) and the pool. Walk-through roofs stay open.
 */
export const buildGrid = (site: Site, cell = 4, padPx = 3): Grid => {
  const [x0, y0, x1, y1] = site.walkArea;
  const cols = Math.ceil((x1 - x0) / cell);
  const rows = Math.ceil((y1 - y0) / cell);
  const blocked = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const centre: Pt = [x0 + (c + 0.5) * cell, y0 + (r + 0.5) * cell];
      if (!isWalkableGround(site, centre)) blocked[r * cols + c] = 1;
    }
  }
  const block = ([a, b, c, d]: Rect, pad = padPx) => {
    const c0 = Math.max(0, Math.floor((a - pad - x0) / cell));
    const c1 = Math.min(cols - 1, Math.floor((c + pad - x0) / cell));
    const r0 = Math.max(0, Math.floor((b - pad - y0) / cell));
    const r1 = Math.min(rows - 1, Math.floor((d + pad - y0) / cell));
    for (let r = r0; r <= r1; r++) for (let c2 = c0; c2 <= c1; c2++) blocked[r * cols + c2] = 1;
  };
  for (const s of site.stacks) block(s.rect);
  for (const s of site.solids) if (!s.passThrough) block(s.rect);
  // The pool fence is thin, so no padding: the sun deck path beside it stays open
  block(site.pool.fence, 0);
  return { cell, cols, rows, x0, y0, blocked };
};

export const cellOf = (g: Grid, [x, y]: Pt): number => {
  const c = Math.min(g.cols - 1, Math.max(0, Math.floor((x - g.x0) / g.cell)));
  const r = Math.min(g.rows - 1, Math.max(0, Math.floor((y - g.y0) / g.cell)));
  return r * g.cols + c;
};
const centreOf = (g: Grid, i: number): Pt => [
  g.x0 + ((i % g.cols) + 0.5) * g.cell,
  g.y0 + (Math.floor(i / g.cols) + 0.5) * g.cell,
];
export const isBlocked = (g: Grid, i: number) => g.blocked[i] === 1;

const rectDistance = ([x, y]: Pt, [a, b, c, d]: Rect) => {
  const dx = Math.max(a - x, 0, x - c);
  const dy = Math.max(b - y, 0, y - d);
  return Math.hypot(dx, dy);
};

/** Nearest open cell to a point, for starts that land on a wall. */
const nearestOpen = (g: Grid, start: number): number | null => {
  if (!isBlocked(g, start)) return start;
  const seen = new Uint8Array(g.blocked.length);
  const queue = [start];
  seen[start] = 1;
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q];
    if (!isBlocked(g, i)) return i;
    const c = i % g.cols;
    for (const n of [i - g.cols, i + g.cols, c > 0 ? i - 1 : -1, c < g.cols - 1 ? i + 1 : -1]) {
      if (n >= 0 && n < g.blocked.length && !seen[n]) {
        seen[n] = 1;
        queue.push(n);
      }
    }
  }
  return null;
};

/** Binary min-heap keyed by f-score, holding cell indices. */
class Heap {
  private items: number[] = [];
  constructor(private score: Float64Array) {}
  get size() {
    return this.items.length;
  }
  push(i: number) {
    const a = this.items;
    a.push(i);
    let k = a.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.score[a[p]] <= this.score[a[k]]) break;
      [a[p], a[k]] = [a[k], a[p]];
      k = p;
    }
  }
  pop(): number {
    const a = this.items;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1;
        const r = l + 1;
        let m = k;
        if (l < a.length && this.score[a[l]] < this.score[a[m]]) m = l;
        if (r < a.length && this.score[a[r]] < this.score[a[m]]) m = r;
        if (m === k) break;
        [a[m], a[k]] = [a[k], a[m]];
        k = m;
      }
    }
    return top;
  }
}

/** Straight line between two points stays on open cells. */
const clearLine = (g: Grid, a: Pt, b: Pt) => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const steps = Math.max(1, Math.ceil(len / (g.cell / 2)));
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    if (isBlocked(g, cellOf(g, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]))) return false;
  }
  return true;
};

/**
 * Shortest walk from a point to within `reachPx` of a building rect, as a few straight legs.
 * Returns layout points, or null when the building cannot be reached.
 */
export const findRoute = (g: Grid, from: Pt, target: Rect, reachPx = 16): Pt[] | null => {
  const start = nearestOpen(g, cellOf(g, from));
  if (start === null) return null;
  const n = g.blocked.length;
  const gScore = new Float64Array(n).fill(Infinity);
  const fScore = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const heap = new Heap(fScore);
  gScore[start] = 0;
  fScore[start] = rectDistance(centreOf(g, start), target);
  heap.push(start);
  let goal = -1;
  const diag = Math.SQRT2 * g.cell;
  while (heap.size > 0) {
    const i = heap.pop();
    if (closed[i]) continue;
    closed[i] = 1;
    if (rectDistance(centreOf(g, i), target) <= reachPx) {
      goal = i;
      break;
    }
    const c = i % g.cols;
    const r = Math.floor(i / g.cols);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= g.cols || nr >= g.rows) continue;
        const j = nr * g.cols + nc;
        if (closed[j] || g.blocked[j]) continue;
        // No cutting corners past a wall
        if (dr && dc && (g.blocked[r * g.cols + nc] || g.blocked[nr * g.cols + c])) continue;
        const tentative = gScore[i] + (dr && dc ? diag : g.cell);
        if (tentative < gScore[j]) {
          gScore[j] = tentative;
          fScore[j] = tentative + rectDistance(centreOf(g, j), target);
          prev[j] = i;
          heap.push(j);
        }
      }
    }
  }
  if (goal < 0) return null;

  const cells: Pt[] = [];
  for (let i = goal; i >= 0; i = prev[i]) cells.push(centreOf(g, i));
  cells.reverse();
  cells[0] = isBlocked(g, cellOf(g, from)) ? cells[0] : from;

  // Keep only the corners: jump to the farthest point still in a straight clear line
  const legs: Pt[] = [cells[0]];
  let k = 0;
  while (k < cells.length - 1) {
    let far = k + 1;
    for (let j = cells.length - 1; j > k + 1; j--) {
      if (clearLine(g, cells[k], cells[j])) {
        far = j;
        break;
      }
    }
    legs.push(cells[far]);
    k = far;
  }
  return legs;
};

// ------------------------------------------------------------------ steps

export type GuideStepKind = 'walk' | 'arrive' | 'stairs' | 'unit';
export type SiteGuideStep = {
  kind: GuideStepKind;
  title: string;
  /** Route points this step covers (indices into the plan's path) */
  from: number;
  to: number;
  /** Floor to show cut open, for the stairs and unit steps */
  floor: number | null;
};
export type SiteGuidePlan = {
  path: Pt[];
  steps: SiteGuideStep[];
  lengthMeters: number;
  /** Where the route starts: an entrance, or the driver's own spot ("here") */
  entrance: SiteEntrance;
  target: SiteTarget;
  unit: number | null;
};

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
/** Compass bearing in degrees, clockwise from north, of a move in layout pixels (y down). */
const heading = (a: Pt, b: Pt) => ((Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI + 360) % 360;
const compass = (deg: number) => COMPASS[Math.round(deg / 45) % 8];
const turnBetween = (fromDeg: number, toDeg: number) => ((toDeg - fromDeg + 540) % 360) - 180;

const roundMeters = (m: number) => (m >= 20 ? Math.round(m / 5) * 5 : Math.max(1, Math.round(m)));
const turnWords = (diff: number) => {
  const side = diff > 0 ? 'right' : 'left';
  const a = Math.abs(diff);
  if (a < 20) return 'Keep going';
  if (a < 50) return `Bear ${side}`;
  if (a < 140) return `Turn ${side}`;
  return 'Turn around';
};

const floorWord = (floor: number) => `floor ${floor}`;
const unitList = (units: number[]) => units.map((u, i) => `${u} on ${floorWord(i + 1)}`).join(', ');

/** Start a route at an entrance (by id), or at a point in the courtyard: the driver's own spot. */
export type RouteStart = string | { here: Pt };

const HERE_ID = 'here';

/**
 * The part of a building block that lines up with one stack, through the whole block. A unit in
 * the back row of the North block faces the road, so the route goes to the courtyard side of it.
 */
const blockColumn = (site: Site, target: SiteTarget): Rect | null => {
  const stack = site.stacks.find((s) => s.id === target.id);
  if (!stack) return null;
  const block = site.stacks.filter((s) => s.building === stack.building);
  if (block.length < 2) return null;
  const [a, , c] = stack.rect;
  return [a, Math.min(...block.map((s) => s.rect[1])), c, Math.max(...block.map((s) => s.rect[3]))];
};

/** Walk-through roof a straight leg passes under, for "through the Rec Room". */
const passesThrough = (site: Site, a: Pt, b: Pt) =>
  site.solids.find((s) => {
    if (!s.passThrough) return false;
    for (let k = 1; k < 10; k++) {
      const t = k / 10;
      if (inRect([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], s.rect)) return true;
    }
    return false;
  });

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (m) => m.toUpperCase());

export const planGuide = (
  site: Site,
  g: Grid,
  target: SiteTarget,
  unit: number | null,
  start: RouteStart
): SiteGuidePlan | null => {
  const entrance: SiteEntrance | undefined =
    typeof start === 'string'
      ? (site.entrances.find((e) => e.id === start) ?? site.entrances[0])
      : { id: HERE_ID, name: 'your spot', point: start.here };
  if (!entrance) return null;
  const floor = unit !== null ? target.units.indexOf(unit) + 1 : 0;
  // Upstairs units: walk to the foot of the stairwell when the building has one
  let path = floor > 1 && target.stair ? findRoute(g, entrance.point, target.stair, 10) : null;
  const toStairs = path !== null;
  // Buildings on the outer ring may face the road: then go to the nearest courtyard spot
  path ??= findRoute(g, entrance.point, target.rect);
  let faces: 'courtyard' | 'back-row' | 'road' = 'courtyard';
  if (!path) {
    const column = blockColumn(site, target);
    path = column ? findRoute(g, entrance.point, column) : null;
    if (path) faces = 'back-row';
  }
  for (const reach of [40, 80, 160]) {
    if (path) break;
    path = findRoute(g, entrance.point, target.rect, reach);
    if (path) faces = 'road';
  }
  if (!path) return null;

  // Fold legs too short to mention into the next one
  const minPx = 3 / site.scale;
  const pts: Pt[] = [path[0]];
  for (let i = 1; i < path.length; i++) {
    const last = pts[pts.length - 1];
    const isEnd = i === path.length - 1;
    if (!isEnd && Math.hypot(path[i][0] - last[0], path[i][1] - last[1]) < minPx) continue;
    pts.push(path[i]);
  }
  if (pts.length < 2) pts.push(path[path.length - 1]);

  const steps: SiteGuideStep[] = [];
  let total = 0;
  let lastHeading = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const meters = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) * site.scale;
    total += meters;
    const h = heading(pts[i], pts[i + 1]);
    const dist = `${roundMeters(meters)} m`;
    const through = passesThrough(site, pts[i], pts[i + 1]);
    const way = `${dist} ${compass(h)}${through ? ` through the ${titleCase(through.label)}` : ''}`;
    const title =
      i === 0
        ? entrance.id === HERE_ID
          ? `Start where you are. Walk ${way}.`
          : `Start at the ${entrance.name}. Walk ${way}.`
        : `${turnWords(turnBetween(lastHeading, h))} and walk ${way}.`;
    steps.push({ kind: 'walk', title, from: i, to: i + 1, floor: null });
    lastHeading = h;
  }

  const end = pts[pts.length - 1];
  const [a, b, c, d] = target.rect;
  const toBuilding = heading(end, [(a + c) / 2, (b + d) / 2]);
  const diff = turnBetween(lastHeading, toBuilding);
  const side = Math.abs(diff) < 35 ? 'straight ahead' : Math.abs(diff) > 145 ? 'behind you' : `on your ${diff > 0 ? 'right' : 'left'}`;
  const name = target.units.length ? `Building ${target.label}` : target.label;
  const last = pts.length - 1;
  const arriveTitle =
    faces === 'back-row'
      ? `${name} is in the back row of this block, ${side}. Its doors face the road outside.`
      : faces === 'road'
        ? `${name} is ${side}, past the courtyard. Its doors face the road outside.`
        : toStairs
          ? `${name} is ${side}. Its stairs are in the open end on the east side.`
          : `${name} is ${side}.`;
  steps.push({ kind: 'arrive', title: arriveTitle, from: last, to: last, floor: null });

  if (target.units.length) {
    if (floor > 1) {
      const title = toStairs
        ? `Take the stairs up to the ${floorWord(floor)} landing.`
        : `Take the stairs up to ${floorWord(floor)}.`;
      steps.push({ kind: 'stairs', title, from: last, to: last, floor });
    }
    steps.push({
      kind: 'unit',
      title:
        floor > 0
          ? `Unit ${unit}, ${floorWord(floor)}. You have arrived.`
          : `Your unit is in this building: ${unitList(target.units)}.`,
      from: last,
      to: last,
      floor: floor > 0 ? floor : null,
    });
  }

  return { path: pts, steps, lengthMeters: Math.round(total), entrance, target, unit: floor > 0 ? unit : null };
};

// ------------------------------------------------------------------ following the trail

export type TrailStatus = {
  /** Metres from the driver to the nearest point of the trail */
  offMeters: number;
  /** Metres still to walk along the trail from that nearest point */
  toGoMeters: number;
  /** Leg of the trail the nearest point is on (path[leg] to path[leg + 1]) */
  leg: number;
  /** The nearest point of the trail, in layout pixels */
  nearest: Pt;
};

/** Farther than this from the trail counts as off it. GPS is often 5 to 10 m out. */
export const OFF_TRAIL_M = 12;

/** Where the driver is against the trail: how far off it, and how much is left to walk. */
export const trailStatus = (site: Site, path: Pt[], p: Pt): TrailStatus => {
  const legLen = (i: number) => Math.hypot(path[i + 1][0] - path[i][0], path[i + 1][1] - path[i][1]);
  let best = { d: Infinity, leg: 0, t: 0, nearest: path[0] };
  for (let i = 0; i < path.length - 1; i++) {
    const [ax, ay] = path[i];
    const [bx, by] = path[i + 1];
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len2 ? Math.min(1, Math.max(0, ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / len2)) : 0;
    const q: Pt = [ax + (bx - ax) * t, ay + (by - ay) * t];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.d) best = { d, leg: i, t, nearest: q };
  }
  let toGo = path.length > 1 ? legLen(best.leg) * (1 - best.t) : 0;
  for (let i = best.leg + 1; i < path.length - 1; i++) toGo += legLen(i);
  return { offMeters: best.d * site.scale, toGoMeters: toGo * site.scale, leg: best.leg, nearest: best.nearest };
};

// ------------------------------------------------------------------ where am I

const M_PER_DEG_LAT = 110_540;
const mPerDegLng = (lat: number) => 111_320 * Math.cos((lat * Math.PI) / 180);

/** GPS position to layout pixels, using the site centre as the layout origin (north up). */
export const layoutFromCoords = (site: Site, p: Coords): Pt => [
  site.origin[0] + ((p.longitude - site.center.longitude) * mPerDegLng(site.center.latitude)) / site.scale,
  site.origin[1] - ((p.latitude - site.center.latitude) * M_PER_DEG_LAT) / site.scale,
];

export type WhereAmI =
  /** In the courtyard: the route can start here. `near` names the closest building. */
  | { status: 'inside'; point: Pt; near: string | null }
  /** Near the complex but not in the courtyard, e.g. on the road around it */
  | { status: 'outside'; meters: number }
  | { status: 'far'; meters: number };

/** How close "near the complex" is: about the size of the site plus the roads around it */
const NEAR_COMPLEX_M = 250;

export const whereAmI = (site: Site, g: Grid, p: Coords): WhereAmI => {
  const meters = distanceMeters(site.center, p);
  if (meters > NEAR_COMPLEX_M) return { status: 'far', meters };
  const point = layoutFromCoords(site, p);
  if (!isWalkableGround(site, point) || inRect(point, site.passages?.[0]?.rect ?? [0, 0, -1, -1])) {
    return { status: 'outside', meters };
  }
  // A spot on a wall (GPS is a few metres off) still counts: the route starts from the nearest open ground
  if (nearestOpen(g, cellOf(g, point)) === null) return { status: 'outside', meters };
  let near: string | null = null;
  let best = Infinity;
  for (const s of [...site.stacks, ...site.solids]) {
    const d = rectDistance(point, s.rect);
    if (d < best && (s.label || 'units' in s)) {
      best = d;
      near = 'units' in s ? `Building ${s.label}` : titleCase(s.label);
    }
  }
  return { status: 'inside', point, near: best * site.scale <= 25 ? near : null };
};

/** Layout pixels to 3D metres: x east, z south (matches the Blender export). */
export const toWorld = (site: Site, [x, y]: Pt): { x: number; z: number } => ({
  x: (x - site.origin[0]) * site.scale,
  z: (y - site.origin[1]) * site.scale,
});
