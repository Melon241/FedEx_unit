// Writes src/data/burbank-site.json: the Burbank complex layout that both the Blender model
// script and the app's route finder read. Layout points are 0.14 m each (x to the east, y to the
// south).
//
// Where things come from
// - Outlines, stair openings, pool and paths: traced from a picture taken straight from above.
// - Scale and GPS position: the outline of the three-storey block in OpenStreetMap, which lies on
//   the traced picture to within half a metre.
// - Which units are where: the site map of the complex.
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

// Everything below is written in points of the traced picture, 0.1064 m each. build_model.py uses
// the same points and the same conversion.
const PICTURE = 0.1064;
const SCALE = 0.14;
const r1 = (v) => Math.round(v * 10) / 10;
const pt = ([u, v]) => [r1(255 + ((u - 202) * PICTURE) / SCALE), r1(58 + ((v - 215) * PICTURE) / SCALE)];
const box = ([u0, v0, u1, v1]) => [...pt([u0, v0]), ...pt([u1, v1])];
// GPS of the layout origin, from the block's outline
const ORIGIN = [750, 500];
const REF = { latitude: 34.1724, longitude: -118.531 };
const east = -128.3 + (ORIGIN[0] - 255) * SCALE;
const north = 121.8 - (ORIGIN[1] - 58) * SCALE;
const center = {
  latitude: Math.round((REF.latitude + north / 110_540) * 1e6) / 1e6,
  longitude: Math.round((REF.longitude + east / (111_320 * Math.cos((REF.latitude * Math.PI) / 180))) * 1e6) / 1e6,
};

const stacks = [];
const solids = [];

const label = (units) => units.join(' · ');
const stack = (rect, units, building, cluster) => {
  stacks.push({ id: units.join('-'), label: label(units), building, cluster, rect: box(rect), floors: units.length, units });
  return stacks[stacks.length - 1];
};

