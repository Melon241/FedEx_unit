// Run: node --import tsx --test src/utils/siteRoute.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import siteJson from '../data/burbank-site.json' with { type: 'json' };
import {
  type Pt,
  type Site,
  buildGrid,
  cellOf,
  isBlocked,
  isWalkableGround,
  layoutFromCoords,
  matchPinTarget,
  planGuide,
  whereAmI,
} from './siteRoute.ts';

const site = siteJson as unknown as Site;
const grid = buildGrid(site);

test('matches stacked pin names to the stack, lower number on floor 1', () => {
  const three = matchPinTarget(site, '117 · 217 · 317');
  assert.ok(three);
  assert.deepEqual(three.units, [117, 217, 317]);
  assert.equal(three.unit, null);

  const two = matchPinTarget(site, '47 · 48');
  assert.deepEqual(two?.units, [47, 48]);

  const one = matchPinTarget(site, 'Unit 48');
  assert.deepEqual(one?.units, [47, 48]);
  assert.equal(one?.unit, 48);

  assert.equal(matchPinTarget(site, 'Rec Room')?.id, 'rec-room');
  assert.equal(matchPinTarget(site, '999'), null);
  assert.equal(matchPinTarget(site, 'Building A - Loading Dock'), null);
});

test('every entrance is walkable', () => {
  for (const e of site.entrances) {
    assert.equal(isBlocked(grid, cellOf(grid, e.point)), false, e.id);
  }
});

const targetOf = (s: (typeof site.stacks)[number] | (typeof site.solids)[number]) =>
  matchPinTarget(site, 'units' in s ? s.label : s.label || s.id) ?? {
    id: s.id,
    label: s.label,
    rect: s.rect,
    floors: s.floors,
    units: [],
    unit: null,
  };

/** Every point along the route, every pixel or so */
const along = (path: Pt[]) => {
  const pts: Pt[] = [];
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]));
    for (let k = 0; k <= n; k++) pts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return pts;
};

test('guides from every entrance to every building, never outside the courtyard', () => {
  for (const e of site.entrances) {
    for (const s of [...site.stacks, ...site.solids]) {
      const plan = planGuide(site, grid, targetOf(s), null, e.id);
      assert.ok(plan && plan.path.length >= 2, `${e.id} -> ${s.id}`);
      for (const p of along(plan.path)) {
        assert.ok(isWalkableGround(site, p), `${e.id} -> ${s.id} leaves the courtyard at ${p.map(Math.round)}`);
      }
    }
  }
});

test('the road around the complex is not walkable; the Rec Room is', () => {
  assert.equal(isWalkableGround(site, [760, 34]), false, 'north parking');
  assert.equal(isWalkableGround(site, [300, 600]), false, 'west parking');
  assert.equal(isWalkableGround(site, [900, 940]), false, 'south of the south row');
  assert.equal(isWalkableGround(site, [1150, 860]), true, 'inside the Rec Room');
  assert.equal(isBlocked(grid, cellOf(grid, [1150, 860])), false);
});

test('from the front gate the route walks through the Rec Room', () => {
  const plan = planGuide(site, grid, matchPinTarget(site, '57 · 58')!, 57, 'gate')!;
  assert.match(plan.steps[0].title, /through the Rec Room/);
});

test('a back-row unit of the North block is reached from the courtyard side', () => {
  const plan = planGuide(site, grid, matchPinTarget(site, '110 · 210 · 310')!, 210, 'gate')!;
  assert.ok(plan);
  assert.match(plan.steps.find((s) => s.kind === 'arrive')!.title, /back row/);
  assert.ok(plan.path.at(-1)![1] > 192, 'ends in the courtyard, south of the block');
});

test('guide steps for an upper floor unit end with stairs and the unit', () => {
  const target = matchPinTarget(site, '47 · 48')!;
  const plan = planGuide(site, grid, target, 48, 'gate')!;
  assert.ok(plan);
  const kinds = plan.steps.map((s) => s.kind);
  assert.equal(kinds[0], 'walk');
  assert.deepEqual(kinds.slice(-3), ['arrive', 'stairs', 'unit']);
  assert.match(plan.steps[0].title, /Front gate/);
  assert.match(plan.steps.at(-2)!.title, /floor 2/);
  assert.match(plan.steps.at(-1)!.title, /48/);
  assert.ok(plan.lengthMeters > 20 && plan.lengthMeters < 250, String(plan.lengthMeters));
});

test('ground floor unit has no stairs step; no unit picked lists every floor', () => {
  const target = matchPinTarget(site, '117 · 217 · 317')!;
  const ground = planGuide(site, grid, target, 117, 'east-parking')!;
  assert.ok(!ground.steps.some((s) => s.kind === 'stairs'));
  const any = planGuide(site, grid, target, null, 'east-parking')!;
  assert.match(any.steps.at(-1)!.title, /117.*217.*317/);
});

/** Layout pixels back to GPS, the inverse of layoutFromCoords */
const coordsOf = ([x, y]: Pt) => ({
  latitude: site.center.latitude - ((y - site.origin[1]) * site.scale) / 110_540,
  longitude:
    site.center.longitude +
    ((x - site.origin[0]) * site.scale) / (111_320 * Math.cos((site.center.latitude * Math.PI) / 180)),
});

test('GPS converts to the site layout and back', () => {
  const [x, y] = layoutFromCoords(site, coordsOf([700, 600]));
  assert.ok(Math.abs(x - 700) < 0.5 && Math.abs(y - 600) < 0.5);
});

test('where am I: in the courtyard, on the road around it, or far away', () => {
  const inside = whereAmI(site, grid, coordsOf([690, 760]));
  assert.equal(inside.status, 'inside');
  if (inside.status === 'inside') {
    const plan = planGuide(site, grid, matchPinTarget(site, '47 · 48')!, 47, { here: inside.point })!;
    assert.match(plan.steps[0].title, /^Start where you are/);
    assert.equal(plan.entrance.id, 'here');
  }
  assert.equal(whereAmI(site, grid, coordsOf([760, 34])).status, 'outside');
  assert.equal(whereAmI(site, grid, coordsOf([1226, 920])).status, 'outside');
  assert.equal(whereAmI(site, grid, { latitude: site.center.latitude + 0.05, longitude: site.center.longitude }).status, 'far');
});
