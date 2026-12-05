import { recordNominatimMetric } from './geoMetrics';
import { parseDecimal } from './validation';

export type NominatimAddress = {
  house_number?: string;
  road?: string;
  neighbourhood?: string;
  suburb?: string;
  city?: string;
  town?: string;
  village?: string;
  municipality?: string;
  county?: string;
  state?: string;
  postcode?: string;
  country?: string;
  amenity?: string;
  shop?: string;
  building?: string;
};

type NominatimPlace = {
  place_id?: number;
  osm_type?: string;
  osm_id?: number;
  lat?: string;
  lon?: string;
  name?: string;
  display_name?: string;
  boundingbox?: [string, string, string, string];
  address?: NominatimAddress;
  error?: string;
};

export type NominatimSearchItem = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  housenumber: string;
  street: string;
  zip: string;
  city: string;
  state: string;
  country: string;
  boundingbox?: { south: number; west: number; north: number; east: number };
};

export type NominatimReverseItem = {
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  housenumber: string;
  street: string;
  zip: string;
  city: string;
};

const NOMINATIM_BASE_URL = 'https://nominatim.openstreetmap.org';
const NOMINATIM_TIMEOUT_MS = 5000;
const MIN_REQUEST_INTERVAL_MS = 1050;

const asText = (value: unknown): string =>
  typeof value === 'string' && value.trim() ? value.trim() : '';

let nominatimQueue: Promise<void> = Promise.resolve();
let lastRequestAt = 0;

const scheduleNominatimFetch = async (url: string): Promise<Response> => {
  const run = async (): Promise<Response> => {
    const elapsed = Date.now() - lastRequestAt;
    if (elapsed < MIN_REQUEST_INTERVAL_MS) {
      await new Promise((resolve) => setTimeout(resolve, MIN_REQUEST_INTERVAL_MS - elapsed));
    }
    lastRequestAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NOMINATIM_TIMEOUT_MS);
    try {
      return await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'GPS-Unit-Finder/1.0 (https://nominatim.openstreetmap.org)',
          Accept: 'application/json',
          'Accept-Language': 'en',
        },
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const ticket = nominatimQueue.then(run, run);
  nominatimQueue = ticket.then(
    () => undefined,
    () => undefined
  );
  return ticket;
};

