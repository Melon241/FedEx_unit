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

/** A change a driver suggested that is waiting for an admin. */
export type PendingChange = {
  id: string;
  stepKey: string;
  isNewStep: boolean;
  title: string | null;
  photoUri: string | null;
  createdAt: string;
};

export type ReviewItem = PendingChange & {
  pinId: string;
  pinName: string;
  building: string | null;
  floor: string | null;
  driverName: string | null;
  currentTitle: string | null;
  currentPhotoUri: string | null;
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

export const getStepState = async (
  pinId: string
): Promise<{ state: StepState; pending: PendingChange[] }> => {
  const data = await readJson(await apiFetch(pathFor(pinId, 'steps')));
  return {
    state: (data.state as StepState) ?? { details: {}, customSteps: [], stepOrder: [] },
    pending: Array.isArray(data.pending) ? (data.pending as PendingChange[]) : [],
  };
};

export const createStepProposal = async (
  pinId: string,
  input: {
    stepKey: string;
    isNewStep?: boolean;
    title?: string;
    photoKey?: string;
    contentType?: string;
    size?: number;
  }
): Promise<PendingChange> => {
  const data = await readJson(
    await apiFetch(pathFor(pinId, 'proposals'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    })
  );
  return data.pending as PendingChange;
};

export const listReviewItems = async (): Promise<ReviewItem[]> => {
  const data = await readJson(await apiFetch('/api/admin/step-proposals'));
  return Array.isArray(data.proposals) ? (data.proposals as ReviewItem[]) : [];
};

export const approveReviewItem = async (id: string): Promise<{ rejectedOthers: number }> => {
  const data = await readJson(
    await apiFetch(`/api/admin/step-proposals/${encodeURIComponent(id)}/approve`, { method: 'POST' })
  );
  return { rejectedOthers: typeof data.rejectedOthers === 'number' ? data.rejectedOthers : 0 };
};

export const rejectReviewItem = async (id: string): Promise<void> => {
  await readJson(
    await apiFetch(`/api/admin/step-proposals/${encodeURIComponent(id)}/reject`, { method: 'POST' })
  );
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
