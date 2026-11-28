import { apiFetch } from './client';

export type GeocodeResult = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
};

type GeocodeResponse = { results?: GeocodeResult[] };

export const geocodeQuery = async (query: string): Promise<GeocodeResult[]> => {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const res = await apiFetch(`/api/geocode?query=${encodeURIComponent(trimmed)}`);
  if (!res.ok) throw new Error('Address lookup failed.');

  const data = (await res.json()) as GeocodeResponse;
  return Array.isArray(data.results) ? data.results : [];
};
