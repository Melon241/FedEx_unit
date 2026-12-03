import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { prisma } from '../database/prisma';
import { nominatimSearch } from '../utils/nominatim';
import { hasPostgisSpatialColumns } from '../utils/postgis';
import {
  parseBboxParam,
  parseDecimal,
  parsePaginationParams,
  readBoundedString,
  type BoundingBox,
} from '../utils/validation';

type Building = {
  id: string;
  name: string;
  entranceLat?: number;
  entranceLng?: number;
};

type Area = {
  id: string;
  name: string;
  buildings: Building[];
};

const MAX_BUILDINGS_PER_AREA = 200;
const MAX_ID_LENGTH = 80;
const MAX_NAME_LENGTH = 120;
const MAX_QUERY_LENGTH = 120;
const ZIP_CODE_PATTERN = /^[A-Za-z0-9\-\s]{2,20}$/;

export const INITIAL_ZIP_AREAS = [
  {
    id: '91364',
    zipCode: '91364',
    name: 'ZIP 91364',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.1548,
    centerLng: -118.5948,
    south: 34.138,
    west: -118.645,
    north: 34.172,
    east: -118.568,
    active: true,
    sortOrder: 1,
  },
  {
    id: '91365',
    zipCode: '91365',
    name: 'ZIP 91365',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.173,
    centerLng: -118.606,
    south: 34.165,
    west: -118.622,
    north: 34.182,
    east: -118.59,
    active: true,
    sortOrder: 2,
  },
  {
    id: '91367',
    zipCode: '91367',
    name: 'ZIP 91367',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.178,
    centerLng: -118.623,
    south: 34.172,
    west: -118.655,
    north: 34.205,
    east: -118.588,
    active: true,
    sortOrder: 3,
  },
  {
    id: '91371',
    zipCode: '91371',
    name: 'ZIP 91371',
    city: 'Woodland Hills',
    state: 'CA',
    country: 'US',
    centerLat: 34.181,
    centerLng: -118.571,
    south: 34.172,
    west: -118.588,
    north: 34.196,
    east: -118.56,
    active: true,
    sortOrder: 4,
  },
];

