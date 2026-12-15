import type { StepState } from '../api/steps';

/** Phone-side copy of a room's steps and photos, so the guide works without signal. */
const CACHE_NAME = 'guide-v1';

const available = () => typeof caches !== 'undefined';
const stateKey = (pinId: string) => `/__guide/state/${encodeURIComponent(pinId)}`;

export const saveGuideState = async (pinId: string, state: StepState): Promise<void> => {
  if (!available()) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(
      stateKey(pinId),
      new Response(JSON.stringify(state), { headers: { 'Content-Type': 'application/json' } })
    );
  } catch {
    // Storage full or blocked: the guide still works while online.
  }
};

export const loadGuideState = async (pinId: string): Promise<StepState | null> => {
  if (!available()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(stateKey(pinId));
    return hit ? ((await hit.json()) as StepState) : null;
  } catch {
    return null;
  }
};

export const savePhoto = async (url: string, blob: Blob): Promise<boolean> => {
  if (!available()) return false;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(url, new Response(blob, { headers: { 'Content-Type': blob.type } }));
    return true;
  } catch {
    return false;
  }
};

export const loadPhoto = async (url: string): Promise<Blob | null> => {
  if (!available()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(url);
    return hit ? await hit.blob() : null;
  } catch {
    return null;
  }
};

/** Called on sign-out so login-only photos do not stay on a shared phone. */
export const clearGuideCache = async (): Promise<void> => {
  if (!available()) return;
  try {
    await caches.delete(CACHE_NAME);
  } catch {
    // ignore
  }
};

/** The room's floor plan details, kept so the plan still shows offline. */
export const saveGuidePlan = async (pinId: string, info: unknown): Promise<void> => {
  if (!available()) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(
      `/__guide/plan/${encodeURIComponent(pinId)}`,
      new Response(JSON.stringify(info), { headers: { 'Content-Type': 'application/json' } })
    );
  } catch {
    // ignore
  }
};

export const loadGuidePlan = async <T>(pinId: string): Promise<T | null> => {
  if (!available()) return null;
  try {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(`/__guide/plan/${encodeURIComponent(pinId)}`);
    return hit ? ((await hit.json()) as T) : null;
  } catch {
    return null;
  }
};
