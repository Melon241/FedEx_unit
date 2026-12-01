import { Request, Response } from 'express';
import { getCachedGeocode, setCachedGeocode } from '../utils/geocodeCache';
import { nominatimSearch } from '../utils/nominatim';
import { readBoundedString } from '../utils/validation';

export type ZipBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export type ZipAreaDef = {
  id: string;
  name: string;
  center: { latitude: number; longitude: number };
  bounds: ZipBounds;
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

export const ZIP_AREA_DEFS: ZipAreaDef[] = [
  {
    id: '91364',
    name: 'ZIP 91364',
    center: { latitude: 34.1548, longitude: -118.5948 },
    bounds: { south: 34.138, west: -118.645, north: 34.172, east: -118.568 },
  },
  {
    id: '91365',
    name: 'ZIP 91365',
    center: { latitude: 34.173, longitude: -118.606 },
    bounds: { south: 34.165, west: -118.622, north: 34.182, east: -118.590 },
  },
  {
    id: '91367',
    name: 'ZIP 91367',
    center: { latitude: 34.178, longitude: -118.623 },
    bounds: { south: 34.172, west: -118.655, north: 34.205, east: -118.588 },
  },
  {
    id: '91371',
    name: 'ZIP 91371',
    center: { latitude: 34.181, longitude: -118.571 },
    bounds: { south: 34.172, west: -118.588, north: 34.196, east: -118.560 },
  },
];

const SEEDED_HOUSES: HouseRecord[] = [
  {
    id: 'seed:91364:20929',
    housenumber: '20929',
    street: 'Ventura Boulevard',
    zip: '91364',
    address: '20929 Ventura Boulevard, Woodland Hills, CA 91364',
    latitude: 34.1666776,
    longitude: -118.5891453,
  },
  {
    id: 'seed:91364:21700',
    housenumber: '21700',
    street: 'Ventura Boulevard',
    zip: '91364',
    address: '21700 Ventura Boulevard, Woodland Hills, CA 91364',
    latitude: 34.168479,
    longitude: -118.6008,
  },
  {
    id: 'seed:91364:22120',
    housenumber: '22120',
    street: 'Ventura Boulevard',
    zip: '91364',
    address: '22120 Ventura Boulevard, Woodland Hills, CA 91364',
    latitude: 34.1656,
    longitude: -118.6089,
  },
  {
    id: 'seed:91364:21241',
    housenumber: '21241',
    street: 'Ventura Boulevard',
    zip: '91364',
    address: '21241 Ventura Boulevard, Woodland Hills, CA 91364',
    latitude: 34.1674,
    longitude: -118.5949,
  },
  {
    id: 'seed:91364:4900',
    housenumber: '4900',
    street: 'Llano Drive',
    zip: '91364',
    address: '4900 Llano Drive, Woodland Hills, CA 91364',
    latitude: 34.1562,
    longitude: -118.5945,
  },
  {
    id: 'seed:91365:6100',
    housenumber: '6100',
    street: 'Canoga Avenue',
    zip: '91365',
    address: '6100 Canoga Avenue, Woodland Hills, CA 91365',
    latitude: 34.1795,
    longitude: -118.5975,
  },
  {
    id: 'seed:91365:21600',
    housenumber: '21600',
    street: 'Oxnard Street',
    zip: '91365',
    address: '21600 Oxnard Street, Woodland Hills, CA 91365',
    latitude: 34.1783294,
    longitude: -118.60027,
  },
  {
    id: 'seed:91365:5900',
    housenumber: '5900',
    street: 'Canoga Avenue',
    zip: '91365',
    address: '5900 Canoga Avenue, Woodland Hills, CA 91365',
    latitude: 34.1742,
    longitude: -118.5974,
  },
  {
    id: 'seed:91365:21801',
    housenumber: '21801',
    street: 'Burbank Boulevard',
    zip: '91365',
    address: '21801 Burbank Boulevard, Woodland Hills, CA 91365',
    latitude: 34.1722,
    longitude: -118.6031,
  },
  {
    id: 'seed:91367:21800',
    housenumber: '21800',
    street: 'Oxnard Street',
    zip: '91367',
    address: '21800 Oxnard Street, Woodland Hills, CA 91367',
    latitude: 34.1788256,
    longitude: -118.6028922,
  },
  {
    id: 'seed:91367:21850',
    housenumber: '21850',
    street: 'Oxnard Street',
    zip: '91367',
    address: '21850 Oxnard Street, Woodland Hills, CA 91367',
    latitude: 34.1786969,
    longitude: -118.603642,
  },
  {
    id: 'seed:91367:21550',
    housenumber: '21550',
    street: 'Burbank Boulevard',
    zip: '91367',
    address: '21550 Burbank Boulevard, Woodland Hills, CA 91367',
    latitude: 34.1728,
    longitude: -118.5994,
  },
  {
    id: 'seed:91367:6300',
    housenumber: '6300',
    street: 'Variel Avenue',
    zip: '91367',
    address: '6300 Variel Avenue, Woodland Hills, CA 91367',
    latitude: 34.1849214,
    longitude: -118.5910991,
  },
  {
    id: 'seed:91367:22400',
    housenumber: '22400',
    street: 'Victory Boulevard',
    zip: '91367',
    address: '22400 Victory Boulevard, Woodland Hills, CA 91367',
    latitude: 34.1865,
    longitude: -118.6152,
  },
  {
    id: 'seed:91367:6350',
    housenumber: '6350',
    street: 'Topanga Canyon Boulevard',
    zip: '91367',
    address: '6350 Topanga Canyon Boulevard, Woodland Hills, CA 91367',
    latitude: 34.1862,
    longitude: -118.6059,
  },
  {
    id: 'seed:91371:6201',
    housenumber: '6201',
    street: 'Winnetka Avenue',
    zip: '91371',
    address: '6201 Winnetka Avenue, Woodland Hills, CA 91371',
    latitude: 34.1833973,
    longitude: -118.5797892,
  },
  {
    id: 'seed:91371:20600',
    housenumber: '20600',
    street: 'Victory Boulevard',
    zip: '91371',
    address: '20600 Victory Boulevard, Woodland Hills, CA 91371',
    latitude: 34.1865,
    longitude: -118.5825,
  },
  {
    id: 'seed:91371:6100',
    housenumber: '6100',
    street: 'Winnetka Avenue',
    zip: '91371',
    address: '6100 Winnetka Avenue, Woodland Hills, CA 91371',
    latitude: 34.1808,
    longitude: -118.5712,
  },
  {
    id: 'seed:91371:20400',
    housenumber: '20400',
    street: 'Mason Avenue',
    zip: '91371',
    address: '20400 Mason Avenue, Woodland Hills, CA 91371',
    latitude: 34.1825,
    longitude: -118.5685,
  },
];

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const PHOTON_URL = 'https://photon.komoot.io/api/';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_HOUSES_RETURNED = 400;

const zipCache = new Map<string, { fetchedAt: number; houses: HouseRecord[] }>();
const dynamicDiscoveredHouses = new Map<string, HouseRecord>();

const inBounds = (lat: number, lng: number, b: ZipBounds) =>
  lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;

const inferZip = (lat: number, lng: number, rawPostcode?: unknown): string | null => {
  if (typeof rawPostcode === 'string' && ZIP_AREA_DEFS.some((z) => z.id === rawPostcode.trim())) {
    return rawPostcode.trim();
  }
  const match = ZIP_AREA_DEFS.find((z) => inBounds(lat, lng, z.bounds));
  return match?.id ?? null;
};

type OverpassElement = {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string>;
};

const refreshInFlight = new Map<string, Promise<void>>();

const fetchOverpassHousesForZip = async (area: ZipAreaDef): Promise<HouseRecord[] | null> => {
  const b = area.bounds;
  const query = `[out:json][timeout:6];nwr["addr:housenumber"](${b.south},${b.west},${b.north},${b.east});out center 250;`;

  const tryEndpoint = async (endpoint: string): Promise<HouseRecord[]> => {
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

      const records: HouseRecord[] = [];
      for (const el of data.elements) {
        const lat = el.center?.lat ?? el.lat;
        const lng = el.center?.lon ?? el.lon;
        const housenumber = el.tags?.['addr:housenumber']?.trim();
        if (typeof lat !== 'number' || typeof lng !== 'number' || !housenumber) continue;

        const zip = inferZip(lat, lng, el.tags?.['addr:postcode']);
        if (!zip) continue;

        const street = el.tags?.['addr:street']?.trim() || '';
        const city = el.tags?.['addr:city']?.trim() || 'Woodland Hills';
        const address = [housenumber, street].filter(Boolean).join(' ') + `, ${city}, CA ${zip}`;
        records.push({
          id: `osm:${el.type ?? 'n'}:${el.id ?? `${lat},${lng}`}`,
          housenumber,
          street,
          zip,
          address,
          latitude: lat,
          longitude: lng,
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
  };
};

const fetchPhotonHousesInZips = async (query: string): Promise<HouseRecord[]> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const params = new URLSearchParams({
      q: `${query} Woodland Hills`,
      bbox: '-118.655,34.138,-118.560,34.205',
      limit: '15',
      lang: 'en',
    });
    const res = await fetch(`${PHOTON_URL}?${params.toString()}`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'GPS-Unit-Finder/1.0' },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { features?: PhotonFeature[] };
    const out: HouseRecord[] = [];
    for (const f of data.features ?? []) {
      const coords = f.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const [lng, lat] = coords;
      const p = f.properties ?? {};
      const housenumber = p.housenumber?.trim();
      if (!housenumber) continue;
      const zip = inferZip(lat, lng, p.postcode);
      if (!zip) continue;
      const street = p.street?.trim() || '';
      const city = p.city?.trim() || 'Woodland Hills';
      const address = [housenumber, street].filter(Boolean).join(' ') + `, ${city}, CA ${zip}`;
      const record: HouseRecord = {
        id: `photon:${p.osm_type ?? 'p'}:${p.osm_id ?? `${lat},${lng}`}`,
        housenumber,
        street,
        zip,
        address,
        latitude: lat,
        longitude: lng,
      };
      dynamicDiscoveredHouses.set(record.id, record);
      out.push(record);
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
};

const warmZipCacheInBackground = (area: ZipAreaDef) => {
  if (refreshInFlight.has(area.id)) return;
  const task = fetchOverpassHousesForZip(area)
    .then((live) => {
      if (!live || live.length === 0) return;
      const seeds = SEEDED_HOUSES.filter((h) => h.zip === area.id);
      const byKey = new Map<string, HouseRecord>();
      for (const h of [...seeds, ...live]) {
        const key = `${h.zip}:${h.housenumber}:${h.street.toLowerCase()}`;
        if (!byKey.has(key)) byKey.set(key, h);
      }
      zipCache.set(area.id, { fetchedAt: Date.now(), houses: Array.from(byKey.values()) });
    })
    .finally(() => {
      refreshInFlight.delete(area.id);
    });
  refreshInFlight.set(area.id, task);
};

const getHousesForArea = (area: ZipAreaDef): HouseRecord[] => {
  const cached = zipCache.get(area.id);
  const seeds = SEEDED_HOUSES.filter((h) => h.zip === area.id);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.houses;
  }
  warmZipCacheInBackground(area);
  return cached?.houses ?? seeds;
};

const matchesHouseQuery = (h: HouseRecord, query: string): boolean => {
  const tokens = query.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${h.housenumber} ${h.street} ${h.zip} ${h.address}`.toLowerCase();
  return tokens.every((token) => haystack.includes(token));
};

const fetchNominatimHousesInZips = async (query: string): Promise<HouseRecord[]> => {
  const items = await nominatimSearch(`${query} Woodland Hills`, {
    viewbox: '-118.655,34.205,-118.560,34.138',
    bounded: true,
    limit: 15,
  });
  if (!items) return [];

  const out: HouseRecord[] = [];
  for (const item of items) {
    if (!item.housenumber) continue;
    const zip = inferZip(item.latitude, item.longitude, item.zip);
    if (!zip) continue;
    const city = item.city || 'Woodland Hills';
    const address =
      [item.housenumber, item.street].filter(Boolean).join(' ') + `, ${city}, CA ${zip}`;
    const record: HouseRecord = {
      id: item.id,
      housenumber: item.housenumber,
      street: item.street,
      zip,
      address,
      latitude: item.latitude,
      longitude: item.longitude,
    };
    dynamicDiscoveredHouses.set(record.id, record);
    out.push(record);
  }
  return out;
};

export const listHouses = async (req: Request, res: Response) => {
  const areaIdResult = readBoundedString(req.query.areaId, 40);
  const queryResult = readBoundedString(req.query.query, 120);
  if (!areaIdResult.ok || !queryResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameters' });
  }

  const areaId = areaIdResult.value ?? undefined;
  const query = (queryResult.value ?? '').trim().toLowerCase();

  const targetAreas = areaId
    ? ZIP_AREA_DEFS.filter((a) => a.id === areaId)
    : ZIP_AREA_DEFS;

  if (areaId && targetAreas.length === 0) {
    return res.status(400).json({ error: 'Unknown ZIP area' });
  }

  const combined = new Map<string, HouseRecord>();
  for (const area of targetAreas) {
    for (const h of getHousesForArea(area)) combined.set(h.id, h);
  }
  for (const h of dynamicDiscoveredHouses.values()) {
    if (!areaId || h.zip === areaId) combined.set(h.id, h);
  }

  let houses = Array.from(combined.values());

  if (query) {
    houses = houses.filter((h) => matchesHouseQuery(h, query));

    if (houses.length < 5 && query.length >= 2) {
      const cacheKey = `houses:${areaId ?? 'all'}:${query}`;
      const cachedMatches = getCachedGeocode<HouseRecord[]>(cacheKey);

      let remoteMatches: HouseRecord[];
      if (cachedMatches) {
        remoteMatches = cachedMatches;
      } else {
        const nomMatches = await fetchNominatimHousesInZips(queryResult.value ?? '');
        const scopedNom = nomMatches.filter((m) => !areaId || m.zip === areaId);
        const exactNom = scopedNom.filter((m) => matchesHouseQuery(m, query));

        if (exactNom.length > 0) {
          remoteMatches = exactNom;
        } else {
          const photonMatches = await fetchPhotonHousesInZips(queryResult.value ?? '');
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
          setCachedGeocode(cacheKey, remoteMatches);
        }
      }

      for (const match of remoteMatches) {
        dynamicDiscoveredHouses.set(match.id, match);
        if (!combined.has(match.id)) {
          combined.set(match.id, match);
        }
        if (!houses.some((existing) => existing.id === match.id)) {
          houses.push(match);
        }
      }
    }
  }

  return res.status(200).json({
    areas: ZIP_AREA_DEFS,
    houses: houses.slice(0, MAX_HOUSES_RETURNED),
  });
};