const INITIAL_HOUSES = [
  { id: 'seed:91364:20929', zipId: '91364', housenumber: '20929', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '20929 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1666776, longitude: -118.5891453 },
  { id: 'seed:91364:21700', zipId: '91364', housenumber: '21700', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '21700 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.168479, longitude: -118.6008 },
  { id: 'seed:91364:22120', zipId: '91364', housenumber: '22120', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '22120 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1656, longitude: -118.6089 },
  { id: 'seed:91364:21241', zipId: '91364', housenumber: '21241', street: 'Ventura Boulevard', city: 'Woodland Hills', address: '21241 Ventura Boulevard, Woodland Hills, CA 91364', latitude: 34.1674, longitude: -118.5949 },
  { id: 'seed:91364:4900', zipId: '91364', housenumber: '4900', street: 'Llano Drive', city: 'Woodland Hills', address: '4900 Llano Drive, Woodland Hills, CA 91364', latitude: 34.1562, longitude: -118.5945 },
  { id: 'seed:91365:6100', zipId: '91365', housenumber: '6100', street: 'Canoga Avenue', city: 'Woodland Hills', address: '6100 Canoga Avenue, Woodland Hills, CA 91365', latitude: 34.1795, longitude: -118.5975 },
  { id: 'seed:91365:21600', zipId: '91365', housenumber: '21600', street: 'Oxnard Street', city: 'Woodland Hills', address: '21600 Oxnard Street, Woodland Hills, CA 91365', latitude: 34.1783294, longitude: -118.60027 },
  { id: 'seed:91365:5900', zipId: '91365', housenumber: '5900', street: 'Canoga Avenue', city: 'Woodland Hills', address: '5900 Canoga Avenue, Woodland Hills, CA 91365', latitude: 34.1742, longitude: -118.5974 },
  { id: 'seed:91365:21801', zipId: '91365', housenumber: '21801', street: 'Burbank Boulevard', city: 'Woodland Hills', address: '21801 Burbank Boulevard, Woodland Hills, CA 91365', latitude: 34.1722, longitude: -118.6031 },
  { id: 'seed:91367:21800', zipId: '91367', housenumber: '21800', street: 'Oxnard Street', city: 'Woodland Hills', address: '21800 Oxnard Street, Woodland Hills, CA 91367', latitude: 34.1788256, longitude: -118.6028922 },
  { id: 'seed:91367:21850', zipId: '91367', housenumber: '21850', street: 'Oxnard Street', city: 'Woodland Hills', address: '21850 Oxnard Street, Woodland Hills, CA 91367', latitude: 34.1786969, longitude: -118.603642 },
  { id: 'seed:91367:21550', zipId: '91367', housenumber: '21550', street: 'Burbank Boulevard', city: 'Woodland Hills', address: '21550 Burbank Boulevard, Woodland Hills, CA 91367', latitude: 34.1728, longitude: -118.5994 },
  { id: 'seed:91367:6300', zipId: '91367', housenumber: '6300', street: 'Variel Avenue', city: 'Woodland Hills', address: '6300 Variel Avenue, Woodland Hills, CA 91367', latitude: 34.1849214, longitude: -118.5910991 },
  { id: 'seed:91367:22400', zipId: '91367', housenumber: '22400', street: 'Victory Boulevard', city: 'Woodland Hills', address: '22400 Victory Boulevard, Woodland Hills, CA 91367', latitude: 34.1865, longitude: -118.6152 },
  { id: 'seed:91367:6350', zipId: '91367', housenumber: '6350', street: 'Topanga Canyon Boulevard', city: 'Woodland Hills', address: '6350 Topanga Canyon Boulevard, Woodland Hills, CA 91367', latitude: 34.1862, longitude: -118.6059 },
  { id: 'seed:91371:6201', zipId: '91371', housenumber: '6201', street: 'Winnetka Avenue', city: 'Woodland Hills', address: '6201 Winnetka Avenue, Woodland Hills, CA 91371', latitude: 34.1833973, longitude: -118.5797892 },
  { id: 'seed:91371:20600', zipId: '91371', housenumber: '20600', street: 'Victory Boulevard', city: 'Woodland Hills', address: '20600 Victory Boulevard, Woodland Hills, CA 91371', latitude: 34.1865, longitude: -118.5825 },
  { id: 'seed:91371:6100', zipId: '91371', housenumber: '6100', street: 'Winnetka Avenue', city: 'Woodland Hills', address: '6100 Winnetka Avenue, Woodland Hills, CA 91371', latitude: 34.1808, longitude: -118.5712 },
  { id: 'seed:91371:20400', zipId: '91371', housenumber: '20400', street: 'Mason Avenue', city: 'Woodland Hills', address: '20400 Mason Avenue, Woodland Hills, CA 91371', latitude: 34.1825, longitude: -118.5685 },
];

export const ensureZipAreasSeeded = async (): Promise<void> => {
  const count = await prisma.zipArea.count();
  if (count === 0) {
    await prisma.zipArea.createMany({
      data: INITIAL_ZIP_AREAS,
      skipDuplicates: true,
    });
  }

  const houseCount = await prisma.houseAddress.count();
  if (houseCount === 0) {
    await prisma.houseAddress.createMany({
      data: INITIAL_HOUSES.map((house) => ({ ...house, source: 'seed' })),
      skipDuplicates: true,
    });
  }
};

const parseBuilding = (value: unknown): Building | null => {
  if (!value || typeof value !== 'object') return null;

  const source = value as Record<string, unknown>;
  const id = readBoundedString(source.id, MAX_ID_LENGTH);
  const name = readBoundedString(source.name, MAX_NAME_LENGTH);
  if (!id.ok || !name.ok || id.value == null || name.value == null) return null;

  const building: Building = { id: id.value, name: name.value };

  for (const field of ['entranceLat', 'entranceLng'] as const) {
    const raw = source[field];
    if (raw === undefined) continue;

    const parsed = parseDecimal(raw);
    const limit = field === 'entranceLat' ? 90 : 180;
    if (parsed == null || parsed < -limit || parsed > limit) return null;
    building[field] = parsed;
  }

  return building;
};

const parseArea = (value: unknown): Area | null => {
  if (!value || typeof value !== 'object') return null;

  const source = value as Record<string, unknown>;
  const id = readBoundedString(source.id, MAX_ID_LENGTH);
  const name = readBoundedString(source.name, MAX_NAME_LENGTH);
  if (!id.ok || !name.ok || id.value == null || name.value == null) return null;
  if (!Array.isArray(source.buildings) || source.buildings.length > MAX_BUILDINGS_PER_AREA) {
    return null;
  }

  const buildings: Building[] = [];
  for (const item of source.buildings) {
    const building = parseBuilding(item);
    if (!building) return null;
    buildings.push(building);
  }

  return { id: id.value, name: name.value, buildings };
};

const toZipAreaBuildings = (area: {
  id: string;
  name: string;
  centerLat: number;
  centerLng: number;
}): Building[] => [
  {
    id: `zip-${area.id}`,
    name: area.name,
    entranceLat: area.centerLat,
    entranceLng: area.centerLng,
  },
];

const parseCenter = (
  value: unknown
): { ok: true; value: { latitude: number; longitude: number } | undefined } | { ok: false } => {
  if (value === undefined) return { ok: true, value: undefined };
  if (!value || typeof value !== 'object') return { ok: false };
  const candidate = value as Record<string, unknown>;
  const lat = parseDecimal(candidate.latitude);
  const lng = parseDecimal(candidate.longitude);
  if (lat == null || lng == null || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return { ok: false };
  }
  return { ok: true, value: { latitude: lat, longitude: lng } };
};

const parseBounds = (
  value: unknown
): { ok: true; value: BoundingBox | undefined } | { ok: false } => {
  if (value === undefined) return { ok: true, value: undefined };
  if (!value || typeof value !== 'object') return { ok: false };
  const candidate = value as Record<string, unknown>;
  const south = parseDecimal(candidate.south);
  const west = parseDecimal(candidate.west);
  const north = parseDecimal(candidate.north);
  const east = parseDecimal(candidate.east);
  if (
    south == null ||
    west == null ||
    north == null ||
    east == null ||
    south < -90 ||
    north > 90 ||
    west < -180 ||
    east > 180 ||
    south >= north ||
    west >= east
  ) {
    return { ok: false };
  }
  return { ok: true, value: { south, west, north, east } };
};

const serializeArea = (a: {
  id: string;
  zipCode: string;
  name: string;
  city: string;
  state: string;
  country: string;
  centerLat: number;
  centerLng: number;
  south: number;
  west: number;
  north: number;
  east: number;
  active: boolean;
  sortOrder: number;
}) => ({
  id: a.id,
  zipCode: a.zipCode,
  name: a.name,
  city: a.city,
  state: a.state,
  country: a.country,
  center: { latitude: a.centerLat, longitude: a.centerLng },
  bounds: { south: a.south, west: a.west, north: a.north, east: a.east },
  active: a.active,
  sortOrder: a.sortOrder,
});

export const importDataset = async (req: Request, res: Response) => {
  const areaData = parseArea(req.body?.areaData);

  if (!areaData) {
    return res.status(400).json({ error: 'areaData must include id, name and a valid buildings array' });
  }

  const first = areaData.buildings.find(
    (b) => b.entranceLat != null && b.entranceLng != null
  );
  if (first?.entranceLat == null || first?.entranceLng == null) {
    return res.status(400).json({ error: 'At least one building must include entranceLat and entranceLng' });
  }
  const centerLat = first.entranceLat;
  const centerLng = first.entranceLng;

  const existingCount = await prisma.zipArea.count();
  await prisma.zipArea.upsert({
    where: { id: areaData.id },
    create: {
      id: areaData.id,
      zipCode: areaData.id,
      name: areaData.name,
      city: '',
      state: '',
      country: 'US',
      centerLat,
      centerLng,
      south: centerLat - 0.02,
      west: centerLng - 0.02,
      north: centerLat + 0.02,
      east: centerLng + 0.02,
      active: true,
      sortOrder: existingCount + 1,
    },
    update: {
      name: areaData.name,
      centerLat,
      centerLng,
      south: centerLat - 0.02,
      west: centerLng - 0.02,
      north: centerLat + 0.02,
      east: centerLng + 0.02,
      active: true,
    },
  });

  return res.status(201).json({ message: 'Dataset imported successfully' });
};

export const deleteMockData = (_req: Request, res: Response) => {
  res.status(200).json({ message: 'All mock data cleared' });
};

export const detectArea = async (req: Request, res: Response) => {
  const lat = parseDecimal(req.body?.lat);
  const lng = parseDecimal(req.body?.lng);

  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'lat and lng are required numbers' });
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Coordinates are out of range' });
  }

  let matched:
    | {
        id: string;
        zipCode: string;
        name: string;
        city: string;
        state: string;
        country: string;
        centerLat: number;
        centerLng: number;
      }
    | undefined;

  if (await hasPostgisSpatialColumns()) {
    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        zipCode: string;
        name: string;
        city: string;
        state: string;
        country: string;
        centerLat: number;
        centerLng: number;
      }>
    >`
      SELECT "id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng"
      FROM "ZipArea"
      WHERE "active" = true
        AND ST_Covers("geom", ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326))
      ORDER BY "sortOrder" ASC, "id" ASC
      LIMIT 1
    `;
    matched = rows[0];
  }

  if (!matched) {
    const areas = await prisma.zipArea.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    });

    matched =
      areas.find(
        (a) => lat >= a.south && lat <= a.north && lng >= a.west && lng <= a.east
      ) ??
      areas.find(
        (a) =>
          Math.abs(a.centerLat - lat) <= 0.05 &&
          Math.abs(a.centerLng - lng) <= 0.05
      );
  }

  if (matched) {
    return res.status(200).json({
      area: {
        id: matched.id,
        zipCode: matched.zipCode,
        name: matched.name,
        city: matched.city,
        state: matched.state,
        country: matched.country,
        buildings: toZipAreaBuildings(matched),
      },
    });
  }

  return res.status(200).json({ area: { id: 'default', name: 'General Zone' } });
};

