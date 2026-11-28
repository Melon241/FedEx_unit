import { Request, Response } from 'express';
import { parseDecimal, readBoundedString } from '../utils/validation';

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

const MAX_AREAS = 100;
const MAX_BUILDINGS_PER_AREA = 200;
const MAX_ID_LENGTH = 80;
const MAX_NAME_LENGTH = 120;
const MAX_QUERY_LENGTH = 120;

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

const ZIP_AREAS: Array<{ zip: string; lat: number; lng: number }> = [
  { zip: '91364', lat: 34.1548, lng: -118.5948 },
  { zip: '91365', lat: 34.173, lng: -118.606 },
  { zip: '91367', lat: 34.178, lng: -118.623 },
  { zip: '91371', lat: 34.181, lng: -118.571 },
];

// Simulated database import / persistence layer (Mock Data)
let mockAreas: Area[] = ZIP_AREAS.map(({ zip, lat, lng }) => ({
  id: zip,
  name: `ZIP ${zip}`,
  buildings: [
    {
      id: `zip-${zip}`,
      name: `ZIP ${zip}`,
      entranceLat: lat,
      entranceLng: lng,
    },
  ],
}));

export const importDataset = (req: Request, res: Response) => {
  const areaData = parseArea(req.body?.areaData);

  if (!areaData) {
    return res.status(400).json({ error: 'areaData must include id, name and a valid buildings array' });
  }
  if (mockAreas.length >= MAX_AREAS) {
    return res.status(503).json({ error: 'Dataset is full' });
  }

  mockAreas.push(areaData);
  res.status(201).json({ message: 'Dataset imported successfully' });
};

export const deleteMockData = (_req: Request, res: Response) => {
    mockAreas = [];
    res.status(200).json({ message: 'All mock data cleared' });
};

export const detectArea = (req: Request, res: Response) => {
  const lat = parseDecimal(req.body?.lat);
  const lng = parseDecimal(req.body?.lng);

  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'lat and lng are required numbers' });
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Coordinates are out of range' });
  }

  // A location belongs to an area when it is close to one of its buildings.
  const matchedArea = mockAreas.find((area) =>
    area.buildings.some(
      (building) =>
        building.entranceLat != null &&
        building.entranceLng != null &&
        Math.abs(building.entranceLat - lat) <= 0.05 &&
        Math.abs(building.entranceLng - lng) <= 0.05
    )
  );

  res.status(200).json({ area: matchedArea || { id: 'default', name: 'General Zone' } });
};

export const searchDestinations = (req: Request, res: Response) => {
  const queryResult = readBoundedString(req.query.query, MAX_QUERY_LENGTH);
  const areaIdResult = readBoundedString(req.query.areaId, MAX_ID_LENGTH);
  if (!queryResult.ok || !areaIdResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameters' });
  }

  const query = (queryResult.value ?? '').toLowerCase();
  const areaId = areaIdResult.value ?? undefined;

  const areas = areaId ? mockAreas.filter(area => area.id === areaId) : mockAreas;

  const results = areas
    .flatMap(area => area.buildings)
    .filter(
      building =>
        !query ||
        building.name.toLowerCase().includes(query) ||
        building.id.toLowerCase().includes(query)
    );

  res.status(200).json({ results });
};

export const listAreas = (_req: Request, res: Response) => {
  res.status(200).json({ areas: mockAreas.map(({ id, name }) => ({ id, name })) });
};
