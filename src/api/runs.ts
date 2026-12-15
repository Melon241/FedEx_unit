import { apiFetch } from './client';

export type TrackingConfig = {
  active: boolean;
  stopDate: string;
  radiusMeters: number;
  maxRunMinutes: number;
};

export const getTrackingConfig = async (): Promise<TrackingConfig> => {
  const res = await apiFetch('/api/tracking/config');
  const data = (await res.json()) as Partial<TrackingConfig>;
  if (!res.ok) throw new Error('Could not load tracking settings.');
  return {
    active: data.active === true,
    stopDate: typeof data.stopDate === 'string' ? data.stopDate : '',
    radiusMeters: typeof data.radiusMeters === 'number' ? data.radiusMeters : 1500,
    maxRunMinutes: typeof data.maxRunMinutes === 'number' ? data.maxRunMinutes : 180,
  };
};

export const postMotion = async (runId: string, file: Blob): Promise<number> => {
  const res = await apiFetch(`/api/runs/${encodeURIComponent(runId)}/motion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
    timeoutMs: 120000,
  });
  return res.status;
};

export type RunSummary = {
  id: string;
  driverName: string | null;
  pinName: string;
  building: string | null;
  floor: string | null;
  startedAt: string;
  endedAt: string;
  endReason: string;
  fixCount: number;
  eventCount: number;
  motionSamples: number;
};

export type RunFix = {
  tMs: number;
  at: string | null;
  lat: number;
  lng: number;
  accuracy: number | null;
};

export type RunEventItem = {
  type: string;
  tMs: number;
  at: string | null;
  stepIndex: number | null;
  stepKey: string | null;
  via: string | null;
  direction: string | null;
};

export type RunDetail = RunSummary & {
  device: string | null;
  fixes: RunFix[];
  events: RunEventItem[];
};

export const listAdminRuns = async (limit: number, offset: number) => {
  const res = await apiFetch(`/api/admin/runs?limit=${limit}&offset=${offset}`);
  const data = (await res.json()) as { runs?: RunSummary[]; total?: number; hasMore?: boolean; error?: string };
  if (!res.ok) throw new Error(data.error ?? 'Could not load runs.');
  return { runs: data.runs ?? [], total: data.total ?? 0, hasMore: data.hasMore === true };
};

export const getAdminRun = async (id: string): Promise<RunDetail> => {
  const res = await apiFetch(`/api/admin/runs/${encodeURIComponent(id)}`);
  const data = (await res.json()) as { run?: RunDetail; error?: string };
  if (!res.ok || !data.run) throw new Error(data.error ?? 'Could not load this run.');
  return data.run;
};

/** Returns the HTTP status; the caller decides whether to retry or drop the run. */
export const postRun = async (run: unknown): Promise<number> => {
  const res = await apiFetch('/api/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(run),
    timeoutMs: 30000,
  });
  return res.status;
};
