import { Request, Response } from 'express';
import { deleteObject, isR2Configured } from '../services/r2';
import { store } from '../store';
import {
  parseBboxParam,
  parseDecimal,
  parsePaginationParams,
  readBoundedString,
} from '../utils/validation';

const MAX_NAME_LENGTH = 120;
const MAX_NOTES_LENGTH = 4000;
const MAX_ADDRESS_LENGTH = 300;
const MAX_BUILDING_LENGTH = 80;
const MAX_FLOOR_LENGTH = 20;
const MAX_QUERY_LENGTH = 120;

const deletePhotoObjects = async (keys: string[]): Promise<void> => {
  if (!isR2Configured() || keys.length === 0) return;
  await Promise.all(
    keys.map(async (key) => {
      try {
        await deleteObject(key);
      } catch (err) {
        console.warn(
          JSON.stringify({
            event: 'r2_delete_failed',
            key,
            message: err instanceof Error ? err.message : 'Unknown error',
          })
        );
      }
    })
  );
};

export const listPins = async (req: Request, res: Response) => {
  const bboxResult = parseBboxParam(req.query.bbox);
  if (!bboxResult.ok) {
    return res.status(400).json({ error: 'Invalid bbox parameter. Expected south,west,north,east' });
  }

  const queryResult = readBoundedString(req.query.query, MAX_QUERY_LENGTH);
  if (!queryResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameter' });
  }

  let lat: number | undefined;
  let lng: number | undefined;
  let radiusMeters: number | undefined;
  if (req.query.lat !== undefined || req.query.lng !== undefined) {
    const parsedLat = parseDecimal(req.query.lat);
    const parsedLng = parseDecimal(req.query.lng);
    if (
      parsedLat == null ||
      parsedLng == null ||
      parsedLat < -90 ||
      parsedLat > 90 ||
      parsedLng < -180 ||
      parsedLng > 180
    ) {
      return res.status(400).json({ error: 'Invalid lat/lng parameters' });
    }
    lat = parsedLat;
    lng = parsedLng;

    const rawRadius = req.query.radius !== undefined ? parseDecimal(req.query.radius) : 5000;
    if (rawRadius == null || rawRadius < 50 || rawRadius > 200_000) {
      return res.status(400).json({ error: 'radius must be between 50 and 200000 meters' });
    }
    radiusMeters = rawRadius;
  }

  const hasFilters = Boolean(bboxResult.value || queryResult.value || lat !== undefined);
  const page = parsePaginationParams(req.query as Record<string, unknown>, {
    defaultLimit: hasFilters ? 200 : 500,
    maxLimit: 500,
  });
  if (!page.ok) {
    return res.status(400).json({ error: page.error });
  }

  const result = await store.listPinsPaginated({
    bbox: bboxResult.value,
    lat,
    lng,
    radiusMeters,
    query: queryResult.value ?? undefined,
    limit: page.limit,
    offset: page.offset,
    cursor: page.cursor,
  });

  res.status(200).json({
    pins: result.items,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    hasMore: result.hasMore,
    nextCursor: result.nextCursor,
  });
};

export const getPin = async (req: Request, res: Response) => {
  const pin = await store.getPin(req.params.id);
  if (!pin) {
    return res.status(404).json({ error: 'Pin not found' });
  }
  res.status(200).json({ pin });
};

export const createPin = async (req: Request, res: Response) => {
  const { name, notes, address, building, floor, latitude, longitude } = req.body ?? {};

  const lat = parseDecimal(latitude);
  const lng = parseDecimal(longitude);
  const cleanName = readBoundedString(name, MAX_NAME_LENGTH);
  const cleanNotes = readBoundedString(notes, MAX_NOTES_LENGTH);
  const cleanAddress = readBoundedString(address, MAX_ADDRESS_LENGTH);
  const cleanBuilding = readBoundedString(building, MAX_BUILDING_LENGTH);
  const cleanFloor = readBoundedString(floor, MAX_FLOOR_LENGTH);

  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'latitude and longitude are required numbers' });
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Coordinates are out of range' });
  }
  if (!cleanName.ok || !cleanNotes.ok || !cleanAddress.ok || !cleanBuilding.ok || !cleanFloor.ok) {
    return res.status(400).json({ error: 'name, notes, address, building or floor is invalid' });
  }
  if (!cleanName.value) {
    return res.status(400).json({ error: 'Pin name is required' });
  }

  const pin = await store.createPin({
    name: cleanName.value,
    notes: cleanNotes.value,
    address: cleanAddress.value,
    building: cleanBuilding.value,
    floor: cleanFloor.value,
    latitude: lat,
    longitude: lng,
  });

  res.status(201).json({ pin });
};

export const updatePin = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { name, notes, address, building, floor, latitude, longitude } = req.body ?? {};

  const existing = await store.getPin(id);
  if (!existing) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const data: {
    name?: string;
    notes?: string | null;
    address?: string | null;
    building?: string | null;
    floor?: string | null;
    latitude?: number;
    longitude?: number;
  } = {};

  if (name !== undefined) {
    const cleanName = readBoundedString(name, MAX_NAME_LENGTH);
    if (!cleanName.ok || !cleanName.value) {
      return res.status(400).json({ error: 'Pin name is required' });
    }
    data.name = cleanName.value;
  }
  if (notes !== undefined) {
    const cleanNotes = readBoundedString(notes, MAX_NOTES_LENGTH);
    if (!cleanNotes.ok) return res.status(400).json({ error: 'Invalid notes' });
    data.notes = cleanNotes.value;
  }
  if (address !== undefined) {
    const cleanAddress = readBoundedString(address, MAX_ADDRESS_LENGTH);
    if (!cleanAddress.ok) return res.status(400).json({ error: 'Invalid address' });
    data.address = cleanAddress.value;
  }
  if (building !== undefined) {
    const cleanBuilding = readBoundedString(building, MAX_BUILDING_LENGTH);
    if (!cleanBuilding.ok) return res.status(400).json({ error: 'Invalid building' });
    data.building = cleanBuilding.value;
  }
  if (floor !== undefined) {
    const cleanFloor = readBoundedString(floor, MAX_FLOOR_LENGTH);
    if (!cleanFloor.ok) return res.status(400).json({ error: 'Invalid floor' });
    data.floor = cleanFloor.value;
  }
  if (latitude !== undefined) {
    const lat = parseDecimal(latitude);
    if (lat == null || lat < -90 || lat > 90) {
      return res.status(400).json({ error: 'Invalid latitude' });
    }
    data.latitude = lat;
  }
  if (longitude !== undefined) {
    const lng = parseDecimal(longitude);
    if (lng == null || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'Invalid longitude' });
    }
    data.longitude = lng;
  }

  const pin = await store.updatePin(id, data);
  res.status(200).json({ pin });
};

export const deletePin = async (req: Request, res: Response) => {
  const { id } = req.params;
  const existing = await store.getPin(id);
  if (!existing) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const keys = await store.deletePin(id);
  await deletePhotoObjects(keys);
  res.status(204).send();
};
