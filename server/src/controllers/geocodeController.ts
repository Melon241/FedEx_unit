import { Request, Response } from 'express';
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

const PHOTON_URL = 'https://photon.komoot.io/api/';
const PHOTON_TIMEOUT_MS = 5000;
const RESULT_LIMIT = 6;

const asText = (value: unknown): string =>
  typeof value === 'string' && value.trim() ? value.trim() : '';

const buildResult = (feature: PhotonFeature): GeocodeResult | null => {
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

export const geocodeLocation = async (req: Request, res: Response): Promise<void> => {
  const queryResult = readBoundedString(req.query.query, 120);
  if (!queryResult.ok || !queryResult.value) {
    res.status(400).json({ error: 'Invalid query parameter' });
    return;
  }

  const latitude = parseDecimal(req.query.latitude);
  const longitude = parseDecimal(req.query.longitude);
  const params = new URLSearchParams({
    q: queryResult.value,
    limit: String(RESULT_LIMIT),
    lang: 'en',
  });
  if (latitude != null && longitude != null) {
    params.set('lat', String(latitude));
    params.set('lon', String(longitude));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PHOTON_TIMEOUT_MS);
  try {
    const response = await fetch(`${PHOTON_URL}?${params.toString()}`, {
      signal: controller.signal,
      headers: { 'user-agent': 'GPS-App/1.0 (OSM geocoding)' },
    });
    if (!response.ok) {
      res.status(502).json({ error: 'Geocoding service unavailable' });
      return;
    }

    const data = (await response.json()) as PhotonResponse;
    const results = Array.isArray(data.features)
      ? data.features
          .map(buildResult)
          .filter((result): result is GeocodeResult => result != null)
          .slice(0, RESULT_LIMIT)
      : [];

    res.status(200).json({ results });
  } catch {
    res.status(504).json({ error: 'Geocoding service timed out' });
  } finally {
    clearTimeout(timer);
  }
};
