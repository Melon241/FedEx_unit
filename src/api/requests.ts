import { apiFetch } from './client';

export type LocationRequest = {
  id: string;
  type: 'add' | 'delete';
  status: 'pending' | 'approved' | 'rejected';
  pinId?: string | null;
  name?: string | null;
  address?: string | null;
  notes?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  requestedBy: string;
  createdAt: string;
};

export type DriverSummary = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt?: string;
  hasPin?: boolean;
  /** The current PIN; null if it was issued before PINs were kept for admins */
  pin?: string | null;
};

export type IssuedPin = { driver: { id: string; name: string }; pin: string };

const readJson = async (res: { ok: boolean; json: () => Promise<unknown> }) => {
  const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (!res.ok) throw new Error((data.error as string) ?? 'Request failed');
  return data;
};

export const listRequestsPage = async (options?: {
  status?: 'pending' | 'approved' | 'rejected';
  limit?: number;
  offset?: number;
}): Promise<{
  requests: LocationRequest[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}> => {
  const params = new URLSearchParams();
  if (options?.status) params.set('status', options.status);
  if (options?.limit != null) params.set('limit', String(options.limit));
  if (options?.offset != null) params.set('offset', String(options.offset));
  const qs = params.toString();
  const data = await readJson(await apiFetch(`/api/requests${qs ? `?${qs}` : ''}`));
  const requests = Array.isArray(data.requests) ? (data.requests as LocationRequest[]) : [];
  return {
    requests,
    total: typeof data.total === 'number' ? data.total : requests.length,
    limit: typeof data.limit === 'number' ? data.limit : requests.length,
    offset: typeof data.offset === 'number' ? data.offset : 0,
    hasMore: Boolean(data.hasMore),
  };
};

export const listRequests = async (): Promise<LocationRequest[]> => {
  const page = await listRequestsPage();
  return page.requests;
};

export const createAddRequest = async (input: {
  name: string;
  address?: string;
  notes?: string;
  latitude: number;
  longitude: number;
}) => {
  await readJson(
    await apiFetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'add', ...input }),
    })
  );
};

export const createDeleteRequest = async (pinId: string) => {
  await readJson(
    await apiFetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'delete', pinId }),
    })
  );
};

export const approveRequest = async (id: string) => {
  await readJson(await apiFetch(`/api/requests/${id}/approve`, { method: 'POST' }));
};

export const rejectRequest = async (id: string) => {
  await readJson(await apiFetch(`/api/requests/${id}/reject`, { method: 'POST' }));
};

export const listDriversPage = async (options?: {
  query?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  drivers: DriverSummary[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}> => {
  const params = new URLSearchParams();
  if (options?.query && options.query.trim()) params.set('query', options.query.trim());
  if (options?.limit != null) params.set('limit', String(options.limit));
  if (options?.offset != null) params.set('offset', String(options.offset));
  const qs = params.toString();
  const data = await readJson(await apiFetch(`/api/admin/drivers${qs ? `?${qs}` : ''}`));
  const drivers = Array.isArray(data.drivers) ? (data.drivers as DriverSummary[]) : [];
  return {
    drivers,
    total: typeof data.total === 'number' ? data.total : drivers.length,
    limit: typeof data.limit === 'number' ? data.limit : drivers.length,
    offset: typeof data.offset === 'number' ? data.offset : 0,
    hasMore: Boolean(data.hasMore),
  };
};

export const createDriver = async (name: string): Promise<IssuedPin> => {
  const data = await readJson(
    await apiFetch('/api/admin/drivers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
  );
  return data as unknown as IssuedPin;
};

export const resetDriverPin = async (id: string): Promise<IssuedPin> => {
  const data = await readJson(
    await apiFetch(`/api/admin/drivers/${encodeURIComponent(id)}/pin`, { method: 'POST' })
  );
  return data as unknown as IssuedPin;
};

export const revokeDriverPin = async (id: string) => {
  const res = await apiFetch(`/api/admin/drivers/${encodeURIComponent(id)}/pin`, { method: 'DELETE' });
  if (!res.ok) await readJson(res);
};

export const listDrivers = async () => {
  const page = await listDriversPage();
  return page.drivers;
};
