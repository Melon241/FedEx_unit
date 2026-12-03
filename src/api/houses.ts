import { apiFetch } from './client';

export type ZipBounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

export type ZipAreaDef = {
  id: string;
  zipCode: string;
  name: string;
  city: string;
  state: string;
  country: string;
  center: { latitude: number; longitude: number };
  bounds: ZipBounds;
  active: boolean;
  sortOrder: number;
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
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
  error?: string;
};

type AreasResponse = {
  areas?: ZipAreaDef[];
  total?: number;
  limit?: number;
  offset?: number;
  hasMore?: boolean;
  error?: string;
};

export const listHouses = async (options?: {
  areaId?: string | null;
  bbox?: ZipBounds | null;
  query?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  areas: ZipAreaDef[];
  houses: HouseRecord[];
  total: number;
  hasMore: boolean;
}> => {
  const params = new URLSearchParams();
  if (options?.areaId) params.set('areaId', options.areaId);
  if (options?.bbox) {
    const { south, west, north, east } = options.bbox;
    params.set('bbox', `${south},${west},${north},${east}`);
  }
  if (options?.query && options.query.trim()) params.set('query', options.query.trim());
  if (options?.limit != null) params.set('limit', String(options.limit));
  if (options?.offset != null) params.set('offset', String(options.offset));

  const qs = params.toString();
  const res = await apiFetch(`/api/houses${qs ? `?${qs}` : ''}`);
  const data = ((await res.json().catch(() => ({}))) ?? {}) as HousesResponse;
  if (!res.ok) throw new Error(data.error ?? 'Could not load house numbers.');

  const houses = Array.isArray(data.houses) ? data.houses : [];
  return {
    areas: Array.isArray(data.areas) ? data.areas : [],
    houses,
    total: typeof data.total === 'number' ? data.total : houses.length,
    hasMore: Boolean(data.hasMore),
  };
};

export const listAreasPage = async (options?: {
  includeInactive?: boolean;
  query?: string;
  bbox?: ZipBounds | null;
  limit?: number;
  offset?: number;
}): Promise<{
  areas: ZipAreaDef[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}> => {
  const params = new URLSearchParams();
  if (options?.includeInactive) params.set('includeInactive', 'true');
  if (options?.query && options.query.trim()) params.set('query', options.query.trim());
  if (options?.bbox) {
    const { south, west, north, east } = options.bbox;
    params.set('bbox', `${south},${west},${north},${east}`);
  }
  if (options?.limit != null) params.set('limit', String(options.limit));
  if (options?.offset != null) params.set('offset', String(options.offset));

  const qs = params.toString();
  const res = await apiFetch(`/api/areas${qs ? `?${qs}` : ''}`);
  const data = ((await res.json().catch(() => ({}))) ?? {}) as AreasResponse;
  if (!res.ok) throw new Error(data.error ?? 'Could not load service areas.');

  const areas = Array.isArray(data.areas) ? data.areas : [];
  return {
    areas,
    total: typeof data.total === 'number' ? data.total : areas.length,
    limit: typeof data.limit === 'number' ? data.limit : areas.length,
    offset: typeof data.offset === 'number' ? data.offset : 0,
    hasMore: Boolean(data.hasMore),
  };
};

export const createArea = async (input: {
  zipCode: string;
  name?: string;
  city?: string;
  state?: string;
  country?: string;
  active?: boolean;
}): Promise<ZipAreaDef> => {
  const res = await apiFetch('/api/areas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = ((await res.json().catch(() => ({}))) ?? {}) as { area?: ZipAreaDef; error?: string };
  if (!res.ok || !data.area) throw new Error(data.error ?? 'Failed to add ZIP area.');
  return data.area;
};

export const updateArea = async (
  id: string,
  input: Partial<{
    zipCode: string;
    name: string;
    city: string;
    state: string;
    country: string;
    active: boolean;
    sortOrder: number;
  }>
): Promise<ZipAreaDef> => {
  const res = await apiFetch(`/api/areas/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = ((await res.json().catch(() => ({}))) ?? {}) as { area?: ZipAreaDef; error?: string };
  if (!res.ok || !data.area) throw new Error(data.error ?? 'Failed to update ZIP area.');
  return data.area;
};

export const deleteArea = async (id: string): Promise<void> => {
  const res = await apiFetch(`/api/areas/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) {
    const data = ((await res.json().catch(() => ({}))) ?? {}) as { error?: string };
    throw new Error(data.error ?? 'Failed to delete ZIP area.');
  }
};
