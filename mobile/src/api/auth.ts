import AsyncStorage from '@react-native-async-storage/async-storage';
import { apiFetch, setApiAuthToken } from './client';

export type AdminUser = { role: 'admin'; id: string; email: string };
export type DriverUser = { role: 'driver'; id: string; name: string };
export type AuthUser = AdminUser | DriverUser;
export type AuthSession = { token: string; user: AuthUser };

const STORAGE_KEY = 'gpsapp.auth';

const readJson = async (res: { ok: boolean; json: () => Promise<unknown> }) => {
  const data = ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  if (!res.ok) throw new Error((data.error as string) ?? 'Request failed');
  return data;
};

export const saveSession = async (session: AuthSession) => {
  setApiAuthToken(session.token);
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(session));
};

export const clearSession = async () => {
  setApiAuthToken(null);
  await AsyncStorage.removeItem(STORAGE_KEY);
};

export const loadSession = async (): Promise<AuthSession | null> => {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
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
  const data = await readJson(
    await apiFetch('/api/auth/driver', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    })
  );
  return data as unknown as AuthSession;
};

export const fetchMe = async (): Promise<AuthUser> => {
  const data = await readJson(await apiFetch('/api/auth/me'));
  return (data as any).user as AuthUser;
};