export const searchDestinations = async (req: Request, res: Response) => {
  const queryResult = readBoundedString(req.query.query, MAX_QUERY_LENGTH);
  const areaIdResult = readBoundedString(req.query.areaId, MAX_ID_LENGTH);
  if (!queryResult.ok || !areaIdResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameters' });
  }

  const query = (queryResult.value ?? '').toLowerCase();
  const areaId = areaIdResult.value ?? undefined;

  const areas = await prisma.zipArea.findMany({
    where: { active: true, ...(areaId ? { id: areaId } : {}) },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });

  const results = areas
    .flatMap(toZipAreaBuildings)
    .filter(
      (building) =>
        !query ||
        building.name.toLowerCase().includes(query) ||
        building.id.toLowerCase().includes(query)
    );

  return res.status(200).json({ results });
};

export const listAreas = async (req: Request, res: Response) => {
  const queryResult = readBoundedString(req.query.query, MAX_QUERY_LENGTH);
  const bboxResult = parseBboxParam(req.query.bbox);
  if (!queryResult.ok || !bboxResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameters' });
  }

  const page = parsePaginationParams(req.query as Record<string, unknown>, {
    defaultLimit: 100,
    maxLimit: 500,
  });
  if (!page.ok) {
    return res.status(400).json({ error: page.error });
  }

  const activeOnly = !(req.query.includeInactive === 'true' && req.auth?.role === 'admin');
  const q = queryResult.value?.trim() ?? '';
  const bbox = bboxResult.value;

  if (bbox && (await hasPostgisSpatialColumns())) {
    const clauses: Prisma.Sql[] = [];
    if (activeOnly) {
      clauses.push(Prisma.sql`"active" = true`);
    }
    if (q) {
      const p = `%${q}%`;
      clauses.push(
        Prisma.sql`("id" ILIKE ${p} OR "zipCode" ILIKE ${p} OR "name" ILIKE ${p} OR "city" ILIKE ${p} OR "state" ILIKE ${p})`
      );
    }
    clauses.push(
      Prisma.sql`"geom" && ST_MakeEnvelope(${bbox.west}, ${bbox.south}, ${bbox.east}, ${bbox.north}, 4326)`
    );
    const whereSql = Prisma.sql`WHERE ${Prisma.join(clauses, ' AND ')}`;

    const [countRows, rows] = await Promise.all([
      prisma.$queryRaw<Array<{ total: number }>>`SELECT COUNT(*)::int AS total FROM "ZipArea" ${whereSql}`,
      prisma.$queryRaw<
        Array<{
          id: string;
          zipCode: string;
          name: string;
          city: string;
          state: string;
          country: string;
          centerLat: number;
          centerLng: number;
          south: number;
          west: number;
          north: number;
          east: number;
          active: boolean;
          sortOrder: number;
        }>
      >`
        SELECT "id", "zipCode", "name", "city", "state", "country", "centerLat", "centerLng", "south", "west", "north", "east", "active", "sortOrder"
        FROM "ZipArea"
        ${whereSql}
        ORDER BY "sortOrder" ASC, "id" ASC
        LIMIT ${page.limit} OFFSET ${page.offset}
      `,
    ]);
    const total = Number(countRows[0]?.total ?? 0);
    return res.status(200).json({
      areas: rows.map(serializeArea),
      total,
      limit: page.limit,
      offset: page.offset,
      hasMore: page.offset + rows.length < total,
    });
  }

  const andConditions: Prisma.ZipAreaWhereInput[] = [];
  if (activeOnly) andConditions.push({ active: true });
  if (q) {
    andConditions.push({
      OR: [
        { id: { contains: q, mode: 'insensitive' } },
        { zipCode: { contains: q, mode: 'insensitive' } },
        { name: { contains: q, mode: 'insensitive' } },
        { city: { contains: q, mode: 'insensitive' } },
        { state: { contains: q, mode: 'insensitive' } },
      ],
    });
  }
  if (bbox) {
    andConditions.push({
      south: { lte: bbox.north },
      north: { gte: bbox.south },
      west: { lte: bbox.east },
      east: { gte: bbox.west },
    });
  }
  const where: Prisma.ZipAreaWhereInput = andConditions.length > 0 ? { AND: andConditions } : {};

  const [total, areas] = await Promise.all([
    prisma.zipArea.count({ where }),
    prisma.zipArea.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: page.limit,
      skip: page.offset,
    }),
  ]);

  return res.status(200).json({
    areas: areas.map(serializeArea),
    total,
    limit: page.limit,
    offset: page.offset,
    hasMore: page.offset + areas.length < total,
  });
};

