import fs from 'fs';
import path from 'path';

export const GEOCODE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MAX_CACHE_ENTRIES = 5000;
const CACHE_DIR = path.resolve(process.cwd(), '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'geocode-cache.json');
const FLUSH_DEBOUNCE_MS = 800;

type CacheEntry = {
  cachedAt: number;
  value: unknown;
};

const store = new Map<string, CacheEntry>();
let loaded = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let writeChain: Promise<void> = Promise.resolve();

const ensureLoaded = () => {
  if (loaded) return;
  loaded = true;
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
        store.set(key, entry);
      }
    }
  } catch {
    // Ignore corrupt or unreadable cache file and start clean
  }
};

const scheduleFlush = () => {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    writeChain = writeChain
      .then(async () => {
        await fs.promises.mkdir(CACHE_DIR, { recursive: true });
        const now = Date.now();
        const serialized: Record<string, CacheEntry> = {};
        for (const [key, entry] of store.entries()) {
          if (now - entry.cachedAt < GEOCODE_CACHE_TTL_MS) {
            serialized[key] = entry;
          } else {
            store.delete(key);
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

export const getCachedGeocode = <T>(key: string): T | null => {
  ensureLoaded();
  const entry = store.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt >= GEOCODE_CACHE_TTL_MS) {
    store.delete(key);
    scheduleFlush();
    return null;
  }
  // Refresh insertion order for LRU eviction
  store.delete(key);
  store.set(key, entry);
  return entry.value as T;
};

export const setCachedGeocode = <T>(key: string, value: T): void => {
  ensureLoaded();
  if (store.has(key)) {
    store.delete(key);
  } else if (store.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (oldestKey !== undefined) store.delete(oldestKey);
  }
  store.set(key, { cachedAt: Date.now(), value });
  scheduleFlush();
};