const parsePlace = (place: NominatimPlace): NominatimSearchItem | null => {
  const latitude = parseDecimal(place.lat);
  const longitude = parseDecimal(place.lon);
  if (latitude == null || longitude == null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

  const addr = place.address ?? {};
  const housenumber = asText(addr.house_number);
  const street = asText(addr.road);
  const city =
    asText(addr.city) ||
    asText(addr.town) ||
    asText(addr.village) ||
    asText(addr.municipality) ||
    asText(addr.suburb);
  const zip = asText(addr.postcode);
  const houseStreet = [housenumber, street].filter(Boolean).join(' ');

  const rawName = asText(place.name);
  const name =
    rawName ||
    houseStreet ||
    city ||
    zip ||
    asText(place.display_name).split(',')[0]?.trim() ||
    'Selected place';

  const compactParts = Array.from(
    new Set(
      [
        rawName && rawName !== houseStreet ? rawName : '',
        houseStreet,
        city,
        asText(addr.state),
        zip,
        asText(addr.country),
      ].filter(Boolean)
    )
  );
  const address = asText(place.display_name) || compactParts.join(', ');
  const id = `nominatim:${asText(place.osm_type) || 'place'}:${
    place.osm_id ?? place.place_id ?? `${longitude},${latitude}`
  }`;

  let boundingbox: { south: number; west: number; north: number; east: number } | undefined;
  if (Array.isArray(place.boundingbox) && place.boundingbox.length === 4) {
    const south = parseDecimal(place.boundingbox[0]);
    const north = parseDecimal(place.boundingbox[1]);
    const west = parseDecimal(place.boundingbox[2]);
    const east = parseDecimal(place.boundingbox[3]);
    if (
      south != null &&
      north != null &&
      west != null &&
      east != null &&
      south < north &&
      west < east
    ) {
      boundingbox = { south, west, north, east };
    }
  }

  return {
    id,
    name,
    address,
    latitude,
    longitude,
    housenumber,
    street,
    zip,
    city,
    state: asText(addr.state),
    country: asText(addr.country).toUpperCase() || 'US',
    boundingbox,
  };
};

export const nominatimSearch = async (
  query: string,
  options?: {
    latitude?: number | null;
    longitude?: number | null;
    limit?: number;
    viewbox?: string;
    bounded?: boolean;
  }
): Promise<NominatimSearchItem[] | null> => {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const params = new URLSearchParams({
    q: trimmed,
    format: 'jsonv2',
    addressdetails: '1',
    limit: String(options?.limit ?? 6),
    'accept-language': 'en',
  });

  if (options?.viewbox) {
    params.set('viewbox', options.viewbox);
    if (options.bounded) params.set('bounded', '1');
  } else if (options?.latitude != null && options?.longitude != null) {
    const delta = 0.35;
    const west = Math.max(-180, options.longitude - delta).toFixed(4);
    const east = Math.min(180, options.longitude + delta).toFixed(4);
    const south = Math.max(-90, options.latitude - delta).toFixed(4);
    const north = Math.min(90, options.latitude + delta).toFixed(4);
    params.set('viewbox', `${west},${north},${east},${south}`);
  }

  const start = Date.now();
  try {
    const res = await scheduleNominatimFetch(`${NOMINATIM_BASE_URL}/search?${params.toString()}`);
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      recordNominatimMetric('search', false, latencyMs, res.status, `HTTP ${res.status}`);
      return null;
    }
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) {
      recordNominatimMetric('search', false, latencyMs, res.status, 'Invalid response shape');
      return null;
    }
    recordNominatimMetric('search', true, latencyMs, res.status);
    return data
      .map((item) => parsePlace(item as NominatimPlace))
      .filter((item): item is NominatimSearchItem => item != null);
  } catch (err) {
    recordNominatimMetric(
      'search',
      false,
      Date.now() - start,
      null,
      err instanceof Error ? err.message : 'Network error'
    );
    return null;
  }
};

export const nominatimReverse = async (
  latitude: number,
  longitude: number
): Promise<NominatimReverseItem | null> => {
  const params = new URLSearchParams({
    lat: String(latitude),
    lon: String(longitude),
    format: 'jsonv2',
    addressdetails: '1',
    zoom: '18',
    'accept-language': 'en',
  });

  const start = Date.now();
  try {
    const res = await scheduleNominatimFetch(`${NOMINATIM_BASE_URL}/reverse?${params.toString()}`);
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      recordNominatimMetric('reverse', false, latencyMs, res.status, `HTTP ${res.status}`);
      return null;
    }
    const data = (await res.json()) as NominatimPlace;
    if (!data || data.error) {
      recordNominatimMetric('reverse', !data?.error, latencyMs, res.status, data?.error);
      return null;
    }
    recordNominatimMetric('reverse', true, latencyMs, res.status);

    const addr = data.address ?? {};
    const housenumber = asText(addr.house_number);
    const street = asText(addr.road);
    const city =
      asText(addr.city) ||
      asText(addr.town) ||
      asText(addr.village) ||
      asText(addr.municipality) ||
      asText(addr.suburb);
    const state = asText(addr.state);
    const zip = asText(addr.postcode);
    const houseStreet = [housenumber, street].filter(Boolean).join(' ');
    const placeName = asText(data.name);

    const conciseParts = Array.from(
      new Set(
        [
          placeName && placeName !== houseStreet ? placeName : '',
          houseStreet,
          city,
          state,
          zip,
        ].filter(Boolean)
      )
    );
    const address = conciseParts.join(', ') || asText(data.display_name);
    if (!address) return null;

    return {
      name: placeName || houseStreet || city || 'Pinned location',
      address,
      latitude: parseDecimal(data.lat) ?? latitude,
      longitude: parseDecimal(data.lon) ?? longitude,
      housenumber,
      street,
      zip,
      city,
    };
  } catch (err) {
    recordNominatimMetric(
      'reverse',
      false,
      Date.now() - start,
      null,
      err instanceof Error ? err.message : 'Network error'
    );
    return null;
  }
};