export const createArea = async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const zipRes = readBoundedString(body.zipCode ?? body.id, 20);
  const idRes = readBoundedString(body.id ?? body.zipCode, 40);
  const nameRes = readBoundedString(body.name, MAX_NAME_LENGTH);
  const cityRes = readBoundedString(body.city, 80);
  const stateRes = readBoundedString(body.state, 40);
  const countryRes = readBoundedString(body.country, 12);

  if (
    !zipRes.ok ||
    !idRes.ok ||
    !nameRes.ok ||
    !cityRes.ok ||
    !stateRes.ok ||
    !countryRes.ok ||
    !zipRes.value ||
    !idRes.value
  ) {
    return res.status(400).json({ error: 'Valid zipCode is required' });
  }

  const zipCode = zipRes.value;
  if (!ZIP_CODE_PATTERN.test(zipCode)) {
    return res.status(400).json({ error: 'Invalid ZIP or postal code format' });
  }

  const areaId = idRes.value;
  const existing = await prisma.zipArea.findUnique({ where: { id: areaId } });
  if (existing) {
    return res.status(409).json({ error: 'ZIP area already exists' });
  }

  const centerParsed = parseCenter(body.center);
  const boundsParsed = parseBounds(body.bounds);
  if (!centerParsed.ok || !boundsParsed.ok) {
    return res.status(400).json({ error: 'Invalid center or bounds coordinates' });
  }

  let center = centerParsed.value;
  let bounds = boundsParsed.value;
  let city = cityRes.value ?? '';
  let state = stateRes.value ?? '';
  let country = (countryRes.value ?? 'US').toUpperCase();

  if (!center || !bounds) {
    const searchQuery = [zipCode, city, state, country].filter(Boolean).join(', ');
    const matches = await nominatimSearch(searchQuery, { limit: 1 });
    const top = matches?.[0];

    if (top) {
      if (!center) {
        center = { latitude: top.latitude, longitude: top.longitude };
      }
      if (!bounds) {
        bounds = top.boundingbox ?? {
          south: center.latitude - 0.025,
          west: center.longitude - 0.025,
          north: center.latitude + 0.025,
          east: center.longitude + 0.025,
        };
      }
      if (!city && top.city) city = top.city;
      if (!state && top.state) state = top.state;
      if (!countryRes.value && top.country) country = top.country;
    } else if (center && !bounds) {
      bounds = {
        south: center.latitude - 0.025,
        west: center.longitude - 0.025,
        north: center.latitude + 0.025,
        east: center.longitude + 0.025,
      };
    } else if (bounds && !center) {
      center = {
        latitude: (bounds.south + bounds.north) / 2,
        longitude: (bounds.west + bounds.east) / 2,
      };
    }
  }

  if (!center || !bounds) {
    return res.status(400).json({
      error: 'Could not determine coordinates for that ZIP code automatically. Please provide center or bounds.',
    });
  }

  const agg = await prisma.zipArea.aggregate({ _max: { sortOrder: true } });
  const maxOrder = agg._max.sortOrder ?? 0;
  const sortOrderRaw = body.sortOrder !== undefined ? parseDecimal(body.sortOrder) : maxOrder + 1;
  if (sortOrderRaw == null || !Number.isInteger(sortOrderRaw) || sortOrderRaw < 0) {
    return res.status(400).json({ error: 'sortOrder must be a non-negative integer' });
  }

  const active = typeof body.active === 'boolean' ? body.active : true;
  const created = await prisma.zipArea.create({
    data: {
      id: areaId,
      zipCode,
      name: nameRes.value ?? `ZIP ${zipCode}`,
      city,
      state,
      country,
      centerLat: center.latitude,
      centerLng: center.longitude,
      south: bounds.south,
      west: bounds.west,
      north: bounds.north,
      east: bounds.east,
      active,
      sortOrder: sortOrderRaw,
    },
  });

  return res.status(201).json({ area: serializeArea(created) });
};

