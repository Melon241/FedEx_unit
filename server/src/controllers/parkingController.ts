import { Request, Response } from 'express';
import { distanceMeters, type Coords } from '../utils/geo';
import {
  recordOverpassMirrorAttempt,
  recordOverpassRequestMetric,
  recordParkingCacheHit,
  recordParkingCacheMiss,
  recordPhotonMetric,
} from '../utils/geoMetrics';
import { parseDecimal, readBoundedString } from '../utils/validation';

type ParkingLotGeometry = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
};

type ParkingLot = ParkingLotGeometry & { distanceMeters: number };

type Bounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

type OverpassElement = {
  type?: unknown;
  id?: unknown;
  lat?: unknown;
  lon?: unknown;
  center?: { lat?: unknown; lon?: unknown };
  tags?: Record<string, unknown>;
};

type PhotonFeature = {
  properties?: {
    osm_type?: unknown;
    osm_id?: unknown;
    name?: unknown;
    street?: unknown;
    city?: unknown;
  };
  geometry?: { coordinates?: unknown };
};

const DEFAULT_RADIUS_METERS = 1000;
const MAX_RADIUS_METERS = 5000;
const MAX_RESULTS = 100;
const MAX_UPSTREAM_ELEMENTS = 1000;
const MAX_PARKING_NAME_LENGTH = 120;
const MAX_OSM_ID_LENGTH = 40;
// Reject requests that would ask Overpass for a huge slice of the planet.
const MAX_BBOX_SPAN_DEGREES = 0.5;
// Parking lots do not move, so keep responses for a day. Bounds are snapped to
// a ~100 m grid (and rounded outwards) so nearby pans reuse the same entry.
const BBOX_GRID = 1000;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const OVERPASS_TIMEOUT_MS = 6000;
const PHOTON_TIMEOUT_MS = 4000;

// Robust public mirrors, most reliable first. The main overpass-api.de server
// is crowded, so it is only a last resort.
const OVERPASS_ENDPOINTS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];

const PHOTON_URL = 'https://photon.komoot.io/api/';

const cache = new Map<string, { expiresAt: number; parkingLots: ParkingLotGeometry[] }>();

const parseBounds = (value: unknown): Bounds | null => {
  if (typeof value !== 'string' || value.trim() === '') return null;

  const parts = value.split(',').map((part) => parseDecimal(part));
  if (parts.length !== 4 || parts.some((part) => part == null)) {
    return null;
  }

  const [south, west, north, east] = parts as number[];
  return { south, west, north, east };
};

const isValidBounds = (bounds: Bounds) =>
  bounds.south >= -90 &&
  bounds.north <= 90 &&
  bounds.west >= -180 &&
  bounds.east <= 180 &&
  bounds.south < bounds.north &&
  bounds.west < bounds.east &&
  bounds.north - bounds.south <= MAX_BBOX_SPAN_DEGREES &&
  bounds.east - bounds.west <= MAX_BBOX_SPAN_DEGREES;

const clampRadius = (value: number | null) => {
  if (value == null) return DEFAULT_RADIUS_METERS;
  return Math.min(Math.max(value, 50), MAX_RADIUS_METERS);
};

// Snap a box outwards to a coarse grid. Two nearby viewports then map to the
// same cache key, and the larger fetched box always covers the request.
const snapBounds = (bounds: Bounds): Bounds => ({
  south: Math.floor(bounds.south * BBOX_GRID) / BBOX_GRID,
  west: Math.floor(bounds.west * BBOX_GRID) / BBOX_GRID,
  north: Math.ceil(bounds.north * BBOX_GRID) / BBOX_GRID,
  east: Math.ceil(bounds.east * BBOX_GRID) / BBOX_GRID,
});

const cacheKeyFor = (bounds: Bounds, radius: number) =>
  [
    bounds.south.toFixed(3),
    bounds.west.toFixed(3),
    bounds.north.toFixed(3),
    bounds.east.toFixed(3),
    Math.round(radius),
  ].join(':');

const boundsFromCircle = (center: Coords, radius: number): Bounds => {
  const latDelta = radius / 111320;
  const lngDelta =
    radius / (111320 * Math.max(Math.cos((center.latitude * Math.PI) / 180), 0.01));

  return {
    south: center.latitude - latDelta,
    west: center.longitude - lngDelta,
    north: center.latitude + latDelta,
    east: center.longitude + lngDelta,
  };
};

const dedupe = (lots: ParkingLotGeometry[]) => {
  const byId = new Map<string, ParkingLotGeometry>();
  for (const lot of lots) {
    if (!byId.has(lot.id)) byId.set(lot.id, lot);
  }
  return Array.from(byId.values());
};

