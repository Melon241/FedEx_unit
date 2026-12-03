import { Request, Response } from 'express';
import { store, type ZipAreaRecord } from '../store';
import { nominatimSearch } from '../utils/nominatim';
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

const toZipAreaBuildings = (area: ZipAreaRecord): Building[] => [
  {
    id: `zip-${area.id}`,
    name: area.name,
    entranceLat: area.center.latitude,
    entranceLng: area.center.longitude,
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

const serializeArea = (area: ZipAreaRecord) => ({
  id: area.id,
  zipCode: area.zipCode,
  name: area.name,
  city: area.city,
  state: area.state,
  country: area.country,
  center: area.center,
  bounds: area.bounds,
  active: area.active,
  sortOrder: area.sortOrder,
});

export const importDataset = async (req: Request, res: Response) => {
  const areaData = parseArea(req.body?.areaData);

  if (!areaData) {
    return res.status(400).json({ error: 'areaData must include id, name and a valid buildings array' });
  }

  const first = areaData.buildings.find(
    (b) => b.entranceLat != null && b.entranceLng != null
  );
  if (!first?.entranceLat || !first?.entranceLng) {
    return res.status(400).json({ error: 'At least one building must include entranceLat and entranceLng' });
  }
  const centerLat = first.entranceLat;
  const centerLng = first.entranceLng;

  const existing = await store.listZipAreas(false);
  await store.upsertZipArea({
    id: areaData.id,
    zipCode: areaData.id,
    name: areaData.name,
    city: '',
    state: '',
    country: 'US',
    center: { latitude: centerLat, longitude: centerLng },
    bounds: {
      south: centerLat - 0.02,
      west: centerLng - 0.02,
      north: centerLat + 0.02,
      east: centerLng + 0.02,
    },
    active: true,
    sortOrder: existing.length + 1,
    housesSyncedAt: null,
  });

  res.status(201).json({ message: 'Dataset imported successfully' });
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

  const matched = await store.detectZipArea(lat, lng);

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

  res.status(200).json({ area: { id: 'default', name: 'General Zone' } });
};

export const searchDestinations = async (req: Request, res: Response) => {
  const queryResult = readBoundedString(req.query.query, MAX_QUERY_LENGTH);
  const areaIdResult = readBoundedString(req.query.areaId, MAX_ID_LENGTH);
  if (!queryResult.ok || !areaIdResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameters' });
  }

  const query = (queryResult.value ?? '').toLowerCase();
  const areaId = areaIdResult.value ?? undefined;

  const allAreas = await store.listZipAreas(true);
  const areas = areaId ? allAreas.filter((area) => area.id === areaId) : allAreas;

  const results = areas
    .flatMap(toZipAreaBuildings)
    .filter(
      (building) =>
        !query ||
        building.name.toLowerCase().includes(query) ||
        building.id.toLowerCase().includes(query)
    );

  res.status(200).json({ results });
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
  const result = await store.listZipAreasPaginated({
    activeOnly,
    query: queryResult.value ?? undefined,
    bbox: bboxResult.value,
    limit: page.limit,
    offset: page.offset,
  });

  res.status(200).json({
    areas: result.items.map(serializeArea),
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    hasMore: result.hasMore,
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
  const existing = await store.getZipArea(areaId);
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

  const allAreas = await store.listZipAreas(false);
  const maxOrder = allAreas.reduce((max, item) => Math.max(max, item.sortOrder), 0);
  const sortOrderRaw = body.sortOrder !== undefined ? parseDecimal(body.sortOrder) : maxOrder + 1;
  if (sortOrderRaw == null || !Number.isInteger(sortOrderRaw) || sortOrderRaw < 0) {
    return res.status(400).json({ error: 'sortOrder must be a non-negative integer' });
  }

  const active = typeof body.active === 'boolean' ? body.active : true;
  const area = await store.upsertZipArea({
    id: areaId,
    zipCode,
    name: nameRes.value ?? `ZIP ${zipCode}`,
    city,
    state,
    country,
    center,
    bounds,
    active,
    sortOrder: sortOrderRaw,
    housesSyncedAt: null,
  });

  return res.status(201).json({ area: serializeArea(area) });
};

export const updateArea = async (req: Request, res: Response) => {
  const existing = await store.getZipArea(req.params.id);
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
  const updated = await store.upsertZipArea({
    id: existing.id,
    zipCode: zipRes.value,
    name: nameRes.value,
    city: cityRes.value ?? '',
    state: stateRes.value ?? '',
    country: (countryRes.value ?? 'US').toUpperCase(),
    center: centerParsed.value ?? existing.center,
    bounds: boundsParsed.value ?? existing.bounds,
    active,
    sortOrder: sortOrderRaw,
    housesSyncedAt: existing.housesSyncedAt,
  });

  return res.status(200).json({ area: serializeArea(updated) });
};

export const deleteArea = async (req: Request, res: Response) => {
  const deleted = await store.deleteZipArea(req.params.id);
  if (!deleted) {
    return res.status(404).json({ error: 'ZIP area not found' });
  }
  return res.status(204).send();
};
