// Run: npm test
import { test } from 'node:test';
import { unitFloors } from './unitFloors.ts';
import assert from 'node:assert/strict';
import siteJson from '../data/burbank-site.json' with { type: 'json' };
import type { Site } from './siteRoute.ts';
import { type Complex, isNumberOnly, parseComplexQuery, searchComplex } from './complexes.ts';

const site = siteJson as unknown as Site;
const burbank: Complex = { id: 'burbank', name: 'Burbank', aliases: ['burbank', '18307'], site, modelUrl: '' };
const all = [burbank];

const at = { latitude: site.center.latitude + 0.0005, longitude: site.center.longitude };
const far = { latitude: site.center.latitude + 0.05, longitude: site.center.longitude };
const pins = [
  { id: 'a', name: '57 · 58', ...at },
  { id: 'b', name: '117 · 217 · 317', ...at },
  { id: 'c', name: '5 · 6', ...at },
  { id: 'd', name: '51 · 52', ...at },
  { id: 'e', name: 'Rec Room', ...at },
  { id: 'f', name: 'Warner Center Suite 140', ...at },
  { id: 'g', name: '57 · 58', ...far },
];

test('parses the complex out of the search', () => {
  assert.equal(parseComplexQuery(all, 'burbank 57')?.complex.id, 'burbank');
  assert.equal(parseComplexQuery(all, 'burbank 57')?.rest, '57');
  assert.equal(parseComplexQuery(all, 'Complex: Burbank 57')?.rest, '57');
  assert.equal(parseComplexQuery(all, 'complex:burb')?.rest, '');
  assert.equal(parseComplexQuery(all, 'bur')?.complex.id, 'burbank');
  assert.equal(parseComplexQuery(all, 'bu'), null);
  assert.equal(parseComplexQuery(all, '57'), null);
  assert.equal(parseComplexQuery(all, 'oakridge'), null);
});

test('lists only the pins of the complex, by unit number', () => {
  const ids = searchComplex(burbank, pins, '').map((h) => h.pin.id);
  assert.deepEqual(ids, ['c', 'd', 'a', 'b', 'e']);
});

test('a number finds the building with that unit, and its floor', () => {
  const hits = searchComplex(burbank, pins, '57');
  assert.deepEqual(hits.map((h) => h.pin.id), ['a']);
  assert.equal(hits[0].unit, 57);
  assert.equal(hits[0].floor, 1);
  const upper = searchComplex(burbank, pins, '217');
  assert.deepEqual(upper.map((h) => [h.pin.id, h.unit, h.floor]), [['b', 217, 2]]);
});

test('a number with no exact unit falls back to units starting with it', () => {
  assert.deepEqual(searchComplex(burbank, pins, '5').map((h) => h.pin.id), ['c']);
  assert.deepEqual(searchComplex(burbank, pins, '11').map((h) => h.pin.id), ['b']);
});

test('a bare number waits for a complex; words and addresses do not', () => {
  for (const q of ['57', '#57', ' 117 ', '57 · 58', '5-6']) assert.equal(isNumberOnly(q), true, q);
  for (const q of ['', 'rec', 'oak st', '1420 oak', 'burbank 57', 'suite 140']) assert.equal(isNumberOnly(q), false, q);
});

test('words match building names', () => {
  assert.deepEqual(searchComplex(burbank, pins, 'rec').map((h) => h.pin.id), ['e']);
});

test('units in a pin name: the lower number is floor 1, the higher floor 2', () => {
  assert.deepEqual(unitFloors('47 · 48'), [
    { unit: 47, floor: 1 },
    { unit: 48, floor: 2 },
  ]);
  assert.deepEqual(unitFloors('48 · 47').map((f) => f.floor), [1, 2]);
  assert.deepEqual(unitFloors('48 · 47')[0], { unit: 47, floor: 1 });
  assert.deepEqual(unitFloors('317 · 117 · 217').map((f) => f.unit), [117, 217, 317]);
  assert.deepEqual(unitFloors('Suite 140'), []);
  assert.deepEqual(unitFloors('Rec Room'), []);
});