const toParkingLots = (
  lots: ParkingLotGeometry[],
  center: Coords,
  radius: number
): ParkingLot[] =>
  lots
    .map((lot) => ({
      ...lot,
      distanceMeters: distanceMeters(center, {
        latitude: lot.latitude,
        longitude: lot.longitude,
      }),
    }))
    .filter((lot) => lot.distanceMeters <= radius)
    .sort((a, b) => a.distanceMeters - b.distanceMeters)
    .slice(0, MAX_RESULTS);

const fetchWithTimeout = async (
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  timeoutMs: number
) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

// Resolve with the first fulfilled promise, or null when every attempt fails.
// Pending attempts are aborted by the caller once a winner is known.
const firstSuccess = <T,>(promises: Promise<T>[]): Promise<T | null> =>
  new Promise((resolve) => {
    let failures = 0;
    for (const promise of promises) {
      promise.then(
        (value) => resolve(value),
        () => {
          failures += 1;
          if (failures === promises.length) resolve(null);
        }
      );
    }
  });

const readOsmId = (value: unknown): string | null => {
  const candidate = typeof value === 'number' && Number.isFinite(value) ? String(value) : value;
  const result = readBoundedString(candidate, MAX_OSM_ID_LENGTH);
  return result.ok ? result.value : null;
};

const toParkingLot = (
  latitude: unknown,
  longitude: unknown,
  name: unknown,
  id: string
): ParkingLotGeometry | null => {
  if (typeof latitude !== 'number' || !Number.isFinite(latitude)) return null;
  if (typeof longitude !== 'number' || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

  const cleanName = typeof name === 'string' ? readBoundedString(name, MAX_PARKING_NAME_LENGTH) : null;
  if (cleanName && !cleanName.ok) return null;

  return { id, name: cleanName?.value ?? 'Parking', latitude, longitude };
};

const elementToGeometry = (element: OverpassElement, index: number): ParkingLotGeometry[] => {
  const latitude = element.center?.lat ?? element.lat;
  const longitude = element.center?.lon ?? element.lon;

  const type = readBoundedString(element.type, MAX_OSM_ID_LENGTH);
  const osmId = readOsmId(element.id);
  const id =
    type.ok && type.value != null && osmId != null
      ? `${type.value}/${osmId}`
      : `overpass/${index}`;

  const lot = toParkingLot(latitude, longitude, element.tags?.name, id);
  return lot ? [lot] : [];
};

const fetchFromOverpass = async (bounds: Bounds): Promise<ParkingLotGeometry[] | null> => {
  const query = `[out:json][timeout:15];nwr["amenity"="parking"](${bounds.south},${bounds.west},${bounds.north},${bounds.east});out center ${MAX_RESULTS};`;

  const controllers: AbortController[] = [];
  const start = Date.now();

  const attempt = async (endpoint: string): Promise<ParkingLotGeometry[]> => {
    const controller = new AbortController();
    controllers.push(controller);
    const timer = setTimeout(() => controller.abort(), OVERPASS_TIMEOUT_MS);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          'User-Agent': 'GPSApp/1.0 (nearby parking lookup)',
        },
        body: new URLSearchParams({ data: query }).toString(),
        signal: controller.signal,
      });

      if (!res.ok) {
        recordOverpassMirrorAttempt(endpoint, false);
        throw new Error(`Overpass ${endpoint} returned ${res.status}`);
      }

      const data = (await res.json()) as { elements?: OverpassElement[] };
      if (!Array.isArray(data.elements)) {
        recordOverpassMirrorAttempt(endpoint, false);
        throw new Error(`Overpass ${endpoint} returned an unexpected payload`);
      }

      recordOverpassMirrorAttempt(endpoint, true);
      return dedupe(
        data.elements
          .slice(0, MAX_UPSTREAM_ELEMENTS)
          .flatMap((element, index) => elementToGeometry(element, index))
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        recordOverpassMirrorAttempt(endpoint, false);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    // Query the mirrors in parallel and take the first usable answer, then
    // cancel the rest so a slow mirror does not keep working for nothing.
    const result = await firstSuccess(OVERPASS_ENDPOINTS.map(attempt));
    const latencyMs = Date.now() - start;
    recordOverpassRequestMetric(
      result !== null,
      latencyMs,
      result === null ? 'All Overpass mirrors failed' : undefined
    );
    return result;
  } catch (err) {
    recordOverpassRequestMetric(
      false,
      Date.now() - start,
      err instanceof Error ? err.message : 'Overpass parking lookup failed'
    );
    return null;
  } finally {
    for (const controller of controllers) controller.abort();
  }
};

