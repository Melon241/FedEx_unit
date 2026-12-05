import { logWarn } from './logger';

type UpstreamCounter = {
  requests: number;
  successes: number;
  failures: number;
  totalLatencyMs: number;
  lastLatencyMs: number | null;
  lastStatusCode: number | null;
  lastErrorAt: string | null;
  lastError: string | null;
};

const createUpstreamCounter = (): UpstreamCounter => ({
  requests: 0,
  successes: 0,
  failures: 0,
  totalLatencyMs: 0,
  lastLatencyMs: null,
  lastStatusCode: null,
  lastErrorAt: null,
  lastError: null,
});

const summarizeCounter = (c: UpstreamCounter) => ({
  requests: c.requests,
  successes: c.successes,
  failures: c.failures,
  failureRate: c.requests > 0 ? Number((c.failures / c.requests).toFixed(4)) : 0,
  avgLatencyMs: c.requests > 0 ? Number((c.totalLatencyMs / c.requests).toFixed(1)) : null,
  lastLatencyMs: c.lastLatencyMs,
  lastStatusCode: c.lastStatusCode,
  lastErrorAt: c.lastErrorAt,
  lastError: c.lastError,
});

const OPENFREEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/bright';
const OPENFREEMAP_CHECK_TTL_MS = 60_000;
const OPENFREEMAP_TIMEOUT_MS = 3500;

const state = {
  startedAt: new Date().toISOString(),
  nominatim: {
    search: createUpstreamCounter(),
    reverse: createUpstreamCounter(),
  },
  photon: {
    search: createUpstreamCounter(),
    reverse: createUpstreamCounter(),
    parking: createUpstreamCounter(),
  },
  overpass: {
    ...createUpstreamCounter(),
    mirrors: {} as Record<string, { requests: number; successes: number; failures: number }>,
  },
  cache: {
    geocode: {
      memoryHits: 0,
      dbHits: 0,
      misses: 0,
    },
    parking: {
      hits: 0,
      misses: 0,
    },
  },
  openFreeMap: {
    styleUrl: OPENFREEMAP_STYLE_URL,
    checksTotal: 0,
    checksFailed: 0,
    available: null as boolean | null,
    lastCheckedAt: null as string | null,
    lastCheckedMs: 0,
    lastStatusCode: null as number | null,
    lastLatencyMs: null as number | null,
    lastError: null as string | null,
    clientReportsTotal: 0,
    clientErrorsTotal: 0,
    lastClientErrorAt: null as string | null,
  },
};

let inFlightOpenFreeMapProbe: Promise<ReturnType<typeof getOpenFreeMapSummary>> | null = null;

const updateCounter = (
  counter: UpstreamCounter,
  ok: boolean,
  latencyMs: number,
  statusCode?: number | null,
  errorMessage?: string
) => {
  counter.requests += 1;
  counter.totalLatencyMs += latencyMs;
  counter.lastLatencyMs = Math.round(latencyMs);
  counter.lastStatusCode = statusCode ?? null;
  if (ok) {
    counter.successes += 1;
  } else {
    counter.failures += 1;
    counter.lastErrorAt = new Date().toISOString();
    counter.lastError = errorMessage ?? `HTTP ${statusCode ?? 'error'}`;
  }
};

export const recordNominatimMetric = (
  operation: 'search' | 'reverse',
  ok: boolean,
  latencyMs: number,
  statusCode?: number | null,
  errorMessage?: string
): void => {
  updateCounter(state.nominatim[operation], ok, latencyMs, statusCode, errorMessage);
  if (!ok) {
    logWarn('geo_upstream_failure', {
      provider: 'nominatim',
      operation,
      statusCode: statusCode ?? null,
      latencyMs: Math.round(latencyMs),
      error: errorMessage ?? 'Nominatim request failed',
    });
  }
};

export const recordPhotonMetric = (
  operation: 'search' | 'reverse' | 'parking',
  ok: boolean,
  latencyMs: number,
  statusCode?: number | null,
  errorMessage?: string
): void => {
  updateCounter(state.photon[operation], ok, latencyMs, statusCode, errorMessage);
  if (!ok) {
    logWarn('geo_upstream_failure', {
      provider: 'photon',
      operation,
      statusCode: statusCode ?? null,
      latencyMs: Math.round(latencyMs),
      error: errorMessage ?? 'Photon request failed',
    });
  }
};

export const recordOverpassRequestMetric = (
  ok: boolean,
  latencyMs: number,
  errorMessage?: string
): void => {
  updateCounter(state.overpass, ok, latencyMs, ok ? 200 : null, errorMessage);
  if (!ok) {
    logWarn('geo_upstream_failure', {
      provider: 'overpass',
      operation: 'parking',
      latencyMs: Math.round(latencyMs),
      error: errorMessage ?? 'All Overpass mirrors failed',
    });
  }
};

export const recordOverpassMirrorAttempt = (endpoint: string, ok: boolean): void => {
  let host = endpoint;
  try {
    host = new URL(endpoint).hostname;
  } catch {
    // keep raw endpoint
  }
  if (!state.overpass.mirrors[host]) {
    state.overpass.mirrors[host] = { requests: 0, successes: 0, failures: 0 };
  }
  state.overpass.mirrors[host].requests += 1;
  if (ok) {
    state.overpass.mirrors[host].successes += 1;
  } else {
    state.overpass.mirrors[host].failures += 1;
  }
};

export const recordGeocodeCacheHit = (tier: 'memory' | 'db'): void => {
  if (tier === 'memory') state.cache.geocode.memoryHits += 1;
  else state.cache.geocode.dbHits += 1;
};