/** A building split into equal stacks along one axis, in the order given. */
const row = (building, cluster, [x0, y0, x1, y1], axis, unitList) => {
  const n = unitList.length;
  unitList.forEach((units, i) => {
    const rect =
      axis === 'x'
        ? [x0 + ((x1 - x0) * i) / n, y0, x0 + ((x1 - x0) * (i + 1)) / n, y1]
        : [x0, y0 + ((y1 - y0) * i) / n, x1, y0 + ((y1 - y0) * (i + 1)) / n];
    stack(rect, units, building, cluster);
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
row('North block', 'north', [202, 228, 1452, 300], 'x', range(117, 101).map(tri));
row('North block', 'north', [202, 318, 1437, 408], 'x', [...range(118, 127), 138, 139, 140].map(tri));
solids.push({ id: 'north-core', label: '', rect: box([202, 300, 1437, 318]), floors: 3 });

// The three-storey block east of the pool: two rows with a corridor between them
row('Pool east block A', 'pool-block', [1062.5, 463, 1146, 775], 'y', range(128, 132).map(tri));
row('Pool east block B', 'pool-block', [1160, 463, 1243.5, 775], 'y', range(137, 133).map(tri));
solids.push({ id: 'pool-core', label: '', rect: box([1146, 463, 1160, 775]), floors: 3 });

// Two-storey buildings come in pairs round an opening in the roof, where the stairs are. Each pair:
// the opening (from the outside wall in), then [rect, floor 1 unit] twice.
const pairs = [
  // West side
  ['west-1', [382, 545, 432, 565], [[310, 473, 443, 555], 47], [[310, 555, 420, 622], 45]],
  ['west-1', [382, 685, 432, 705], [[310, 622, 420, 695], 43], [[310, 695, 440, 775], 41]],
  ['west-2', [382, 872, 432, 892], [[310, 798, 443, 882], 39], [[310, 882, 418, 950], 37]],
  ['west-2', [382, 1013, 432, 1033], [[310, 950, 418, 1023], 35], [[310, 1023, 437, 1100], 33]],
  ['west-3', [413, 1178, 460, 1198], [[342, 1113, 456, 1188], 31], [[342, 1188, 460, 1255], 29]],
  // Beside the pool
  ['centre-1', [618, 508, 637, 562], [[497, 508, 627, 600], 49], [[627, 467, 717, 600], 51]],
  ['centre-1', [590, 612, 612, 662], [[509, 600, 601, 704], 57], [[601, 600, 700, 662], 59]],
  ['centre-1', [806, 578, 827, 635], [[717, 578, 817, 640], 53], [[817, 537, 910, 640], 55]],
  ['centre-1', [782, 682, 803, 740], [[700, 640, 792, 780], 61], [[792, 640, 922, 740], 63]],
  // Centre-west
  ['centre-2', [585, 850, 608, 902], [[502, 807, 595, 890], 25], [[608, 850, 700, 935], 27]],
  ['centre-2', [608, 953, 629, 1008], [[487, 890, 608, 1008], 23], [[629, 935, 712, 1047], 21]],
  // Centre-east
  ['centre-3', [880, 812, 901, 867], [[760, 812, 890, 890], 65], [[890, 770, 983, 890], 67]],
  ['centre-3', [856, 918, 876, 968], [[774, 890, 866, 1013], 73], [[866, 890, 965, 968], 75]],
  ['centre-3', [1068, 882, 1090, 937], [[965, 890, 1079, 970], 69], [[1079, 843, 1173, 970], 71]],
  ['centre-3', [1043, 985, 1064, 1042], [[962, 970, 1053, 1084], 77], [[1053, 970, 1184, 1042], 79]],
  // South-west
  ['south-west', [555, 1225, 607, 1244], [[555, 1103, 620, 1234], 17], [[512, 1244, 620, 1322], 19]],
  ['south-west', [660, 1200, 712, 1220], [[620, 1118, 765, 1200], 13], [[620, 1200, 712, 1322], 15]],
  // South row
  ['south-row', [826, 1165, 848, 1223], [[765, 1165, 837, 1270], 11], [[837, 1165, 905, 1266], 9]],
  ['south-row', [965, 1150, 985, 1208], [[905, 1150, 975, 1260], 7], [[975, 1150, 1042, 1256], 5]],
  ['south-row', [1105, 1138, 1125, 1196], [[1042, 1138, 1115, 1250], 3], [[1115, 1138, 1187, 1250], 1]],
  // East side
  ['east-1', [1388, 550, 1432, 568], [[1316, 475, 1445, 559], 95], [[1325, 559, 1432, 625], 93]],
  ['east-1', [1388, 688, 1432, 706], [[1325, 625, 1432, 697], 91], [[1316, 697, 1445, 778], 89]],
  ['east-2', [1318, 875, 1358, 893], [[1302, 805, 1428, 884], 87], [[1318, 884, 1425, 952], 85]],
  ['east-2', [1318, 1013, 1358, 1032], [[1318, 952, 1425, 1022], 83], [[1300, 1022, 1428, 1100], 81]],
];
for (const [cluster, opening, ...two] of pairs) {
  const made = two.map(([rect, low]) => stack(rect, [low, low + 1], 'Building ' + label([low, low + 1]), cluster));
  made.forEach((st, i) => {
    st.stair = box(opening);
    // Both stacks use the same stairs, drawn once under the first one's name
    st.stairOf = made[0].id;
    st.stairWith = made[1 - i].label;
  });
}
// Small fillers inside the joined buildings, between 17, 13, 19 and 15 and between 51, 53, 59 and 61
solids.push({ id: 'centre-1-core', label: '', rect: box([700, 600, 717, 640]), floors: 2 });
solids.push({ id: 'south-west-core', label: '', rect: box([607, 1234, 620, 1244]), floors: 2 });

// The site map shows an office here; from above there are only trees, so the model has a sign, no building
solids.push({ id: 'office', label: 'OFFICE', rect: box([1222, 905, 1258, 950]), floors: 1 });
// The Rec Room is the way in from the front gate: people walk through it, so it is a roof on posts
solids.push({ id: 'rec-room', label: 'REC ROOM', rect: box([1203, 1147, 1412.6, 1256]), floors: 1, passThrough: true });
const site = {
  name: 'Burbank complex',
  address: '18307 Burbank Blvd, Tarzana, CA 91356',
  /** GPS of the layout origin */
  center,
  source: 'Traced from above, placed on the OpenStreetMap outline',
  scale: SCALE,
  origin: ORIGIN,
  floorHeight: 3,
  /** Bounds of the route grid */
  walkArea: [235, 5, 1215, 900],
  /**
   * Where routes may go: the courtyard inside the outer ring of buildings (the inner faces of the
   * North block, the west and east rows and the south row). Outside that ring is the road around
   * the complex, so routes never use it. Buildings inside are still walked around.
   */
  interior: [
    [310, 408], [1437, 408], [1437, 1147], [1187, 1147], [1187, 1138], [1042, 1138], [1042, 1150], [905, 1150], [905, 1165], [765, 1165], [765, 1240],
    [712, 1240], [712, 1322], [455, 1322], [455, 1113], [310, 1113],
  ].map(pt),
  /** Open ground outside the courtyard that still belongs to a way in: gate to the Rec Room */
  passages: [{ id: 'gate-path', rect: box([1370, 1197.9, 1445, 1310]) }],
  stacks,
  solids,
  pool: { fence: box([953, 530, 1044, 716]), water: box([962, 538, 1038, 707]), spa: [...pt([967, 485]), 11] },
  // Only ways into the courtyard. The north and west parking lie outside the ring, on the road.
  entrances: [
    { id: 'gate', name: 'Front gate (Etiwanda Ave)', point: pt([1435, 1285]) },
    { id: 'east-parking', name: 'East parking', point: pt([1284, 788]) },
  ],
};

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(site, null, 1) + '\n');
console.log(`Wrote ${out}: ${stacks.length} stacks, ${solids.length} other buildings`, center);
