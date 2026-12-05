import { randomBytes } from 'crypto';
import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { isDatabaseConfigured } from '../db';
import { store } from '../store';
import { logWarn } from './logger';

export type AuthRole = 'admin' | 'driver';
export type AuthContext =
  | { role: 'admin'; adminId: string; email: string }
  | { role: 'driver'; driverId: string; name: string };

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const EPHEMERAL_DEV_SECRET = randomBytes(32).toString('hex');
const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;
const DISALLOWED_PLACEHOLDERS = new Set([
  'dev-jwt-secret-change-me',
  'changeme',
  'change-me',
  'secret',
  'jwt_secret',
]);

const isWeakOrPlaceholderSecret = (value: string): boolean => {
  const lower = value.toLowerCase();
  return (
    DISALLOWED_PLACEHOLDERS.has(lower) ||
    lower.includes('change-me') ||
    lower.includes('your-') ||
    lower.includes('your_') ||
    lower.includes('<') ||
    lower.includes('>')
  );
};

export const assertAuthConfig = (): void => {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured && isWeakOrPlaceholderSecret(configured)) {
    throw new Error('JWT_SECRET must not be set to a placeholder or default value');
  }
  if (process.env.NODE_ENV === 'production') {
    if (!configured || configured.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
      if (isDatabaseConfigured()) {
        throw new Error(
          `JWT_SECRET environment variable must be set to at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} characters in production`
        );
      }
      logWarn('jwt_secret_ephemeral_preview', {
        message: 'JWT_SECRET is not set; using ephemeral JWT secret for preview session',
      });
    }
  }
};

const getJwtSecret = (): string => {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured) {
    if (isWeakOrPlaceholderSecret(configured)) {
      throw new Error('JWT_SECRET must not be set to a placeholder or default value');
    }
    return configured;
  }
  if (process.env.NODE_ENV === 'production' && isDatabaseConfigured()) {
    throw new Error('JWT_SECRET environment variable must be set in production');
  }
  return EPHEMERAL_DEV_SECRET;
};

export const signAdminToken = (admin: { id: string; email: string }) =>
  jwt.sign({ sub: admin.id, email: admin.email, role: 'admin' }, getJwtSecret(), {
    expiresIn: '7d',
  });

export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  const match = /^Bearer\s+(.+)$/i.exec(req.get('authorization') ?? '');
  const token = match?.[1]?.trim();
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const payload = jwt.verify(token, getJwtSecret()) as {
      sub?: string;
      email?: string;
      role?: string;
    };
    if (payload.role === 'admin' && payload.sub) {
      const admin = await store.findAdminById(payload.sub);
      if (!admin) return res.status(401).json({ error: 'Unauthorized' });
      req.auth = { role: 'admin', adminId: admin.id, email: admin.email };
      return next();
    }
  } catch {
    // fall through to driver token
  }

  const driver = await store.findDriverByToken(token);
  if (driver) {
    req.auth = { role: 'driver', driverId: driver.id, name: driver.name };
    return next();
  }

  logWarn('auth_failed', { method: req.method, path: req.path });
  return res.status(401).json({ error: 'Unauthorized' });
};

export const requireRole =
  (...roles: AuthRole[]) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth || !roles.includes(req.auth.role)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    return next();
  };
