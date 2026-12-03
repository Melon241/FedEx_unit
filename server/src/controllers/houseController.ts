import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { prisma } from '../database/prisma';
import { getCachedGeocode, setCachedGeocode } from '../utils/geocodeCache';
import { nominatimSearch } from '../utils/nominatim';
import { hasPostgisSpatialColumns } from '../utils/postgis';
import {
  parseBboxParam,
  parsePaginationParams,
  readBoundedString,
  type BoundingBox,
} from '../utils/validation';

export type ZipBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

type DbZipArea = {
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
  housesSyncedAt: Date | null;
};

type HouseInput = {
  id: string;
  zipId: string;
  housenumber: string;
  street: string;
  city: string;
  address: string;
  latitude: number;
  longitude: number;
  source: string;
};

export type HouseRecord = {
  id: string;
  housenumber: string;
  street: string;
  zip: string;
  address: string;
  latitude: number;
  longitude: number;
};

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const PHOTON_URL = 'https://photon.komoot.io/api/';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_HOUSES_RETURNED = 400;

const zipLastRefreshAttempt = new Map<string, number>();
const refreshInFlight = new Map<string, Promise<void>>();

const inBounds = (lat: number, lng: number, a: DbZipArea) =>
  lat >= a.south && lat <= a.north && lng >= a.west && lng <= a.east;

const boundsIntersect = (a: DbZipArea, b: BoundingBox) =>
  a.south <= b.north && a.north >= b.south && a.west <= b.east && a.east >= b.west;

const findAreaForPoint = (
  lat: number,
  lng: number,
  rawPostcode: unknown,
  areas: DbZipArea[]
): DbZipArea | null => {
  if (typeof rawPostcode === 'string' && rawPostcode.trim()) {
    const clean = rawPostcode.trim();
    const byZip = areas.find((z) => z.zipCode === clean || z.id === clean);
    if (byZip) return byZip;
  }
  return areas.find((z) => inBounds(lat, lng, z)) ?? null;
};

const formatHouseAddress = (
  housenumber: string,
  street: string,
  city: string,
  state: string,
  zipCode: string
): string => {
  const line1 = [housenumber, street].filter(Boolean).join(' ');
  const regionZip = [[city, state].filter(Boolean).join(', '), zipCode]
    .filter(Boolean)
    .join(' ');
  return [line1, regionZip].filter(Boolean).join(', ');
};

const upsertHouses = async (items: HouseInput[]): Promise<void> => {
  for (const h of items) {
    await prisma.houseAddress.upsert({
      where: { id: h.id },
      create: h,
      update: {
        zipId: h.zipId,
        housenumber: h.housenumber,
        street: h.street,
        city: h.city,
        address: h.address,
        latitude: h.latitude,
        longitude: h.longitude,
        source: h.source,
      },
    });
  }
};

type OverpassElement = {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
};

const fetchOverpassHousesForZip = async (
  area: DbZipArea,
  allAreas: DbZipArea[]
): Promise<HouseInput[] | null> => {
  const query = `[out:json][timeout:6];nwr["addr:housenumber"](${area.south},${area.west},${area.north},${area.east});out center 250;`;

  const tryEndpoint = async (endpoint: string): Promise<HouseInput[]> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'GPS-Unit-Finder/1.0',
        },
        body: new URLSearchParams({ data: query }).toString(),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { elements?: OverpassElement[] };
      if (!Array.isArray(data.elements)) throw new Error('Invalid Overpass response');

      const records: HouseInput[] = [];
      for (const el of data.elements) {
        const lat = el.center?.lat ?? el.lat;
        const lng = el.center?.lon ?? el.lon;
        const housenumber = el.tags?.['addr:housenumber']?.trim();
        if (typeof lat !== 'number' || typeof lng !== 'number' || !housenumber) continue;

        const matchedArea = findAreaForPoint(lat, lng, el.tags?.['addr:postcode'], allAreas);
        if (!matchedArea) continue;

        const street = el.tags?.['addr:street']?.trim() || '';
        const city = el.tags?.['addr:city']?.trim() || matchedArea.city;
        const state = el.tags?.['addr:state']?.trim() || matchedArea.state;
        const address = formatHouseAddress(
          housenumber,
          street,
          city,
          state,
          matchedArea.zipCode
        );
        records.push({
          id: `osm:${el.type ?? 'n'}:${el.id ?? `${lat},${lng}`}`,
          zipId: matchedArea.id,
          housenumber,
          street,
          city,
          address,
          latitude: lat,
          longitude: lng,
          source: 'osm',
        });
      }
      return records;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    return await Promise.any(OVERPASS_ENDPOINTS.map(tryEndpoint));
  } catch {
    return null;
  }
};

