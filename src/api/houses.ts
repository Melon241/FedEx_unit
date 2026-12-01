import { apiFetch } from './client';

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

type HousesResponse = {
  areas?: ZipAreaDef[];
  houses?: HouseRecord[];
  error?: string;
};

export const listHouses = async (options?: {
  areaId?: string | null;
  query?: string;
}): Promise<{ areas: ZipAreaDef[]; houses: HouseRecord[] }> => {
  const params = new URLSearchParams();
  if (options?.areaId) params.set('areaId', options.areaId);
  if (options?.query && options.query.trim()) params.set('query', options.query.trim());

  const qs = params.toString();
  const res = await apiFetch(`/api/houses${qs ? `?${qs}` : ''}`);
  const data = ((await res.json().catch(() => ({}))) ?? {}) as HousesResponse;
  if (!res.ok) throw new Error(data.error ?? 'Could not load house numbers.');

  return {
    areas: Array.isArray(data.areas) ? data.areas : [],
    houses: Array.isArray(data.houses) ? data.houses : [],
  };
};
