// Run: node --import tsx --test src/utils/siteRoute.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import siteJson from '../data/burbank-site.json' with { type: 'json' };
import { type Site, buildGrid, findRoute, matchPinTarget, planGuide, isBlocked, cellOf } from './siteRoute.ts';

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

test('finds a route from every entrance to every building', () => {
  for (const e of site.entrances) {
    for (const s of [...site.stacks, ...site.solids]) {
      const path = findRoute(grid, e.point, s.rect);
      assert.ok(path && path.length >= 2, `${e.id} -> ${s.id}`);
    }
  }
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
  const ground = planGuide(site, grid, target, 117, 'north-parking')!;
  assert.ok(!ground.steps.some((s) => s.kind === 'stairs'));
  const any = planGuide(site, grid, target, null, 'north-parking')!;
  assert.match(any.steps.at(-1)!.title, /117.*217.*317/);
});
