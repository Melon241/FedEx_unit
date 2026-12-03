import { Request, Response } from 'express';
import {
  INITIAL_ZIP_AREAS,
  store,
  type HouseAddressRecord,
  type ZipAreaRecord,
} from '../store';
import { getCachedGeocode, setCachedGeocode } from '../utils/geocodeCache';
import { nominatimSearch } from '../utils/nominatim';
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

export type ZipAreaDef = {
  id: string;
  zipCode: string;
  name: string;
  city: string;
  state: string;
  country: string;
  center: { latitude: number; longitude: number };
  bounds: ZipBounds;
  active: boolean;
  sortOrder: number;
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

export const ZIP_AREA_DEFS: ZipAreaDef[] = INITIAL_ZIP_AREAS.map(
  ({ id, zipCode, name, city, state, country, center, bounds, active, sortOrder }) => ({
    id,
    zipCode,
    name,
    city,
    state,
    country,
    center,
    bounds,
    active,
    sortOrder,
  })
);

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

const inBounds = (lat: number, lng: number, b: ZipBounds) =>
  lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;

const boundsIntersect = (a: ZipBounds, b: BoundingBox) =>
  a.south <= b.north && a.north >= b.south && a.west <= b.east && a.east >= b.west;

const findAreaForPoint = (
  lat: number,
  lng: number,
  rawPostcode: unknown,
  areas: ZipAreaRecord[]
): ZipAreaRecord | null => {
  if (typeof rawPostcode === 'string' && rawPostcode.trim()) {
    const clean = rawPostcode.trim();
    const byZip = areas.find((z) => z.zipCode === clean || z.id === clean);
    if (byZip) return byZip;
  }
  return areas.find((z) => inBounds(lat, lng, z.bounds)) ?? null;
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

type OverpassElement = {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
};

const fetchOverpassHousesForZip = async (
  area: ZipAreaRecord,
  allAreas: ZipAreaRecord[]
): Promise<HouseAddressRecord[] | null> => {
  const b = area.bounds;
  const query = `[out:json][timeout:6];nwr["addr:housenumber"](${b.south},${b.west},${b.north},${b.east});out center 250;`;

  const tryEndpoint = async (endpoint: string): Promise<HouseAddressRecord[]> => {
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

      const records: HouseAddressRecord[] = [];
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
          housenumber,
          street,
          zip: matchedArea.id,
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
  areas: ZipAreaRecord[],
  scopeBbox?: BoundingBox
): Promise<HouseAddressRecord[]> => {
  if (areas.length === 0 && !scopeBbox) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const south = scopeBbox?.south ?? Math.min(...areas.map((a) => a.bounds.south));
    const west = scopeBbox?.west ?? Math.min(...areas.map((a) => a.bounds.west));
    const north = scopeBbox?.north ?? Math.max(...areas.map((a) => a.bounds.north));
    const east = scopeBbox?.east ?? Math.max(...areas.map((a) => a.bounds.east));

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
    const out: HouseAddressRecord[] = [];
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
        housenumber,
        street,
        zip: matchedArea.id,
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

const warmZipCacheInBackground = (area: ZipAreaRecord, allAreas: ZipAreaRecord[]) => {
  if (refreshInFlight.has(area.id)) return;
  const lastAttempt = zipLastRefreshAttempt.get(area.id) ?? 0;
  if (Date.now() - lastAttempt < 5 * 60 * 1000) return;

  zipLastRefreshAttempt.set(area.id, Date.now());
  const task = fetchOverpassHousesForZip(area, allAreas)
    .then(async (live) => {
      if (!live || live.length === 0) return;
      await store.upsertHouses(live);
      await store.markZipAreaSynced(area.id);
    })
    .catch(() => {
      // Non-fatal background sync error
    })
    .finally(() => {
      refreshInFlight.delete(area.id);
    });
  refreshInFlight.set(area.id, task);
};

const matchesHouseQuery = (h: HouseRecord, query: string): boolean => {
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${h.housenumber} ${h.street} ${h.zip} ${h.address}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
};

const fetchNominatimHousesInZips = async (
  query: string,
  areas: ZipAreaRecord[],
  scopeBbox?: BoundingBox
): Promise<HouseAddressRecord[]> => {
  if (areas.length === 0 && !scopeBbox) return [];
  const south = scopeBbox?.south ?? Math.min(...areas.map((a) => a.bounds.south));
  const west = scopeBbox?.west ?? Math.min(...areas.map((a) => a.bounds.west));
  const north = scopeBbox?.north ?? Math.max(...areas.map((a) => a.bounds.north));
  const east = scopeBbox?.east ?? Math.max(...areas.map((a) => a.bounds.east));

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

  const out: HouseAddressRecord[] = [];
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
      housenumber: item.housenumber,
      street: item.street,
      zip: matchedArea.id,
      city,
      address,
      latitude: item.latitude,
      longitude: item.longitude,
      source: 'nominatim',
    });
  }
  return out;
};

const toPublicHouse = (h: HouseAddressRecord): HouseRecord => ({
  id: h.id,
  housenumber: h.housenumber,
  street: h.street,
  zip: h.zip,
  address: h.address,
  latitude: h.latitude,
  longitude: h.longitude,
});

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

  const allAreas = await store.listZipAreas(true);
  const targetAreas = areaId
    ? allAreas.filter((a) => a.id === areaId)
    : bbox
      ? allAreas.filter((a) => boundsIntersect(a.bounds, bbox))
      : allAreas;

  if (areaId && targetAreas.length === 0) {
    return res.status(400).json({ error: 'Unknown ZIP area' });
  }

  for (const area of targetAreas.slice(0, 4)) {
    const syncedAt = area.housesSyncedAt ? new Date(area.housesSyncedAt).getTime() : 0;
    if (!syncedAt || Date.now() - syncedAt >= CACHE_TTL_MS) {
      warmZipCacheInBackground(area, allAreas);
    }
  }

  let dbPage = await store.listHousesPaginated({
    areaId,
    bbox,
    query: query || undefined,
    limit: page.limit,
    offset: page.offset,
  });
  let houses: HouseRecord[] = dbPage.items.map(toPublicHouse);

  if (query && page.offset === 0 && houses.length < 5 && query.length >= 2 && targetAreas.length > 0) {
    const cacheKey = `houses:${areaId ?? 'all'}:${query}`;
    const cachedMatches = await getCachedGeocode<HouseAddressRecord[]>(cacheKey);

    let remoteMatches: HouseAddressRecord[];
    if (cachedMatches) {
      remoteMatches = cachedMatches;
    } else {
      const nomMatches = await fetchNominatimHousesInZips(
        queryResult.value ?? '',
        targetAreas,
        bbox
      );
      const scopedNom = nomMatches.filter((m) => !areaId || m.zip === areaId);
      const exactNom = scopedNom.filter((m) => matchesHouseQuery(m, query));

      if (exactNom.length > 0) {
        remoteMatches = exactNom;
      } else {
        const photonMatches = await fetchPhotonHousesInZips(
          queryResult.value ?? '',
          targetAreas,
          bbox
        );
        const scopedPhoton = photonMatches.filter((m) => !areaId || m.zip === areaId);
        const exactPhoton = scopedPhoton.filter((m) => matchesHouseQuery(m, query));
        remoteMatches =
          exactPhoton.length > 0
            ? exactPhoton
            : houses.length === 0
              ? (scopedNom.length > 0 ? scopedNom : scopedPhoton).slice(0, 5)
              : [];
      }

      if (remoteMatches.length > 0) {
        await setCachedGeocode(cacheKey, remoteMatches);
      }
    }

    if (remoteMatches.length > 0) {
      await store.upsertHouses(remoteMatches);
      dbPage = await store.listHousesPaginated({
        areaId,
        bbox,
        query,
        limit: page.limit,
        offset: page.offset,
      });
      houses = dbPage.items.map(toPublicHouse);
    }
  }

  return res.status(200).json({
    areas: allAreas.map(({ id, zipCode, name, city, state, country, center, bounds, active, sortOrder }) => ({
      id,
      zipCode,
      name,
      city,
      state,
      country,
      center,
      bounds,
      active,
      sortOrder,
    })),
    houses,
    total: dbPage.total,
    limit: dbPage.limit,
    offset: dbPage.offset,
    hasMore: dbPage.hasMore,
    nextCursor: dbPage.nextCursor,
  });
};