const fetchFromPhoton = async (bounds: Bounds): Promise<ParkingLotGeometry[] | null> => {
  // Photon only indexes named OSM places, but it is a useful fallback when the
  // Overpass API is unavailable.
  const bbox = [bounds.west, bounds.south, bounds.east, bounds.north]
    .map((value) => value.toFixed(6))
    .join(',');

  const start = Date.now();
  try {
    const res = await fetchWithTimeout(
      `${PHOTON_URL}?q=parking&bbox=${bbox}&osm_tag=amenity:parking&limit=${MAX_RESULTS}`,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'GPSApp/1.0 (nearby parking lookup)',
        },
      },
      PHOTON_TIMEOUT_MS
    );

    const latencyMs = Date.now() - start;
    if (!res.ok) {
      recordPhotonMetric('parking', false, latencyMs, res.status, `HTTP ${res.status}`);
      return null;
    }

    const data = (await res.json()) as { features?: PhotonFeature[] };
    if (!Array.isArray(data.features)) {
      recordPhotonMetric('parking', false, latencyMs, res.status, 'Invalid response shape');
      return null;
    }

    recordPhotonMetric('parking', true, latencyMs, res.status);
    return dedupe(
      data.features.slice(0, MAX_UPSTREAM_ELEMENTS).flatMap((feature, index): ParkingLotGeometry[] => {
        const coordinates = feature.geometry?.coordinates;
        const longitude = Array.isArray(coordinates) ? coordinates[0] : undefined;
        const latitude = Array.isArray(coordinates) ? coordinates[1] : undefined;

        const properties = feature.properties ?? {};
        const osmType = readBoundedString(properties.osm_type, MAX_OSM_ID_LENGTH);
        const osmId = readOsmId(properties.osm_id);
        const id =
          osmType.ok && osmType.value != null && osmId != null
            ? `${osmType.value}/${osmId}`
            : `photon/${index}`;

        const lot = toParkingLot(latitude, longitude, properties.name, id);
        return lot ? [lot] : [];
      })
    );
  } catch (err) {
    recordPhotonMetric(
      'parking',
      false,
      Date.now() - start,
      null,
      err instanceof Error ? err.message : 'Photon parking lookup failed'
    );
    return null;
  }
};

const storeCache = (key: string, parkingLots: ParkingLotGeometry[]) => {
  const now = Date.now();

  if (cache.size >= MAX_CACHE_ENTRIES) {
    for (const [entryKey, entry] of cache) {
      if (entry.expiresAt <= now) cache.delete(entryKey);
    }
    // Map keeps insertion order, so deleting the first keys drops the oldest.
    while (cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  cache.set(key, { expiresAt: now + CACHE_TTL_MS, parkingLots });
};

export const searchParking = async (req: Request, res: Response) => {
  const lat = parseDecimal(req.query.lat);
  const lng = parseDecimal(req.query.lng);

  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'lat and lng are required numbers' });
  }

  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Coordinates are out of range' });
  }

  const radius = clampRadius(parseDecimal(req.query.radius));
  const center = { latitude: lat, longitude: lng };

  const requestedBounds = req.query.bbox != null ? parseBounds(req.query.bbox) : null;
  if (req.query.bbox != null && requestedBounds == null) {
    return res.status(400).json({ error: 'bbox must be "south,west,north,east"' });
  }

  const bounds = requestedBounds ?? boundsFromCircle(center, radius);
  if (!isValidBounds(bounds)) {
    return res.status(400).json({ error: 'bbox is out of range or too large' });
  }

  const queryBounds = snapBounds(bounds);
  const cacheKey = cacheKeyFor(queryBounds, radius);
  const cached = cache.get(cacheKey);

  let geometryLots: ParkingLotGeometry[];

  if (cached && cached.expiresAt > Date.now()) {
    recordParkingCacheHit();
    geometryLots = cached.parkingLots;
  } else {
    recordParkingCacheMiss();
    // Remember only successful lookups so a temporary outage can be retried.
    const overpassLots = await fetchFromOverpass(queryBounds);

    if (overpassLots != null) {
      geometryLots = overpassLots;
      storeCache(cacheKey, geometryLots);
    } else {
      const photonLots = await fetchFromPhoton(queryBounds);

      if (photonLots == null) {
        return res
          .status(503)
          .json({ error: 'Parking data is temporarily unavailable' });
      }

      geometryLots = photonLots;
      storeCache(cacheKey, geometryLots);
    }
  }

  res.status(200).json({ parkingLots: toParkingLots(geometryLots, center, radius) });
};
