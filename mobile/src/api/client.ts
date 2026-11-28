import { API_CANDIDATES, API_TOKEN, shouldProbeApiHost } from '../config';

type FetchRequestOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

type RequestOptions = FetchRequestOptions & {
  /** Override the default request timeout. */
  timeoutMs?: number;
};

export type FetchResult = { ok: boolean; json: () => Promise<unknown> };

const PROBE_TIMEOUT_MS = 2500;
const REQUEST_TIMEOUT_MS = 8000;

let resolvedBaseUrl: string | null = null;
let resolving: Promise<string> | null = null;
let authToken: string | null = null;

export const setApiAuthToken = (token: string | null) => {
  authToken = token;
};

const fetchWithTimeout = async (
  baseUrl: string,
  path: string,
  timeoutMs: number,
  options?: FetchRequestOptions
): Promise<FetchResult> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${baseUrl}${path}`, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

const probe = async (baseUrl: string): Promise<boolean> => {
  try {
    const res = await fetchWithTimeout(baseUrl, '/api/health', PROBE_TIMEOUT_MS);
    return res.ok;
  } catch {
    return false;
  }
};

const resolveBaseUrl = async (): Promise<string> => {
  if (resolvedBaseUrl) return resolvedBaseUrl;
  if (resolving) return resolving;

  resolving = (async () => {
    if (shouldProbeApiHost()) {
      for (const candidate of API_CANDIDATES) {
        if (await probe(candidate)) {
          resolvedBaseUrl = candidate;
          return candidate;
        }
      }
    }

    resolvedBaseUrl = API_CANDIDATES[0];
    return resolvedBaseUrl;
  })().finally(() => {
    resolving = null;
  });

  return resolving;
};

export const getApiBaseUrl = () => resolveBaseUrl();

export const apiFetch = async (path: string, options?: RequestOptions): Promise<FetchResult> => {
  const { timeoutMs = REQUEST_TIMEOUT_MS, ...fetchOptions } = options ?? {};
  const baseUrl = await resolveBaseUrl();
  const headers = { ...(fetchOptions.headers ?? {}) };
  if (API_TOKEN) headers['x-api-token'] = API_TOKEN;
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  else if (API_TOKEN) headers.Authorization = `Bearer ${API_TOKEN}`;

  try {
    return await fetchWithTimeout(baseUrl, path, timeoutMs, { ...fetchOptions, headers });
  } catch {
    throw new Error('Cannot reach the API server. Check that it is running and reachable.');
  }
};
