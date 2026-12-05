import fs from 'fs';
import path from 'path';
import { getPool, isDatabaseConfigured } from '../db';
import { recordGeocodeCacheHit, recordGeocodeCacheMiss } from './geoMetrics';

export const GEOCODE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_CACHE_ENTRIES = 5000;
const CACHE_DIR = path.resolve(process.cwd(), '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'geocode-cache.json');
const FLUSH_DEBOUNCE_MS = 800;

type CacheEntry = {
  cachedAt: number;
  value: unknown;
};

const memStore = new Map<string, CacheEntry>();
let loaded = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let writeChain: Promise<void> = Promise.resolve();

const ensureLoaded = () => {
  if (loaded) return;
  loaded = true;
  if (isDatabaseConfigured()) return;
  try {
    if (!fs.existsSync(CACHE_FILE)) return;
    const raw = fs.readFileSync(CACHE_FILE, 'utf8');
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    if (!parsed || typeof parsed !== 'object') return;
    const now = Date.now();
    for (const [key, entry] of Object.entries(parsed)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof entry.cachedAt === 'number' &&
        now - entry.cachedAt < GEOCODE_CACHE_TTL_MS
      ) {
        memStore.set(key, entry);
      }
    }
  } catch {
    // Ignore corrupt or unreadable cache file and start clean
  }
};

const scheduleFlush = () => {
  if (isDatabaseConfigured() || flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    writeChain = writeChain
      .then(async () => {
        await fs.promises.mkdir(CACHE_DIR, { recursive: true });
        const now = Date.now();
        const serialized: Record<string, CacheEntry> = {};
        for (const [key, entry] of memStore.entries()) {
          if (now - entry.cachedAt < GEOCODE_CACHE_TTL_MS) {
            serialized[key] = entry;
          } else {
            memStore.delete(key);
          }
        }
        const tempFile = `${CACHE_FILE}.${process.pid}.tmp`;
        await fs.promises.writeFile(tempFile, JSON.stringify(serialized), 'utf8');
        await fs.promises.rename(tempFile, CACHE_FILE);
      })
      .catch(() => {
        // Non-fatal disk persistence failure; in-memory cache remains active
      });
  }, FLUSH_DEBOUNCE_MS);
  if (typeof flushTimer.unref === 'function') {
    flushTimer.unref();
  }
};

export const getCachedGeocode = async <T>(key: string): Promise<T | null> => {
  ensureLoaded();
  const entry = memStore.get(key);
  if (entry) {
    if (Date.now() - entry.cachedAt >= GEOCODE_CACHE_TTL_MS) {
      memStore.delete(key);
      scheduleFlush();
    } else {
      memStore.delete(key);
      memStore.set(key, entry);
      recordGeocodeCacheHit('memory');
      return entry.value as T;
    }
  }

  if (isDatabaseConfigured()) {
    try {
      const res = await getPool().query(
        'SELECT "value", "expiresAt" FROM "GeocodeCache" WHERE "key" = $1 LIMIT 1',
        [key]
      );
      const row = res.rows[0];
      if (!row) {
        recordGeocodeCacheMiss();
        return null;
      }
      const expiresAtMs = new Date(row.expiresAt as string | Date).getTime();
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
        void getPool().query('DELETE FROM "GeocodeCache" WHERE "key" = $1', [key]).catch(() => undefined);
        recordGeocodeCacheMiss();
        return null;
      }
      const cachedAt = expiresAtMs - GEOCODE_CACHE_TTL_MS;
      if (memStore.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = memStore.keys().next().value;
        if (oldestKey !== undefined) memStore.delete(oldestKey);
      }
      memStore.set(key, { cachedAt, value: row.value });
      recordGeocodeCacheHit('db');
      return row.value as T;
    } catch {
      recordGeocodeCacheMiss();
      return null;
    }
  }

  recordGeocodeCacheMiss();
  return null;
};

export const setCachedGeocode = async <T>(key: string, value: T): Promise<void> => {
  ensureLoaded();
  const now = Date.now();
  if (memStore.has(key)) {
    memStore.delete(key);
  } else if (memStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = memStore.keys().next().value;
    if (oldestKey !== undefined) memStore.delete(oldestKey);
  }
  memStore.set(key, { cachedAt: now, value });

  if (isDatabaseConfigured()) {
    try {
      const expiresAt = new Date(now + GEOCODE_CACHE_TTL_MS);
      await getPool().query(
        `INSERT INTO "GeocodeCache" ("key", "value", "expiresAt", "createdAt", "updatedAt")
         VALUES ($1, $2::jsonb, $3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
         ON CONFLICT ("key") DO UPDATE SET
           "value" = EXCLUDED."value",
           "expiresAt" = EXCLUDED."expiresAt",
           "updatedAt" = CURRENT_TIMESTAMP`,
        [key, JSON.stringify(value), expiresAt]
      );
    } catch {
      // In-memory cache remains active even if DB cache write fails
    }
    return;
  }

  scheduleFlush();
};