type PhotonFeature = {
  geometry?: { coordinates?: number[] };
  properties?: {
    osm_type?: string;
    osm_id?: number;
    housenumber?: string;
    street?: string;
    postcode?: string;
    city?: string;
    state?: string;
  };
};

const fetchPhotonHousesInZips = async (
  query: string,
  areas: DbZipArea[],
  scopeBbox?: BoundingBox
): Promise<HouseInput[]> => {
  if (areas.length === 0 && !scopeBbox) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const south = scopeBbox?.south ?? Math.min(...areas.map((a) => a.south));
    const west = scopeBbox?.west ?? Math.min(...areas.map((a) => a.west));
    const north = scopeBbox?.north ?? Math.max(...areas.map((a) => a.north));
    const east = scopeBbox?.east ?? Math.max(...areas.map((a) => a.east));

    const areaBias = areas.length === 1 && areas[0].city ? `${query} ${areas[0].city}` : query;
    const params = new URLSearchParams({
      q: areaBias,
      bbox: `${west},${south},${east},${north}`,
      limit: '15',
      lang: 'en',
    });
    const res = await fetch(`${PHOTON_URL}?${params.toString()}`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'GPS-Unit-Finder/1.0' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { features?: PhotonFeature[] };
    const out: HouseInput[] = [];
    for (const f of data.features ?? []) {
      const coords = f.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const [lng, lat] = coords;
      const p = f.properties ?? {};
      const housenumber = p.housenumber?.trim();
      if (!housenumber) continue;
      const matchedArea = findAreaForPoint(lat, lng, p.postcode, areas);
      if (!matchedArea) continue;
      const street = p.street?.trim() || '';
      const city = p.city?.trim() || matchedArea.city;
      const state = p.state?.trim() || matchedArea.state;
      const address = formatHouseAddress(
        housenumber,
        street,
        city,
        state,
        matchedArea.zipCode
      );
      out.push({
        id: `photon:${p.osm_type ?? 'p'}:${p.osm_id ?? `${lat},${lng}`}`,
        zipId: matchedArea.id,
        housenumber,
        street,
        city,
        address,
        latitude: lat,
        longitude: lng,
        source: 'photon',
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
};

const warmZipCacheInBackground = (area: DbZipArea, allAreas: DbZipArea[]) => {
  if (refreshInFlight.has(area.id)) return;
  const lastAttempt = zipLastRefreshAttempt.get(area.id) ?? 0;
  if (Date.now() - lastAttempt < 5 * 60 * 1000) return;

  zipLastRefreshAttempt.set(area.id, Date.now());
  const task = fetchOverpassHousesForZip(area, allAreas)
    .then(async (live) => {
      if (!live || live.length === 0) return;
      await upsertHouses(live);
      await prisma.zipArea.update({
        where: { id: area.id },
        data: { housesSyncedAt: new Date() },
      });
    })
    .catch(() => {
      // Non-fatal background sync error
    })
    .finally(() => {
      refreshInFlight.delete(area.id);
    });
  refreshInFlight.set(area.id, task);
};

const matchesHouseQuery = (
  h: { housenumber: string; street: string; zip: string; address: string },
  query: string
): boolean => {
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${h.housenumber} ${h.street} ${h.zip} ${h.address}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
};

const fetchNominatimHousesInZips = async (
  query: string,
  areas: DbZipArea[],
  scopeBbox?: BoundingBox
): Promise<HouseInput[]> => {
  if (areas.length === 0 && !scopeBbox) return [];
  const south = scopeBbox?.south ?? Math.min(...areas.map((a) => a.south));
  const west = scopeBbox?.west ?? Math.min(...areas.map((a) => a.west));
  const north = scopeBbox?.north ?? Math.max(...areas.map((a) => a.north));
  const east = scopeBbox?.east ?? Math.max(...areas.map((a) => a.east));

  const areaBias =
    areas.length === 1 && areas[0].city
      ? [query, areas[0].city, areas[0].state].filter(Boolean).join(' ')
      : query;

  const items = await nominatimSearch(areaBias, {
    viewbox: `${west},${north},${east},${south}`,
    bounded: true,
    limit: 15,
  });
  if (!items) return [];

  const out: HouseInput[] = [];
  for (const item of items) {
    if (!item.housenumber) continue;
    const matchedArea = findAreaForPoint(item.latitude, item.longitude, item.zip, areas);
    if (!matchedArea) continue;
    const city = item.city || matchedArea.city;
    const state = item.state || matchedArea.state;
    const address = formatHouseAddress(
      item.housenumber,
      item.street,
      city,
      state,
      matchedArea.zipCode
    );
    out.push({
      id: item.id,
      zipId: matchedArea.id,
      housenumber: item.housenumber,
      street: item.street,
      city,
      address,
      latitude: item.latitude,
      longitude: item.longitude,
      source: 'nominatim',
    });
  }
  return out;
};

const toPublicHouse = (h: {
  id: string;
  housenumber: string;
  street: string;
  zipId: string;
  address: string;
  latitude: number;
  longitude: number;
}): HouseRecord => ({
  id: h.id,
  housenumber: h.housenumber,
  street: h.street,
  zip: h.zipId,
  address: h.address,
  latitude: h.latitude,
  longitude: h.longitude,
});

const queryHousesPage = async (params: {
  areaId?: string;
  bbox?: BoundingBox;
  query?: string;
  limit: number;
  offset: number;
}) => {
  const { areaId, bbox, query, limit, offset } = params;
  const tokens = (query ?? '').split(/\s+/).filter(Boolean).slice(0, 6);

  if (bbox && (await hasPostgisSpatialColumns())) {
    const clauses: Prisma.Sql[] = [
      Prisma.sql`"geom" && ST_MakeEnvelope(${bbox.west}, ${bbox.south}, ${bbox.east}, ${bbox.north}, 4326)`,
    ];
    if (areaId) {
      clauses.push(Prisma.sql`"zipId" = ${areaId}`);
    }
    for (const token of tokens) {
      const p = `%${token}%`;
      clauses.push(
        Prisma.sql`("housenumber" ILIKE ${p} OR "street" ILIKE ${p} OR "zipId" ILIKE ${p} OR "address" ILIKE ${p})`
      );
    }
    const whereSql = Prisma.sql`WHERE ${Prisma.join(clauses, ' AND ')}`;
    const [countRows, rows] = await Promise.all([
      prisma.$queryRaw<Array<{ total: number }>>`SELECT COUNT(*)::int AS total FROM "HouseAddress" ${whereSql}`,
      prisma.$queryRaw<
        Array<{
          id: string;
          zipId: string;
          housenumber: string;
          street: string;
          address: string;
          latitude: number;
          longitude: number;
        }>
      >`
        SELECT "id", "zipId", "housenumber", "street", "address", "latitude", "longitude"
        FROM "HouseAddress"
        ${whereSql}
        ORDER BY "zipId" ASC, "housenumber" ASC, "id" ASC
        LIMIT ${limit} OFFSET ${offset}
      `,
    ]);
    const total = Number(countRows[0]?.total ?? 0);
    return {
      houses: rows.map(toPublicHouse),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  const andConditions: Prisma.HouseAddressWhereInput[] = [];
  if (areaId) andConditions.push({ zipId: areaId });
  if (bbox) {
    andConditions.push({
      latitude: { gte: bbox.south, lte: bbox.north },
      longitude: { gte: bbox.west, lte: bbox.east },
    });
  }
  for (const token of tokens) {
    andConditions.push({
      OR: [
        { housenumber: { contains: token, mode: 'insensitive' } },
        { street: { contains: token, mode: 'insensitive' } },
        { zipId: { contains: token, mode: 'insensitive' } },
        { address: { contains: token, mode: 'insensitive' } },
      ],
    });
  }
  const where: Prisma.HouseAddressWhereInput = andConditions.length > 0 ? { AND: andConditions } : {};

  const [total, rows] = await Promise.all([
    prisma.houseAddress.count({ where }),
    prisma.houseAddress.findMany({
      where,
      orderBy: [{ zipId: 'asc' }, { housenumber: 'asc' }, { id: 'asc' }],
      take: limit,
      skip: offset,
    }),
  ]);
  return {
    houses: rows.map(toPublicHouse),
    total,
    hasMore: offset + rows.length < total,
  };
};

export const listHouses = async (req: Request, res: Response) => {
  const areaIdResult = readBoundedString(req.query.areaId, 40);
  const queryResult = readBoundedString(req.query.query, 120);
  const bboxResult = parseBboxParam(req.query.bbox);
  if (!areaIdResult.ok || !queryResult.ok || !bboxResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameters' });
  }

  const page = parsePaginationParams(req.query as Record<string, unknown>, {
    defaultLimit: 200,
    maxLimit: MAX_HOUSES_RETURNED,
  });
  if (!page.ok) {
    return res.status(400).json({ error: page.error });
  }

  const areaId = areaIdResult.value ?? undefined;
  const query = (queryResult.value ?? '').trim().toLowerCase();
  const bbox = bboxResult.value;

  const allAreas = await prisma.zipArea.findMany({
    where: { active: true },
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  });
  const targetAreas = areaId
    ? allAreas.filter((a) => a.id === areaId)
    : bbox
      ? allAreas.filter((a) => boundsIntersect(a, bbox))
      : allAreas;

  if (areaId && targetAreas.length === 0) {
    return res.status(400).json({ error: 'Unknown ZIP area' });
  }

  for (const area of targetAreas.slice(0, 4)) {
    const syncedAt = area.housesSyncedAt ? area.housesSyncedAt.getTime() : 0;
    if (!syncedAt || Date.now() - syncedAt >= CACHE_TTL_MS) {
      warmZipCacheInBackground(area, allAreas);
    }
  }

  let housePage = await queryHousesPage({
    areaId,
    bbox,
    query: query || undefined,
    limit: page.limit,
    offset: page.offset,
  });

  if (query && page.offset === 0 && housePage.houses.length < 5 && query.length >= 2 && targetAreas.length > 0) {
    const cacheKey = `houses:${areaId ?? 'all'}:${query}`;
    const cachedMatches = await getCachedGeocode<HouseInput[]>(cacheKey);

    let remoteMatches: HouseInput[];
    if (cachedMatches) {
      remoteMatches = cachedMatches;
    } else {
      const nomMatches = await fetchNominatimHousesInZips(
        queryResult.value ?? '',
        targetAreas,
        bbox
      );
      const scopedNom = nomMatches.filter((m) => !areaId || m.zipId === areaId);
      const exactNom = scopedNom.filter((m) =>
        matchesHouseQuery({ ...m, zip: m.zipId }, query)
      );

      if (exactNom.length > 0) {
        remoteMatches = exactNom;
      } else {
        const photonMatches = await fetchPhotonHousesInZips(
          queryResult.value ?? '',
          targetAreas,
          bbox
        );
        const scopedPhoton = photonMatches.filter((m) => !areaId || m.zipId === areaId);
        const exactPhoton = scopedPhoton.filter((m) =>
          matchesHouseQuery({ ...m, zip: m.zipId }, query)
        );
        remoteMatches =
          exactPhoton.length > 0
            ? exactPhoton
            : housePage.houses.length === 0
              ? (scopedNom.length > 0 ? scopedNom : scopedPhoton).slice(0, 5)
              : [];
      }

      if (remoteMatches.length > 0) {
        await setCachedGeocode(cacheKey, remoteMatches);
      }
    }

    if (remoteMatches.length > 0) {
      await upsertHouses(remoteMatches);
      housePage = await queryHousesPage({
        areaId,
        bbox,
        query,
        limit: page.limit,
        offset: page.offset,
      });
    }
  }

  return res.status(200).json({
    areas: allAreas.map((a) => ({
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
    })),
    houses: housePage.houses,
    total: housePage.total,
    limit: page.limit,
    offset: page.offset,
    hasMore: housePage.hasMore,
    nextCursor: null,
  });
};
