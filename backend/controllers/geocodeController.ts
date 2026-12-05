import { Request, Response } from 'express';
import { getCachedGeocode, setCachedGeocode } from '../utils/geocodeCache';
import { recordPhotonMetric } from '../utils/geoMetrics';
import { nominatimReverse, nominatimSearch } from '../utils/nominatim';
import { parseDecimal, readBoundedString } from '../utils/validation';

type PhotonProperties = {
  name?: string;
  street?: string;
  housenumber?: string;
  city?: string;
  town?: string;
  village?: string;
  district?: string;
  region?: string;
  state?: string;
  country?: string;
  postcode?: string;
  osm_id?: number;
  osm_type?: string;
};

type PhotonFeature = {
  geometry?: { coordinates?: unknown };
  properties?: PhotonProperties;
};

type PhotonResponse = { features?: PhotonFeature[] };

export type GeocodeResult = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
};

type ReverseCacheValue = {
  name: string;
  address: string;
};

const PHOTON_URL = 'https://photon.komoot.io/api/';
const PHOTON_REVERSE_URL = 'https://photon.komoot.io/reverse';
const PHOTON_TIMEOUT_MS = 5000;
const RESULT_LIMIT = 6;

const asText = (value: unknown): string =>
  typeof value === 'string' && value.trim() ? value.trim() : '';

