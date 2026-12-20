// Run: npm test
// Avalon Woodland Hills: unit lookup by street number, and routes over the plan's paths and stairs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import siteJson from '../data/avalon-site.json' with { type: 'json' };
import {
  type Pt,
  type Site,
  buildGrid,
  coordsFromLayout,
  floorOfUnit,
  needsLift,
  groundHeight,
  isWalkableGround,
  layoutFromCoords,
  matchPinTarget,
  pinInSite,
  planGuide,
  unitsOnFloor,
  whereAmI,
} from './siteRoute.ts';
import { type Complex, isPlanPin, parseComplexQuery, planPins, searchComplex } from './complexes.ts';

const site = siteJson as unknown as Site;
const grid = buildGrid(site);
const avalon: Complex = { id: 'avalon', name: 'Avalon Woodland Hills', aliases: ['avalon'], site, modelUrl: '' };
const pins = planPins(avalon);

test('the plan has all 12 buildings and 663 units, each number once per building', () => {
  assert.equal(site.buildings?.length, 12);
  const all = site.stacks.flatMap((s) => s.units.map((u) => `${s.building}-${u}`));
  assert.equal(all.length, 663);
  assert.equal(new Set(all).size, 663);
  for (const s of site.stacks) s.units.forEach((u, i) => assert.equal(s.unitFloors![i], Math.floor(u / 100)));
});

test('the same unit number is told apart by street number or building', () => {
  assert.equal(matchPinTarget(site, '20528 #312')?.id, '11-12');
  assert.equal(matchPinTarget(site, '20508 #312')?.id, '12-12');
  assert.equal(matchPinTarget(site, 'Bldg 5 unit 312')?.building?.address, '20504');
  assert.equal(matchPinTarget(site, { name: 'Unit 312', address: '20560 Ventura Blvd, Woodland Hills' })?.id, '1-12');
  assert.equal(matchPinTarget(site, 'Building 9 · 20568')?.id, 'b9');
  assert.equal(matchPinTarget(site, '312'), null, 'no building given');
  assert.equal(matchPinTarget(site, '20528 #999'), null);
  assert.equal(matchPinTarget(site, '20528 Loading dock'), null);
});

test('every place on the plan can be found and belongs to the site', () => {
  assert.equal(pins.length, 12 + site.stacks.length);
  for (const p of pins) {
    assert.ok(isPlanPin(p.id) && pinInSite(site, p), p.name);
    assert.equal(p.id, `plan:avalon:${matchPinTarget(site, p)!.id}`);
  }
});

test('search by the label: street number and unit', () => {
  const q = (text: string) => {
    const parsed = parseComplexQuery([avalon], text)!;
    return searchComplex(avalon, pins, parsed.rest).map((h) => [h.pin.name, h.unit, h.floor]);
  };
  assert.deepEqual(q('20528 312'), [['20528 · 112 · 212 · 312 · 412', 312, 3]]);
  assert.deepEqual(q('20528 Ventura Blvd #312'), q('20528 312'));
  assert.deepEqual(q('avalon woodland hills 20528 apt 312'), q('20528 312'));
  assert.deepEqual(q('avalon bldg 11 312'), q('20528 312'));
  assert.equal(q('avalon 312').length, 12, 'every building has a 312');
  assert.equal(q('avalon').length, 12, 'the buildings to pick from');
  assert.equal(q('avalon 2052').length, 3);
  assert.equal(q('20568 505')[0][2], 5);
  assert.equal(q('20528 999').length, 0);
  assert.equal(parseComplexQuery([avalon], '2052'), null);
  assert.equal(parseComplexQuery([avalon], 'woodland hills'), null, 'the city is not the complex');
});

test('a saved pin stands in for the plan pin of the same place', () => {
  const saved = { ...pins.find((p) => p.name.startsWith('20528 · 112'))!, id: 'saved', name: '20528 #312' };
  assert.deepEqual(searchComplex(avalon, [...pins, saved], '20528 312').map((h) => h.pin.id), ['saved']);
});

const steps = (path: Pt[]) =>
  path.slice(1).flatMap((b, i) => {
    const a = path[i];
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2);
    return Array.from({ length: n + 1 }, (_, k): Pt => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  });

/** On a mapped path, give or take 8 cm where a straight line clips the corner of a map cell */
const onPath = ([x, y]: Pt) =>
  [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]].some(([dx, dy]) => isWalkableGround(site, [x + dx, y + dy]));

test('every unit is reached from the Community Entrance on mapped paths, ending in its own courtyard', () => {
  for (const s of site.stacks) {
    const b = site.buildings!.find((x) => x.id === s.building)!;
    for (const unit of s.units) {
      const target = matchPinTarget(site, `${b.address} #${unit}`)!;
      const plan = planGuide(site, grid, target, unit, 'gate');
      assert.ok(plan, `${b.address} ${unit}`);
      for (const p of steps(plan.path)) {
        assert.ok(onPath(p), `${b.address} ${unit} leaves the paths at ${p.map(Math.round)}`);
      }
      const end = plan.path.at(-1)!;
      assert.ok(Math.abs(groundHeight(site, end) - b.base) < 1, `${b.address} ${unit} ends at courtyard level`);
      assert.ok(plan.lengthMeters < 600, `${b.address} ${unit}: ${plan.lengthMeters} m`);
      assert.equal(plan.steps.some((x) => x.kind === 'stairs'), needsLift(target, floorOfUnit(target, unit)));
    }
  }
});

test('garage starts are offered for their own building and lead to it', () => {
  for (const e of site.entrances.filter((x) => x.buildings)) {
    for (const id of e.buildings!) {
      const b = site.buildings!.find((x) => x.id === id)!;
      const plan = planGuide(site, grid, matchPinTarget(site, `Building ${id} · ${b.address}`)!, null, e.id);
      assert.ok(plan, `${e.id} -> ${id}`);
    }
  }
});

