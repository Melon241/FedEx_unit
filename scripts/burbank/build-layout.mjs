// Writes src/data/burbank-site.json: the Burbank complex layout that both the Blender model
// script and the app's route finder read. Coordinates are pixels on the 1500x1000 top-down site
// render (x to the east, y to the south). `scale` turns pixels into metres.
//
// Unit numbering: the lower number is floor 1, the higher the upper floor.
//   Two-storey stacks:   [47, 48]          -> 47 floor 1, 48 floor 2
//   Three-storey stacks: [117, 217, 317]   -> floors 1, 2, 3
//
// Run: node scripts/burbank/build-layout.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, '../../src/data/burbank-site.json');

const stacks = [];
const solids = [];

const label = (units) => units.join(' · ');
const stack = (rect, units, building) =>
  stacks.push({ id: units.join('-'), label: label(units), building, rect, floors: units.length, units });

/** A building split into equal stacks along one axis, in the order given. */
const row = (building, [x0, y0, x1, y1], axis, unitList) => {
  const n = unitList.length;
  unitList.forEach((units, i) => {
    const rect =
      axis === 'x'
        ? [x0 + ((x1 - x0) * i) / n, y0, x0 + ((x1 - x0) * (i + 1)) / n, y1]
        : [x0, y0 + ((y1 - y0) * i) / n, x1, y0 + ((y1 - y0) * (i + 1)) / n];
    stack(rect.map((v) => Math.round(v * 10) / 10), units, building);
  });
};
const tri = (n) => [n, n + 100, n + 200];
const range = (from, to) => {
  const list = [];
  const step = from <= to ? 1 : -1;
  for (let n = from; step > 0 ? n <= to : n >= to; n += step) list.push(n);
  return list;
};

// North block: three storeys, two rows of units back to back
row('North block', [260, 58, 1235, 112], 'x', range(117, 101).map(tri));
row('North block', [255, 128, 1230, 192], 'x', [...range(118, 127), 138, 139, 140].map(tri));
solids.push({ id: 'north-core', label: '', rect: [258, 110, 1232, 130], floors: 3 });

// Two three-storey blocks east of the pool
row('Pool east block A', [940, 222, 1020, 468], 'y', range(128, 132).map(tri));
row('Pool east block B', [1025, 222, 1097, 468], 'y', range(137, 133).map(tri));

// Two-storey buildings, [floor 1, floor 2]
const two = [
  // West side
  [[343, 250, 447, 320], 47],
  [[340, 322, 425, 370], 45],
  [[338, 372, 425, 415], 43],
  [[334, 415, 440, 475], 41],
  [[330, 508, 437, 560], 39],
  [[327, 587, 415, 630], 37],
  [[325, 630, 415, 676], 35],
  [[321, 683, 431, 745], 33],
  [[355, 778, 448, 830], 31],
  [[352, 835, 447, 900], 29],
  // North-centre cluster
  [[485, 286, 597, 343], 49],
  [[598, 248, 659, 345], 51],
  [[497, 345, 568, 443], 57],
  [[573, 345, 655, 412], 59],
  [[657, 340, 744, 400], 53],
  [[745, 303, 808, 395], 55],
  [[657, 400, 727, 482], 61],
  [[731, 395, 811, 458], 63],
  // Centre-west
  [[487, 515, 555, 610], 25],
  [[556, 555, 626, 600], 27],
  [[475, 612, 566, 670], 23],
  [[574, 627, 650, 710], 21],
  // Centre-east
  [[701, 528, 779, 583], 65],
  [[818, 485, 875, 572], 67],
  [[714, 585, 783, 678], 73],
  [[787, 590, 866, 640], 75],
  [[867, 590, 970, 640], 69],
  [[972, 547, 1037, 634], 71],
  [[868, 645, 954, 737], 77],
  [[955, 652, 1064, 702], 79],
  // South-west
  [[530, 770, 581, 862], 17],
  [[605, 788, 674, 862], 13],
  [[485, 893, 589, 960], 19],
  [[590, 862, 669, 960], 15],
  // South row
  [[707, 812, 768, 908], 11],
  [[768, 812, 830, 908], 9],
  [[830, 812, 885, 908], 7],
  [[885, 812, 950, 908], 5],
  [[950, 812, 1025, 908], 3],
  [[1025, 812, 1077, 908], 1],
  // East side
  [[1155, 232, 1243, 304], 95],
  [[1157, 305, 1238, 354], 93],
  [[1159, 355, 1240, 404], 91],
  [[1160, 405, 1242, 462], 89],
  [[1165, 500, 1248, 556], 87],
  [[1167, 562, 1250, 612], 85],
  [[1168, 617, 1252, 664], 83],
  [[1173, 680, 1257, 745], 81],
];
// Each two-storey building has an open stairwell at its east end (the right side on the map, as in
// the street photos): a strip about 2.8 m wide, cut through both floors, with the stairs climbing
// north to a floor 2 landing. Routes to a floor 2 unit go to it.
const SCALE = 0.14;
for (const [rect, low] of two) {
  stack(rect, [low, low + 1], 'Building ' + label([low, low + 1]));
  const [x0, y0, x1, y1] = rect;
  const width = Math.round(Math.min(2.8 / SCALE, (x1 - x0) * 0.35) * 10) / 10;
  stacks[stacks.length - 1].stair = [Math.round((x1 - width) * 10) / 10, y0, x1, y1];
}

