import { Prisma } from '@prisma/client';
import { prisma } from '../database/prisma';
import { recordGeocodeCacheHit, recordGeocodeCacheMiss } from './geoMetrics';

export const GEOCODE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_MEMORY_ENTRIES = 2000;

const memStore = new Map<string, { expiresAt: number; value: unknown }>();

export const getCachedGeocode = async <T>(key: string): Promise<T | null> => {
  const now = Date.now();
  const hit = memStore.get(key);
  if (hit) {
    if (hit.expiresAt > now) {
      memStore.delete(key);
      memStore.set(key, hit);
      recordGeocodeCacheHit('memory');
      return hit.value as T;
    }
    memStore.delete(key);
  }

  try {
    const row = await prisma.geocodeCache.findUnique({ where: { key } });
    if (!row) {
      recordGeocodeCacheMiss();
      return null;
    }
    const expiresAt = row.expiresAt.getTime();
    if (expiresAt <= now) {
      await prisma.geocodeCache.delete({ where: { key } }).catch(() => undefined);
      recordGeocodeCacheMiss();
      return null;
    }
    if (memStore.size >= MAX_MEMORY_ENTRIES) {
      const oldest = memStore.keys().next().value;
      if (oldest !== undefined) memStore.delete(oldest);
    }
    memStore.set(key, { expiresAt, value: row.value });
    recordGeocodeCacheHit('db');
    return row.value as T;
  } catch {
    recordGeocodeCacheMiss();
    return null;
  }
};

export const setCachedGeocode = async <T>(key: string, value: T): Promise<void> => {
  const expiresAtMs = Date.now() + GEOCODE_CACHE_TTL_MS;
  if (memStore.has(key)) {
    memStore.delete(key);
  } else if (memStore.size >= MAX_MEMORY_ENTRIES) {
    const oldest = memStore.keys().next().value;
    if (oldest !== undefined) memStore.delete(oldest);
  }
  memStore.set(key, { expiresAt: expiresAtMs, value });

  try {
    const jsonValue = value as Prisma.InputJsonValue;
    const expiresAt = new Date(expiresAtMs);
    await prisma.geocodeCache.upsert({
      where: { key },
      create: { key, value: jsonValue, expiresAt },
      update: { value: jsonValue, expiresAt },
    });
  } catch {
    // Non-fatal cache write failure
  }
};
