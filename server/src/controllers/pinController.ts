import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { prisma } from '../database/prisma';
import { deleteObject, isR2Configured } from '../services/r2';
import { hasPostgisSpatialColumns } from '../utils/postgis';
import {
  parseBboxParam,
  parseDecimal,
  parsePaginationParams,
  readBoundedString,
} from '../utils/validation';

const MAX_NAME_LENGTH = 120;
const MAX_NOTES_LENGTH = 4000;
const MAX_ADDRESS_LENGTH = 300;
const MAX_QUERY_LENGTH = 120;

const encodeCursor = (createdAt: Date | string, id: string): string => {
  const iso = createdAt instanceof Date ? createdAt.toISOString() : createdAt;
  return Buffer.from(`${iso}|${id}`, 'utf8').toString('base64url');
};

const decodeCursor = (cursor?: string): { createdAt: Date; id: string } | null => {
  if (!cursor) return null;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const sep = raw.indexOf('|');
    if (sep <= 0) return null;
    const ts = raw.slice(0, sep);
    const id = raw.slice(sep + 1);
    const parsedDate = new Date(ts);
    if (!id || Number.isNaN(parsedDate.getTime())) return null;
    return { createdAt: parsedDate, id };
  } catch {
    return null;
  }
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

  const bbox = bboxResult.value;
  const q = queryResult.value?.trim() ?? '';
  const cursor = decodeCursor(page.cursor);
  const offset = cursor ? 0 : page.offset;

  const usePostgis = (bbox !== undefined || lat !== undefined) && (await hasPostgisSpatialColumns());

  if (usePostgis) {
    const baseClauses: Prisma.Sql[] = [];
    if (bbox) {
      baseClauses.push(
        Prisma.sql`"geom" && ST_MakeEnvelope(${bbox.west}, ${bbox.south}, ${bbox.east}, ${bbox.north}, 4326)`
      );
    }
    if (lat !== undefined && lng !== undefined && radiusMeters !== undefined) {
      baseClauses.push(
        Prisma.sql`ST_DWithin("geom"::geography, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography, ${radiusMeters})`
      );
    }
    if (q) {
      const pattern = `%${q}%`;
      baseClauses.push(
        Prisma.sql`("name" ILIKE ${pattern} OR COALESCE("address", '') ILIKE ${pattern} OR COALESCE("notes", '') ILIKE ${pattern})`
      );
    }

    const baseWhere =
      baseClauses.length > 0 ? Prisma.sql`WHERE ${Prisma.join(baseClauses, ' AND ')}` : Prisma.empty;
    const countRows = await prisma.$queryRaw<Array<{ total: number }>>`
      SELECT COUNT(*)::int AS total FROM "Pin" ${baseWhere}
    `;
    const total = Number(countRows[0]?.total ?? 0);

    const pageClauses = [...baseClauses];
    if (cursor) {
      pageClauses.push(
        Prisma.sql`("createdAt" < ${cursor.createdAt} OR ("createdAt" = ${cursor.createdAt} AND "id" < ${cursor.id}))`
      );
    }
    const pageWhere =
      pageClauses.length > 0 ? Prisma.sql`WHERE ${Prisma.join(pageClauses, ' AND ')}` : Prisma.empty;
    const takePlusOne = page.limit + 1;
    const offsetClause = cursor ? Prisma.empty : Prisma.sql`OFFSET ${offset}`;

    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        notes: string | null;
        address: string | null;
        latitude: number;
        longitude: number;
        createdAt: Date;
        updatedAt: Date;
      }>
    >`
      SELECT "id", "name", "notes", "address", "latitude", "longitude", "createdAt", "updatedAt"
      FROM "Pin"
      ${pageWhere}
      ORDER BY "createdAt" DESC, "id" DESC
      LIMIT ${takePlusOne} ${offsetClause}
    `;

    const hasMore = rows.length > page.limit;
    const items = rows.slice(0, page.limit);
    const last = items[items.length - 1];

    return res.status(200).json({
      pins: items,
      total,
      limit: page.limit,
      offset,
      hasMore,
      nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
    });
  }

  const andConditions: Prisma.PinWhereInput[] = [];
  if (bbox) {
    andConditions.push({
      latitude: { gte: bbox.south, lte: bbox.north },
      longitude: { gte: bbox.west, lte: bbox.east },
    });
  }
  if (lat !== undefined && lng !== undefined && radiusMeters !== undefined) {
    const latDelta = radiusMeters / 111320;
    const lngDelta = radiusMeters / (111320 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
    andConditions.push({
      latitude: { gte: lat - latDelta, lte: lat + latDelta },
      longitude: { gte: lng - lngDelta, lte: lng + lngDelta },
    });
  }
  if (q) {
    andConditions.push({
      OR: [
        { name: { contains: q, mode: 'insensitive' } },
        { address: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
      ],
    });
  }

  const baseWhere: Prisma.PinWhereInput = andConditions.length > 0 ? { AND: andConditions } : {};
  const pageConditions = [...andConditions];
  if (cursor) {
    pageConditions.push({
      OR: [
        { createdAt: { lt: cursor.createdAt } },
        { createdAt: { equals: cursor.createdAt }, id: { lt: cursor.id } },
      ],
    });
  }
  const pageWhere: Prisma.PinWhereInput = pageConditions.length > 0 ? { AND: pageConditions } : {};

  const [total, rows] = await Promise.all([
    prisma.pin.count({ where: baseWhere }),
    prisma.pin.findMany({
      where: pageWhere,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: page.limit + 1,
      skip: cursor ? 0 : offset,
    }),
  ]);

  const hasMore = rows.length > page.limit;
  const items = rows.slice(0, page.limit);
  const last = items[items.length - 1];

  return res.status(200).json({
    pins: items,
    total,
    limit: page.limit,
    offset,
    hasMore,
    nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null,
  });
};

export const getPin = async (req: Request, res: Response) => {
  const pin = await prisma.pin.findUnique({ where: { id: req.params.id } });
  if (!pin) {
    return res.status(404).json({ error: 'Pin not found' });
  }
  res.status(200).json({ pin });
};

export const createPin = async (req: Request, res: Response) => {
  const { name, notes, address, latitude, longitude } = req.body ?? {};

  const lat = parseDecimal(latitude);
  const lng = parseDecimal(longitude);
  const cleanName = readBoundedString(name, MAX_NAME_LENGTH);
  const cleanNotes = readBoundedString(notes, MAX_NOTES_LENGTH);
  const cleanAddress = readBoundedString(address, MAX_ADDRESS_LENGTH);

  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'latitude and longitude are required numbers' });
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Coordinates are out of range' });
  }
  if (!cleanName.ok || !cleanNotes.ok || !cleanAddress.ok) {
    return res.status(400).json({ error: 'name, notes or address is invalid' });
  }
  if (!cleanName.value) {
    return res.status(400).json({ error: 'Pin name is required' });
  }

  const pin = await prisma.pin.create({
    data: {
      name: cleanName.value,
      notes: cleanNotes.value,
      address: cleanAddress.value,
      latitude: lat,
      longitude: lng,
    },
  });

  res.status(201).json({ pin });
};

export const updatePin = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { name, notes, address, latitude, longitude } = req.body ?? {};

  const existing = await prisma.pin.findUnique({ where: { id } });
  if (!existing) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const data: {
    name?: string;
    notes?: string | null;
    address?: string | null;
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

  const pin = await prisma.pin.update({ where: { id }, data });
  res.status(200).json({ pin });
};

export const deletePin = async (req: Request, res: Response) => {
  const { id } = req.params;

  const existing = await prisma.pin.findUnique({ where: { id } });
  if (!existing) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const photos = await prisma.stepPhoto.findMany({ where: { pinId: id }, select: { objectKey: true } });
  await prisma.pin.delete({ where: { id } });

  if (isR2Configured()) {
    await Promise.all(
      photos.map(async ({ objectKey }) => {
        try {
          await deleteObject(objectKey);
        } catch (err) {
          console.warn(
            JSON.stringify({
              event: 'r2_delete_failed',
              key: objectKey,
              message: err instanceof Error ? err.message : 'Unknown error',
            })
          );
        }
      })
    );
  }

  res.status(204).send();
};
