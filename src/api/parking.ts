import { distanceMeters } from '../utils/geo';
import { apiFetch } from './client';

export type ParkingLot = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  distanceMeters: number;
};

export type ParkingBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

type CachedParkingLot = Pick<ParkingLot, 'id' | 'name' | 'latitude' | 'longitude'>;

type CacheEntry = {
  centerKey: string;
  radiusMeters: number;
  bounds: ParkingBounds;
  savedAt: number;
  parkingLots: CachedParkingLot[];
};

const CACHE_STORAGE_KEY = 'parking-cache-v1';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 25;
const MAX_RESULTS = 100;
const CACHE_GRID = 1000;
const FETCH_TIMEOUT_MS = 15000;

let memoryEntries: CacheEntry[] | null = null;

const snapDown = (value: number) => Math.floor(value * CACHE_GRID) / CACHE_GRID;
const snapUp = (value: number) => Math.ceil(value * CACHE_GRID) / CACHE_GRID;
const snapCoord = (value: number) => Math.round(value * CACHE_GRID) / CACHE_GRID;

const snapBounds = (bounds: ParkingBounds): ParkingBounds => ({
  south: snapDown(bounds.south),
  west: snapDown(bounds.west),
  north: snapUp(bounds.north),
  east: snapUp(bounds.east),
});

const boundsAround = (latitude: number, longitude: number, radiusMeters: number): ParkingBounds => {
  const latDelta = radiusMeters / 111320;
  const lngDelta =
    radiusMeters / (111320 * Math.max(Math.cos((latitude * Math.PI) / 180), 0.01));

  return {
    south: latitude - latDelta,
    west: longitude - lngDelta,
    north: latitude + latDelta,
    east: longitude + lngDelta,
  };
};

const containsBounds = (outer: ParkingBounds, inner: ParkingBounds) =>
  outer.south <= inner.south &&
  outer.west <= inner.west &&
  outer.north >= inner.north &&
  outer.east >= inner.east;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isBounds = (value: unknown): value is ParkingBounds => {
  if (!value || typeof value !== 'object') return false;
  const bounds = value as Record<string, unknown>;
  return (
    isFiniteNumber(bounds.south) &&
    isFiniteNumber(bounds.west) &&
    isFiniteNumber(bounds.north) &&
    isFiniteNumber(bounds.east)
  );
};

const isCachedLot = (value: unknown): value is CachedParkingLot => {
  if (!value || typeof value !== 'object') return false;
  const lot = value as Record<string, unknown>;
  return (
    typeof lot.id === 'string' &&
    typeof lot.name === 'string' &&
    isFiniteNumber(lot.latitude) &&
    isFiniteNumber(lot.longitude)
  );
};

const isCacheEntry = (value: unknown): value is CacheEntry => {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.centerKey === 'string' &&
    isFiniteNumber(entry.radiusMeters) &&
    isBounds(entry.bounds) &&
    isFiniteNumber(entry.savedAt) &&
    Array.isArray(entry.parkingLots) &&
    entry.parkingLots.every(isCachedLot)
  );
};

const isFresh = (entry: CacheEntry) => Date.now() - entry.savedAt < CACHE_TTL_MS;

const loadCache = (): CacheEntry[] => {
  if (memoryEntries) return memoryEntries;
  try {
    const raw = localStorage.getItem(CACHE_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    memoryEntries = Array.isArray(parsed)
      ? parsed.filter(isCacheEntry).filter(isFresh)
      : [];
  } catch {
    memoryEntries = [];
  }
  return memoryEntries;
};

const persistCache = (entries: CacheEntry[]) => {
  memoryEntries = entries;
  try {
    localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore storage quota errors
  }
};

const findCachedEntry = (
  entries: CacheEntry[],
  centerKey: string,
  radiusMeters: number,
  bounds: ParkingBounds
) =>
  entries.find(
    (entry) =>
      entry.centerKey === centerKey &&
      entry.radiusMeters === radiusMeters &&
      isFresh(entry) &&
      containsBounds(entry.bounds, bounds)
  );

const rememberParking = (
  centerKey: string,
  radiusMeters: number,
  bounds: ParkingBounds,
  parkingLots: CachedParkingLot[]
) => {
  const entries = loadCache();
  const next = entries.filter(
    (entry) =>
      !(
        entry.centerKey === centerKey &&
        entry.radiusMeters === radiusMeters &&
        containsBounds(entry.bounds, bounds) &&
        containsBounds(bounds, entry.bounds)
      ) && isFresh(entry)
  );
  next.push({ centerKey, radiusMeters, bounds, savedAt: Date.now(), parkingLots });
  persistCache(next.slice(-MAX_CACHE_ENTRIES));
};

const toParkingLots = (
  lots: CachedParkingLot[],
  latitude: number,
  longitude: number,
  radiusMeters: number
): ParkingLot[] =>
  lots
    .map((lot) => ({
      ...lot,
      distanceMeters: distanceMeters(
        { latitude, longitude },
        { latitude: lot.latitude, longitude: lot.longitude }
      ),
    }))
    .filter((lot) => lot.distanceMeters <= radiusMeters)
    .sort((a, b) => a.distanceMeters - b.distanceMeters)
    .slice(0, MAX_RESULTS);

export const listNearbyParking = async (
  latitude: number,
  longitude: number,
  radiusMeters = 1000,
  bounds?: ParkingBounds
): Promise<ParkingLot[]> => {
  const requestedBounds = snapBounds(
    bounds ?? boundsAround(latitude, longitude, radiusMeters)
  );
  const centerKey = `${snapCoord(latitude)}:${snapCoord(longitude)}`;

  const entries = loadCache();
  const cached = findCachedEntry(entries, centerKey, radiusMeters, requestedBounds);
  if (cached) {
    return toParkingLots(cached.parkingLots, latitude, longitude, radiusMeters);
  }

  const query = [
    `lat=${encodeURIComponent(String(latitude))}`,
    `lng=${encodeURIComponent(String(longitude))}`,
    `radius=${encodeURIComponent(String(radiusMeters))}`,
    `bbox=${encodeURIComponent(
      [
        requestedBounds.south,
        requestedBounds.west,
        requestedBounds.north,
        requestedBounds.east,
      ]
        .map((value) => value.toFixed(6))
        .join(',')
    )}`,
  ].join('&');

  const res = await apiFetch(`/api/parking?${query}`, {
    method: 'GET',
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  const data = ((await res.json().catch(() => ({}))) ?? {}) as {
    parkingLots?: ParkingLot[];
  };

  if (!res.ok) {
    throw new Error('Could not load nearby parking lots');
  }

  const lots = Array.isArray(data.parkingLots)
    ? data.parkingLots.filter(
        (lot) =>
          typeof lot?.id === 'string' &&
          typeof lot?.name === 'string' &&
          isFiniteNumber(lot?.latitude) &&
          isFiniteNumber(lot?.longitude)
      )
    : [];

  rememberParking(
    centerKey,
    radiusMeters,
    requestedBounds,
    lots.map(({ id, name, latitude: lat, longitude: lng }) => ({
      id,
      name,
      latitude: lat,
      longitude: lng,
    }))
  );

  return toParkingLots(lots, latitude, longitude, radiusMeters);
};