solids.push({ id: 'office', label: 'OFFICE', rect: [1045, 535, 1082, 617], floors: 1 });
// The Rec Room is the way in from the front gate: people walk through it, so it is a roof on posts
solids.push({ id: 'rec-room', label: 'REC ROOM', rect: [1077, 826, 1232, 890], floors: 1, passThrough: true });

const site = {
  name: 'Burbank complex',
  address: '18307 Burbank Blvd, Tarzana, CA 91356',
  /** Rough centre of the complex, for telling whether a pin belongs to it */
  center: { latitude: 34.1724, longitude: -118.531 },
  source: 'Traced from the 1500x1000 top-down site render',
  scale: SCALE,
  origin: [750, 500],
  floorHeight: 3,
  /** Bounds of the route grid */
  walkArea: [235, 5, 1232, 968],
  /**
   * Where routes may go: the courtyard inside the outer ring of buildings (the inner faces of the
   * North block, the west and east rows and the south row). Outside that ring is the road around
   * the complex, so routes never use it. Buildings inside are still walked around.
   */
  interior: [
    [343, 192], [1232, 192], [1232, 826], [1077, 826], [1077, 812], [707, 812],
    [707, 862], [590, 862], [590, 893], [415, 893], [415, 250], [343, 250],
  ],
  /** Open ground outside the courtyard that still belongs to a way in: gate to the Rec Room */
  passages: [{ id: 'gate-path', rect: [1180, 885, 1232, 935] }],
  ground: [0, -60, 1500, 1060],
  stacks,
  solids,
  pool: { fence: [832, 310, 928, 473], water: [843, 337, 915, 462], spa: [884, 306, 12] },
  parking: [
    { rect: [290, 12, 1210, 55], stalls: 'x' },
    { rect: [258, 293, 340, 802], stalls: 'y' },
    { rect: [1097, 290, 1145, 480], stalls: 'y' },
    { rect: [1100, 500, 1157, 750], stalls: 'y' },
  ],
  roads: [
    { name: 'Etiwanda Ave', rect: [1252, -60, 1340, 1060] },
    { name: 'Burbank Blvd', rect: [100, 987, 1340, 1060] },
  ],
  sidewalks: [
    [1232, -60, 1252, 987],
    [130, 968, 1252, 987],
  ],
  trees: [
    [272, 255, 26], [490, 255, 24], [522, 243, 24], [700, 252, 25], [755, 285, 24], [1115, 258, 22],
    [460, 445, 24], [505, 460, 24], [468, 515, 24], [587, 532, 24], [643, 573, 24], [798, 543, 24],
    [932, 550, 25], [1188, 482, 24], [470, 688, 25], [663, 720, 24], [705, 708, 24], [752, 725, 24],
    [803, 712, 24], [755, 760, 24], [845, 765, 24], [993, 745, 25], [473, 873, 25], [470, 900, 22],
    [250, 925, 28], [305, 920, 25], [282, 975, 25], [430, 968, 25], [728, 945, 25], [865, 930, 25],
    [1043, 930, 25],
  ],
  palms: [
    [740, 235], [835, 247], [920, 240], [800, 275], [605, 465], [620, 470], [1043, 495], [625, 740],
    [810, 655], [1105, 210], [320, 850], [318, 925], [1008, 945], [860, 960], [1160, 940],
  ],
  // Only ways into the courtyard. The north and west parking lie outside the ring, on the road.
  entrances: [
    { id: 'gate', name: 'Front gate (Etiwanda Ave)', point: [1226, 920] },
    { id: 'east-parking', name: 'East parking', point: [1122, 490] },
  ],
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(site, null, 1) + '\n');
console.log(`Wrote ${out}: ${stacks.length} stacks, ${solids.length} other buildings`);
