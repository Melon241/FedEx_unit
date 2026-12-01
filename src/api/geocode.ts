import { apiFetch } from './client';

export type GeocodeResult = {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
};

type GeocodeResponse = { results?: GeocodeResult[]; error?: string };
type ReverseGeocodeResponse = { address?: string; name?: string; error?: string };

export const geocodeQuery = async (query: string): Promise<GeocodeResult[]> => {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const res = await apiFetch(`/api/geocode?query=${encodeURIComponent(trimmed)}`);
  const data = ((await res.json().catch(() => ({}))) ?? {}) as GeocodeResponse;
  if (!res.ok) throw new Error(data.error ?? 'Address lookup failed.');

  return Array.isArray(data.results) ? data.results : [];
};

export const reverseGeocode = async (latitude: number, longitude: number): Promise<string> => {
  try {
    const res = await apiFetch(
      `/api/reverse-geocode?latitude=${encodeURIComponent(latitude)}&longitude=${encodeURIComponent(longitude)}`
    );
    if (!res.ok) return '';
    const data = ((await res.json().catch(() => ({}))) ?? {}) as ReverseGeocodeResponse;
    return typeof data.address === 'string' ? data.address : '';
  } catch {
    return '';
  }
};
