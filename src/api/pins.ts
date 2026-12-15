import { apiFetch, type FetchResult } from './client';

export type Pin = {
  id: string;
  name: string;
  notes: string | null;
  address: string | null;
  building: string | null;
  floor: string | null;
  latitude: number;
  longitude: number;
  createdAt: string;
  updatedAt: string;
};

export type PinInput = {
  name: string;
  notes?: string;
  address?: string;
  building?: string;
  floor?: string;
  latitude: number;
  longitude: number;
};

export type PinQueryOptions = {
  bbox?: { south: number; west: number; north: number; east: number } | null;
  lat?: number;
  lng?: number;
  radius?: number;
  query?: string;
  limit?: number;
  offset?: number;
  cursor?: string | null;
};

export type PaginatedPinsResponse = {
  pins: Pin[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  nextCursor: string | null;
};

const PINS_PATH = '/api/pins';

const readJson = async (res: FetchResult) => {
  const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error((data.error as string) ?? 'Request failed');
  }
  return data;
};

export const listPinsPage = async (options?: PinQueryOptions): Promise<PaginatedPinsResponse> => {
  const params = new URLSearchParams();
  if (options?.bbox) {
    const { south, west, north, east } = options.bbox;
    params.set('bbox', `${south},${west},${north},${east}`);
  }
  if (options?.lat != null && options?.lng != null) {
    params.set('lat', String(options.lat));
    params.set('lng', String(options.lng));
    if (options.radius != null) params.set('radius', String(options.radius));
  }
  if (options?.query && options.query.trim()) {
    params.set('query', options.query.trim());
  }
  if (options?.limit != null) params.set('limit', String(options.limit));
  if (options?.offset != null) params.set('offset', String(options.offset));
  if (options?.cursor) params.set('cursor', options.cursor);

  const qs = params.toString();
  const data = await readJson(await apiFetch(`${PINS_PATH}${qs ? `?${qs}` : ''}`));
  const pins = Array.isArray(data.pins) ? (data.pins as Pin[]) : [];
  return {
    pins,
    total: typeof data.total === 'number' ? data.total : pins.length,
    limit: typeof data.limit === 'number' ? data.limit : pins.length,
    offset: typeof data.offset === 'number' ? data.offset : 0,
    hasMore: Boolean(data.hasMore),
    nextCursor: typeof data.nextCursor === 'string' ? data.nextCursor : null,
  };
};

export const listPins = async (options?: PinQueryOptions): Promise<Pin[]> => {
  const result = await listPinsPage(options);
  return result.pins;
};

export const createPin = async (input: PinInput): Promise<Pin> => {
  const data = await readJson(
    await apiFetch(PINS_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  );
  return data.pin as Pin;
};

export const updatePin = async (id: string, input: Partial<PinInput>): Promise<Pin> => {
  const data = await readJson(
    await apiFetch(`${PINS_PATH}/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  );
  return data.pin as Pin;
};

export const deletePin = async (id: string): Promise<void> => {
  const res = await apiFetch(`${PINS_PATH}/${id}`, { method: 'DELETE' });
  if (!res.ok) {
    const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    throw new Error((data.error as string) ?? 'Failed to delete pin');
  }
};