export const recordGeocodeCacheMiss = (): void => {
  state.cache.geocode.misses += 1;
};

export const recordParkingCacheHit = (): void => {
  state.cache.parking.hits += 1;
};

export const recordParkingCacheMiss = (): void => {
  state.cache.parking.misses += 1;
};

export const recordOpenFreeMapClientReport = (ok: boolean, detail?: string): void => {
  state.openFreeMap.clientReportsTotal += 1;
  if (!ok) {
    state.openFreeMap.clientErrorsTotal += 1;
    state.openFreeMap.lastClientErrorAt = new Date().toISOString();
    logWarn('openfreemap_client_tile_error', { detail: detail ?? 'Tile/style load error' });
  }
};

const getOpenFreeMapSummary = () => {
  const ofm = state.openFreeMap;
  const successes = ofm.checksTotal - ofm.checksFailed;
  return {
    styleUrl: ofm.styleUrl,
    available: ofm.available,
    checksTotal: ofm.checksTotal,
    checksFailed: ofm.checksFailed,
    availabilityRate:
      ofm.checksTotal > 0 ? Number((successes / ofm.checksTotal).toFixed(4)) : null,
    lastCheckedAt: ofm.lastCheckedAt,
    lastStatusCode: ofm.lastStatusCode,
    lastLatencyMs: ofm.lastLatencyMs,
    lastError: ofm.lastError,
    clientReportsTotal: ofm.clientReportsTotal,
    clientErrorsTotal: ofm.clientErrorsTotal,
    lastClientErrorAt: ofm.lastClientErrorAt,
  };
};

export const checkOpenFreeMapAvailability = async (force = false) => {
  const now = Date.now();
  if (
    !force &&
    state.openFreeMap.lastCheckedMs > 0 &&
    now - state.openFreeMap.lastCheckedMs < OPENFREEMAP_CHECK_TTL_MS
  ) {
    return getOpenFreeMapSummary();
  }

  if (inFlightOpenFreeMapProbe) {
    return inFlightOpenFreeMapProbe;
  }

  inFlightOpenFreeMapProbe = (async () => {
    const start = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), OPENFREEMAP_TIMEOUT_MS);
    try {
      let res = await fetch(OPENFREEMAP_STYLE_URL, {
        method: 'HEAD',
        signal: controller.signal,
        headers: { 'User-Agent': 'GPS-Unit-Finder/1.0' },
      });
      if (res.status === 405) {
        res = await fetch(OPENFREEMAP_STYLE_URL, {
          method: 'GET',
          signal: controller.signal,
          headers: { 'User-Agent': 'GPS-Unit-Finder/1.0' },
        });
      }
      const latencyMs = Date.now() - start;
      state.openFreeMap.checksTotal += 1;
      state.openFreeMap.lastCheckedMs = Date.now();
      state.openFreeMap.lastCheckedAt = new Date().toISOString();
      state.openFreeMap.lastStatusCode = res.status;
      state.openFreeMap.lastLatencyMs = latencyMs;
      if (res.ok) {
        state.openFreeMap.available = true;
        state.openFreeMap.lastError = null;
      } else {
        state.openFreeMap.checksFailed += 1;
        state.openFreeMap.available = false;
        state.openFreeMap.lastError = `HTTP ${res.status}`;
        logWarn('openfreemap_unavailable', { statusCode: res.status, latencyMs });
      }
    } catch (error) {
      const latencyMs = Date.now() - start;
      const message = error instanceof Error ? error.message : 'Probe failed';
      state.openFreeMap.checksTotal += 1;
      state.openFreeMap.checksFailed += 1;
      state.openFreeMap.lastCheckedMs = Date.now();
      state.openFreeMap.lastCheckedAt = new Date().toISOString();
      state.openFreeMap.lastStatusCode = null;
      state.openFreeMap.lastLatencyMs = latencyMs;
      state.openFreeMap.available = false;
      state.openFreeMap.lastError = message;
      logWarn('openfreemap_unavailable', { error: message, latencyMs });
    } finally {
      clearTimeout(timer);
    }

    return getOpenFreeMapSummary();
  })().finally(() => {
    inFlightOpenFreeMapProbe = null;
  });

  return inFlightOpenFreeMapProbe;
};

export const getGeoMetricsSnapshot = () => {
  const geoHits = state.cache.geocode.memoryHits + state.cache.geocode.dbHits;
  const geoTotal = geoHits + state.cache.geocode.misses;
  const parkTotal = state.cache.parking.hits + state.cache.parking.misses;

  return {
    startedAt: state.startedAt,
    nominatim: {
      search: summarizeCounter(state.nominatim.search),
      reverse: summarizeCounter(state.nominatim.reverse),
    },
    photon: {
      search: summarizeCounter(state.photon.search),
      reverse: summarizeCounter(state.photon.reverse),
      parking: summarizeCounter(state.photon.parking),
    },
    overpass: {
      ...summarizeCounter(state.overpass),
      mirrors: state.overpass.mirrors,
    },
    cache: {
      geocode: {
        ...state.cache.geocode,
        totalHits: geoHits,
        hitRatio: geoTotal > 0 ? Number((geoHits / geoTotal).toFixed(4)) : null,
      },
      parking: {
        ...state.cache.parking,
        hitRatio: parkTotal > 0 ? Number((state.cache.parking.hits / parkTotal).toFixed(4)) : null,
      },
    },
    openFreeMap: getOpenFreeMapSummary(),
  };
};