const buildPhotonResult = (feature: PhotonFeature): GeocodeResult | null => {
  const coords = feature.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;

  const longitude = parseDecimal(coords[0]);
  const latitude = parseDecimal(coords[1]);
  if (latitude == null || longitude == null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

  const props = feature.properties ?? {};
  const house = [asText(props.housenumber), asText(props.street)].filter(Boolean).join(' ');
  const city = asText(props.city) || asText(props.town) || asText(props.village);
  const address = Array.from(
    new Set(
      [
        asText(props.name),
        house,
        city,
        asText(props.district),
        asText(props.region) || asText(props.state),
        asText(props.postcode),
        asText(props.country),
      ].filter(Boolean)
    )
  ).join(', ');

  const name = asText(props.name) || house || city || asText(props.postcode) || 'Selected place';
  const id = `${props.osm_type ?? 'place'}:${props.osm_id ?? `${longitude},${latitude}`}`;

  return { id, name, address, latitude, longitude };
};

const fallbackPhotonSearch = async (
  query: string,
  latitude: number | null,
  longitude: number | null
): Promise<GeocodeResult[] | null> => {
  const params = new URLSearchParams({
    q: query,
    limit: String(RESULT_LIMIT),
    lang: 'en',
  });
  if (latitude != null && longitude != null) {
    params.set('lat', String(latitude));
    params.set('lon', String(longitude));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHOTON_TIMEOUT_MS);
  const start = Date.now();
  try {
    const response = await fetch(`${PHOTON_URL}?${params.toString()}`, {
      signal: controller.signal,
      headers: { 'user-agent': 'GPS-Unit-Finder/1.0' },
    });
    const latencyMs = Date.now() - start;
    if (!response.ok) {
      recordPhotonMetric('search', false, latencyMs, response.status, `HTTP ${response.status}`);
      return null;
    }
    const data = (await response.json()) as PhotonResponse;
    recordPhotonMetric('search', true, latencyMs, response.status);
    return Array.isArray(data.features)
      ? data.features
          .map(buildPhotonResult)
          .filter((result): result is GeocodeResult => result != null)
          .slice(0, RESULT_LIMIT)
      : [];
  } catch (err) {
    recordPhotonMetric(
      'search',
      false,
      Date.now() - start,
      null,
      err instanceof Error ? err.message : 'Network error'
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const fallbackPhotonReverse = async (
  latitude: number,
  longitude: number
): Promise<ReverseCacheValue | null> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHOTON_TIMEOUT_MS);
  const start = Date.now();
  try {
    const response = await fetch(
      `${PHOTON_REVERSE_URL}?lat=${latitude}&lon=${longitude}&lang=en`,
      {
        signal: controller.signal,
        headers: { 'user-agent': 'GPS-Unit-Finder/1.0' },
      }
    );
    const latencyMs = Date.now() - start;
    if (!response.ok) {
      recordPhotonMetric('reverse', false, latencyMs, response.status, `HTTP ${response.status}`);
      return null;
    }
    const data = (await response.json()) as PhotonResponse;
    recordPhotonMetric('reverse', true, latencyMs, response.status);
    const props = data.features?.[0]?.properties;
    if (!props) return { name: '', address: '' };

    const street = [asText(props.housenumber), asText(props.street)].filter(Boolean).join(' ');
    const city = asText(props.city) || asText(props.town) || asText(props.village);
    const address = Array.from(
      new Set([asText(props.name), street, city, asText(props.state), asText(props.postcode)].filter(Boolean))
    ).join(', ');

    return {
      name: asText(props.name) || street || city || 'Pinned location',
      address,
    };
  } catch (err) {
    recordPhotonMetric(
      'reverse',
      false,
      Date.now() - start,
      null,
      err instanceof Error ? err.message : 'Network error'
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
};

export const geocodeLocation = async (req: Request, res: Response): Promise<void> => {
  const queryResult = readBoundedString(req.query.query, 120);
  if (!queryResult.ok || !queryResult.value) {
    res.status(400).json({ error: 'Invalid query parameter' });
    return;
  }

  const rawLat = parseDecimal(req.query.latitude);
  const rawLon = parseDecimal(req.query.longitude);
  const hasValidCoords =
    rawLat != null &&
    rawLon != null &&
    rawLat >= -90 &&
    rawLat <= 90 &&
    rawLon >= -180 &&
    rawLon <= 180;
  const latitude = hasValidCoords ? rawLat : null;
  const longitude = hasValidCoords ? rawLon : null;

  const normalized = queryResult.value.trim().toLowerCase();
  const cacheKey = hasValidCoords
    ? `search:${normalized}:${latitude!.toFixed(2)},${longitude!.toFixed(2)}`
    : `search:${normalized}`;

  const cached = await getCachedGeocode<GeocodeResult[]>(cacheKey);
  if (cached) {
    res.status(200).json({ results: cached, cached: true });
    return;
  }

  const nominatimItems = await nominatimSearch(queryResult.value, {
    latitude,
    longitude,
    limit: RESULT_LIMIT,
  });

  if (nominatimItems && nominatimItems.length > 0) {
    const results: GeocodeResult[] = nominatimItems.slice(0, RESULT_LIMIT).map((item) => ({
      id: item.id,
      name: item.name,
      address: item.address,
      latitude: item.latitude,
      longitude: item.longitude,
    }));
    await setCachedGeocode(cacheKey, results);
    res.status(200).json({ results, cached: false });
    return;
  }

  const photonResults = await fallbackPhotonSearch(queryResult.value, latitude, longitude);
  if (photonResults !== null) {
    if (photonResults.length > 0 || nominatimItems !== null) {
      await setCachedGeocode(cacheKey, photonResults);
    }
    res.status(200).json({ results: photonResults, cached: false });
    return;
  }

  if (nominatimItems !== null) {
    await setCachedGeocode(cacheKey, []);
    res.status(200).json({ results: [], cached: false });
    return;
  }

  res.status(502).json({ error: 'Geocoding service unavailable' });
};

export const reverseGeocodeLocation = async (req: Request, res: Response): Promise<void> => {
  const latitude = parseDecimal(req.query.latitude);
  const longitude = parseDecimal(req.query.longitude);

  if (
    latitude == null ||
    longitude == null ||
    latitude < -90 ||
    latitude > 90 ||
    longitude < -180 ||
    longitude > 180
  ) {
    res.status(400).json({ error: 'Valid latitude and longitude are required' });
    return;
  }

  const cacheKey = `reverse:${latitude.toFixed(5)},${longitude.toFixed(5)}`;
  const cached = await getCachedGeocode<ReverseCacheValue>(cacheKey);
  if (cached) {
    res.status(200).json({
      address: cached.address,
      name: cached.name,
      latitude,
      longitude,
      cached: true,
    });
    return;
  }

  const nominatimResult = await nominatimReverse(latitude, longitude);
  if (nominatimResult && nominatimResult.address) {
    const value: ReverseCacheValue = {
      name: nominatimResult.name,
      address: nominatimResult.address,
    };
    await setCachedGeocode(cacheKey, value);
    res.status(200).json({
      address: value.address,
      name: value.name,
      latitude: nominatimResult.latitude,
      longitude: nominatimResult.longitude,
      cached: false,
    });
    return;
  }

  const photonResult = await fallbackPhotonReverse(latitude, longitude);
  if (photonResult !== null) {
    if (photonResult.address) {
      await setCachedGeocode(cacheKey, photonResult);
    }
    res.status(200).json({
      address: photonResult.address,
      name: photonResult.name,
      latitude,
      longitude,
      cached: false,
    });
    return;
  }

  res.status(502).json({ error: 'Reverse geocoding service unavailable' });
};
