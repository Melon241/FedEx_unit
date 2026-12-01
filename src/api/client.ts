export type FetchResult = { ok: boolean; status: number; json: () => Promise<unknown> };

const REQUEST_TIMEOUT_MS = 10000;
let authToken: string | null = null;

export const setApiAuthToken = (token: string | null) => {
  authToken = token;
};

export const apiFetch = async (
  path: string,
  options?: RequestInit & { timeoutMs?: number }
): Promise<FetchResult> => {
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...fetchOptions } = options ?? {};
  const headers = new Headers(fetchOptions.headers ?? {});
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      ...fetchOptions,
      headers,
      signal: controller.signal,
    });
    return res;
  } catch {
    throw new Error('Cannot reach the API server. Check that it is running and reachable.');
  } finally {
    clearTimeout(timer);
  }
};
