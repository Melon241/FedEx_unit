import { apiFetch, type FetchResult } from './client';

export type StepDetail = {
  title?: string;
  photoUri?: string;
  photoKey?: string;
};

export type StepState = {
  details: Record<string, StepDetail>;
  customSteps: string[];
  stepOrder: string[];
};

export type PhotoUpload = {
  key: string;
  uploadUrl: string;
  url: string;
  contentType: string;
  size: number;
  expiresIn: number;
};

export type StepPhoto = {
  key: string;
  url: string;
  contentType: string;
  size: number;
};

const readJson = async (res: FetchResult) => {
  const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error((data.error as string) ?? 'Request failed');
  }
  return data;
};

const pathFor = (pinId: string, suffix: string) =>
  `/api/pins/${encodeURIComponent(pinId)}/${suffix}`;

export const getStepState = async (pinId: string): Promise<StepState> => {
  const data = await readJson(await apiFetch(pathFor(pinId, 'steps')));
  return (data.state as StepState) ?? { details: {}, customSteps: [], stepOrder: [] };
};

export const saveStepState = async (pinId: string, state: StepState): Promise<StepState> => {
  const details: Record<string, { title?: string; photoKey?: string }> = {};
  for (const [key, detail] of Object.entries(state.details)) {
    details[key] = {};
    if (detail.title !== undefined) details[key].title = detail.title;
    if (detail.photoKey !== undefined) details[key].photoKey = detail.photoKey;
  }

  const data = await readJson(
    await apiFetch(pathFor(pinId, 'steps'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        details,
        customSteps: state.customSteps,
        stepOrder: state.stepOrder,
      }),
    })
  );
  return (data.state as StepState) ?? state;
};

export const createPhotoUpload = async (
  pinId: string,
  input: { stepKey: string; contentType: string; size: number }
): Promise<PhotoUpload> => {
  const data = await readJson(
    await apiFetch(pathFor(pinId, 'photos/presign'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  );
  return data as unknown as PhotoUpload;
};

export const confirmPhotoUpload = async (
  pinId: string,
  input: { stepKey: string; key: string; contentType: string; size: number }
): Promise<StepPhoto> => {
  const data = await readJson(
    await apiFetch(pathFor(pinId, 'photos'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  );
  return data.photo as StepPhoto;
};

export const deleteStepPhoto = async (pinId: string, stepKey: string): Promise<void> => {
  const res = await apiFetch(
    pathFor(pinId, `photos/${encodeURIComponent(stepKey)}`),
    { method: 'DELETE' }
  );
  if (!res.ok) {
    const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
    throw new Error((data.error as string) ?? 'Failed to delete photo');
  }
};