export const updateArea = async (req: Request, res: Response) => {
  const existing = await prisma.zipArea.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    return res.status(404).json({ error: 'ZIP area not found' });
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const zipRes = body.zipCode !== undefined ? readBoundedString(body.zipCode, 20) : { ok: true as const, value: existing.zipCode };
  const nameRes = body.name !== undefined ? readBoundedString(body.name, MAX_NAME_LENGTH) : { ok: true as const, value: existing.name };
  const cityRes = body.city !== undefined ? readBoundedString(body.city, 80) : { ok: true as const, value: existing.city };
  const stateRes = body.state !== undefined ? readBoundedString(body.state, 40) : { ok: true as const, value: existing.state };
  const countryRes = body.country !== undefined ? readBoundedString(body.country, 12) : { ok: true as const, value: existing.country };

  if (!zipRes.ok || !nameRes.ok || !cityRes.ok || !stateRes.ok || !countryRes.ok) {
    return res.status(400).json({ error: 'Invalid ZIP area fields' });
  }
  if (!zipRes.value || !ZIP_CODE_PATTERN.test(zipRes.value) || !nameRes.value) {
    return res.status(400).json({ error: 'zipCode and name are required' });
  }

  const centerParsed = parseCenter(body.center);
  const boundsParsed = parseBounds(body.bounds);
  if (!centerParsed.ok || !boundsParsed.ok) {
    return res.status(400).json({ error: 'Invalid center or bounds coordinates' });
  }

  const sortOrderRaw =
    body.sortOrder !== undefined ? parseDecimal(body.sortOrder) : existing.sortOrder;
  if (sortOrderRaw == null || !Number.isInteger(sortOrderRaw) || sortOrderRaw < 0) {
    return res.status(400).json({ error: 'sortOrder must be a non-negative integer' });
  }

  const active = typeof body.active === 'boolean' ? body.active : existing.active;
  const center = centerParsed.value ?? { latitude: existing.centerLat, longitude: existing.centerLng };
  const bounds = boundsParsed.value ?? {
    south: existing.south,
    west: existing.west,
    north: existing.north,
    east: existing.east,
  };

  const updated = await prisma.zipArea.update({
    where: { id: existing.id },
    data: {
      zipCode: zipRes.value,
      name: nameRes.value,
      city: cityRes.value ?? '',
      state: stateRes.value ?? '',
      country: (countryRes.value ?? 'US').toUpperCase(),
      centerLat: center.latitude,
      centerLng: center.longitude,
      south: bounds.south,
      west: bounds.west,
      north: bounds.north,
      east: bounds.east,
      active,
      sortOrder: sortOrderRaw,
    },
  });

  return res.status(200).json({ area: serializeArea(updated) });
};

export const deleteArea = async (req: Request, res: Response) => {
  const existing = await prisma.zipArea.findUnique({ where: { id: req.params.id } });
  if (!existing) {
    return res.status(404).json({ error: 'ZIP area not found' });
  }
  await prisma.zipArea.delete({ where: { id: req.params.id } });
  return res.status(204).send();
};
