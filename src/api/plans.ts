import { apiFetch } from './client';

export type PlanInfo = {
  id: string;
  building: string;
  width: number;
  height: number;
  updatedAt: string;
  imageUrl: string;
};

export type PlanMark = { x: number; y: number };

export type BuildingEntry = { building: string; roomCount: number; plan: PlanInfo | null };

const readJson = async (res: { ok: boolean; json: () => Promise<unknown> }) => {
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error((data.error as string) ?? 'Request failed');
  return data;
};

export const listBuildings = async (): Promise<BuildingEntry[]> => {
  const data = await readJson(await apiFetch('/api/admin/buildings'));
  return Array.isArray(data.buildings) ? (data.buildings as BuildingEntry[]) : [];
};

export const uploadPlan = async (building: string, image: Blob, width: number, height: number) => {
  const data = await readJson(
    await apiFetch(
      `/api/admin/plans?building=${encodeURIComponent(building)}&w=${width}&h=${height}`,
      { method: 'PUT', headers: { 'Content-Type': image.type }, body: image, timeoutMs: 60000 }
    )
  );
  return data.plan as PlanInfo;
};

export const deletePlan = async (id: string) => {
  await readJson(await apiFetch(`/api/admin/plans/${encodeURIComponent(id)}`, { method: 'DELETE' }));
};

export const getPinPlan = async (pinId: string): Promise<{ plan: PlanInfo | null; mark: PlanMark | null }> => {
  const data = await readJson(await apiFetch(`/api/pins/${encodeURIComponent(pinId)}/plan`));
  return { plan: (data.plan as PlanInfo | null) ?? null, mark: (data.mark as PlanMark | null) ?? null };
};

export const setPlanMark = async (pinId: string, mark: PlanMark) => {
  await readJson(
    await apiFetch(`/api/admin/pins/${encodeURIComponent(pinId)}/plan-mark`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mark),
    })
  );
};

export const clearPlanMark = async (pinId: string) => {
  await readJson(
    await apiFetch(`/api/admin/pins/${encodeURIComponent(pinId)}/plan-mark`, { method: 'DELETE' })
  );
};

const MAX_PLAN_SIDE = 1600;

/** JPG or PNG in, a resized JPEG out. Redrawing it also drops any hidden location data. */
export const prepareFloorPlan = async (file: File): Promise<{ blob: Blob; width: number; height: number }> => {
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') {
    throw new Error('Use a JPG or PNG picture. PDF is not supported.');
  }
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_PLAN_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This phone cannot resize the picture.');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('Could not prepare the picture.');
  return { blob, width, height };
};
