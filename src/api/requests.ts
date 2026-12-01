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

const readJson = async (res: { ok: boolean; json: () => Promise<unknown> }) => {
  const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (!res.ok) throw new Error((data.error as string) ?? 'Request failed');
  return data;
};

export const listRequests = async (): Promise<LocationRequest[]> => {
  const data = await readJson(await apiFetch('/api/requests'));
  return (data.requests as LocationRequest[]) ?? [];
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

export const listDrivers = async () => {
  const data = await readJson(await apiFetch('/api/admin/drivers'));
  return (data.drivers as Array<{ id: string; name: string; createdAt: string }>) ?? [];
};
