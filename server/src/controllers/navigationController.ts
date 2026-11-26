import { Request, Response } from 'express';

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

const isBuilding = (value: unknown): value is Building => {
  if (!value || typeof value !== 'object') return false;
  const building = value as Record<string, unknown>;
  return typeof building.id === 'string' && typeof building.name === 'string';
};

const isArea = (value: unknown): value is Area => {
  if (!value || typeof value !== 'object') return false;
  const area = value as Record<string, unknown>;
  return (
    typeof area.id === 'string' &&
    typeof area.name === 'string' &&
    Array.isArray(area.buildings) &&
    area.buildings.every(isBuilding)
  );
};

const parseNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

// Simulated database import / persistence layer (Mock Data)
let mockAreas: Area[] = [
  {
    id: 'area-1',
    name: 'Tech Campus Area A',
    buildings: [
      { id: 'bldg-1', name: 'Building A', entranceLat: 37.774900, entranceLng: -122.419400 },
      { id: 'bldg-2', name: 'Building B', entranceLat: 37.775050, entranceLng: -122.418050 },
    ]
  }
];

export const importDataset = (req: Request, res: Response) => {
    const { areaData } = req.body ?? {};

    if (!isArea(areaData)) {
      return res.status(400).json({ error: 'areaData must include id, name and a buildings array' });
    }

    mockAreas.push(areaData);
    res.status(201).json({ message: 'Dataset imported successfully' });
};

export const deleteMockData = (_req: Request, res: Response) => {
    mockAreas = [];
    res.status(200).json({ message: 'All mock data cleared' });
};

export const detectArea = (req: Request, res: Response) => {
  const lat = parseNumber(req.body?.lat);
  const lng = parseNumber(req.body?.lng);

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
  const query = String(req.query.query ?? '').toLowerCase().trim();
  const areaId = req.query.areaId ? String(req.query.areaId) : undefined;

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