test('steps name the building, its tower, the floor and the side of the courtyard', () => {
  const plan = planGuide(site, grid, matchPinTarget(site, '20528 #312')!, 312, 'gate')!;
  assert.match(plan.steps[0].title, /^Start at the Community Entrance on Ventura\. Walk \d+ m uphill/);
  assert.ok(plan.steps.some((s) => s.kind === 'walk' && /up the stairs/.test(s.title)));
  const [arrive, up, , unit] = plan.steps.slice(-4);
  assert.match(arrive.title, /^Building 11 \(20528\)\. The elevator is in the teal tower marked 11/);
  assert.equal(up.title, 'Take the elevator or the stairs next to it to floor 3.');
  assert.match(unit.title, /^Unit 312, floor 3: hill side of the courtyard, west end\./);
  const loft = planGuide(site, grid, matchPinTarget(site, '20528 #301')!, 301, 'gate')!;
  assert.match(loft.steps.at(-3)!.title, /Floor not confirmed: check the elevator panel/);
});

test('GPS: the plan is turned and scaled onto the real buildings', () => {
  const [x, y] = layoutFromCoords(site, coordsFromLayout(site, [600, 250]));
  assert.ok(Math.abs(x - 600) < 0.01 && Math.abs(y - 250) < 0.01);
  // Building 7's pool in OpenStreetMap, a place the fit did not use
  const pool = layoutFromCoords(site, { latitude: 34.16695, longitude: -118.57995 });
  assert.ok(Math.hypot(pool[0] - 546, pool[1] - 327) * site.scale < 6, pool.map(Math.round).join());
});

test('where am I: in a courtyard, near the complex, or far away', () => {
  const inside = whereAmI(site, grid, coordsFromLayout(site, [244, 339]));
  assert.equal(inside.status, 'inside');
  assert.equal(inside.status === 'inside' && inside.near, 'Building 5 (20504)');
  assert.equal(whereAmI(site, grid, coordsFromLayout(site, [440, 130])).status, 'outside');
  assert.equal(whereAmI(site, grid, { latitude: 34.2, longitude: -118.58 }).status, 'far');
});

test('floor view: every upstairs unit gets a way from the tower to the unit, on its own floor', () => {
  for (const s of site.stacks) {
    const b = site.buildings!.find((x) => x.id === s.building)!;
    s.units.forEach((unit, i) => {
      const floor = s.unitFloors![i];
      const plan = planGuide(site, grid, matchPinTarget(site, `${b.address} #${unit}`)!, unit, 'gate')!;
      const step = plan.steps.find((x) => x.kind === 'floor');
      if (floor === (b.courtFloor ?? 1)) return assert.equal(step, undefined);
      assert.ok(step?.floorPath, `${b.address} ${unit}`);
      assert.equal(step.floor, floor);
      const [x0, y0, x1, y1] = s.rect;
      const [x, y] = step.floorPath.at(-1)!;
      assert.ok(x > x0 && x < x1 && y > y0 && y < y1, 'ends in the unit');
      assert.ok(step.floorPath.length >= 3);
      // Units named on the way are real, on this floor, and not the unit itself
      const here = unitsOnFloor(site, b.id, floor).map((u) => u.unit);
      const named = (step.title.match(/past (.*), to/)?.[1].match(/\d+/g) ?? []).map(Number);
      for (const n of named) assert.ok(here.includes(n) && n !== unit, step.title);
    });
  }
});

test('floor view wording', () => {
  const title = (pin: string, unit: number) =>
    planGuide(site, grid, matchPinTarget(site, pin)!, unit, 'gate')!.steps.find((x) => x.kind === 'floor')!.title;
  assert.equal(title('20528 #312', 312), 'On floor 3, go toward the west end, past 307 and 309, to 312.');
  assert.equal(title('20528 #301', 301), 'On floor 3, go toward the east end, past 305 through 302, to 301.');
  assert.match(title('20528 #308', 308), /It is at the back, on the hill side\.$/);
  assert.match(title('20528 #313', 313), /^On floor 3, cross to the Ventura side, then go toward the west end, past /);
});

test('Buildings 9 and 12: the courtyard is floor 2, so 218 is walked to and 418 needs the elevator', () => {
  const guide = (pin: string, unit: number) => planGuide(site, grid, matchPinTarget(site, pin)!, unit, 'gate')!;
  const low = guide('20568 #218', 218);
  assert.ok(!low.steps.some((s) => s.kind === 'stairs' || s.kind === 'floor'));
  assert.match(low.steps.at(-1)!.title, /^Unit 218, floor 2 \(courtyard level\)/);
  const high = guide('20568 #418', 418);
  assert.match(high.steps.find((s) => s.kind === 'stairs')!.title, /to floor 4\. The courtyard should be floor 2\./);
  assert.ok(guide('20568 #107', 107).steps.some((s) => s.kind === 'stairs'));
});

test('elevator towers stand in the courtyard and routes to them end beside them', () => {
  for (const b of site.buildings!) {
    const [x0, y0, x1, y1] = b.stair;
    assert.ok(!isWalkableGround(site, [(x0 + x1) / 2, (y0 + y1) / 2]), `${b.id}: nobody walks through the tower`);
    const dx = Math.max(x0 - b.stairAt[0], 0, b.stairAt[0] - x1);
    const dy = Math.max(y0 - b.stairAt[1], 0, b.stairAt[1] - y1);
    assert.ok(Math.hypot(dx, dy) * site.scale < 2, `${b.id}: ends by the tower`);
  }
});
