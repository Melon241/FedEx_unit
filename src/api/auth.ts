import { apiFetch, setApiAuthToken } from './client';

export type AdminUser = { role: 'admin'; id: string; email: string };
export type DriverUser = { role: 'driver'; id: string; name: string };
export type AuthUser = AdminUser | DriverUser;
export type AuthSession = { token: string; user: AuthUser };

const STORAGE_KEY = 'gpsapp.auth';
const DRIVER_NAMES_CACHE_KEY = 'gpsapp.driverNames';
const MAX_CACHED_DRIVER_NAMES = 50;

const readJson = async (res: { ok: boolean; json: () => Promise<unknown> }) => {
  const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (!res.ok) throw new Error((data.error as string) ?? 'Request failed');
  return data;
};

export const loadCachedDriverNames = (): string[] => {
  try {
    const raw = localStorage.getItem(DRIVER_NAMES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = item.trim().replace(/\s+/g, ' ');
      const lower = clean.toLowerCase();
      if (!clean || seen.has(lower)) continue;
      seen.add(lower);
      out.push(clean);
    }
    return out;
  } catch {
    return [];
  }
};

export const cacheDriverName = (name: string): string[] => {
  const clean = name.trim().replace(/\s+/g, ' ');
  const existing = loadCachedDriverNames();
  if (!clean) return existing;
  const lower = clean.toLowerCase();
  const next = [clean, ...existing.filter((item) => item.toLowerCase() !== lower)].slice(
    0,
    MAX_CACHED_DRIVER_NAMES
  );
  try {
    localStorage.setItem(DRIVER_NAMES_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
};

export const fetchDriverNameSuggestions = async (query: string): Promise<string[]> => {
  try {
    const res = await apiFetch(
      `/api/auth/driver/suggestions?query=${encodeURIComponent(query.trim())}`
    );
    if (!res.ok) return [];
    const data = ((await res.json().catch(() => ({}))) ?? {}) as { suggestions?: unknown };
    if (!Array.isArray(data.suggestions)) return [];
    return data.suggestions.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
};

export const saveSession = (session: AuthSession) => {
  setApiAuthToken(session.token);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  if (session.user.role === 'driver') {
    cacheDriverName(session.user.name);
  }
};

export const clearSession = () => {
  setApiAuthToken(null);
  localStorage.removeItem(STORAGE_KEY);
};

export const loadSession = (): AuthSession | null => {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const session = JSON.parse(raw) as AuthSession;
    if (!session?.token || !session?.user?.role) return null;
    setApiAuthToken(session.token);
    return session;
  } catch {
    return null;
  }
};

export const adminLogin = async (email: string, password: string): Promise<AuthSession> => {
  const data = await readJson(
    await apiFetch('/api/auth/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
  );
  return data as unknown as AuthSession;
};

export const driverContinue = async (name: string): Promise<AuthSession> => {
  const cleanName = name.trim().replace(/\s+/g, ' ');
  const data = await readJson(
    await apiFetch('/api/auth/driver', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: cleanName }),
    })
  );
  const session = data as unknown as AuthSession;
  if (session.user?.role === 'driver' && session.user.name) {
    cacheDriverName(session.user.name);
  }
  return session;
};

export const fetchMe = async (): Promise<AuthUser> => {
  const data = await readJson(await apiFetch('/api/auth/me'));
  return data.user as AuthUser;
};
