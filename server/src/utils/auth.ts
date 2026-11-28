import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../database/prisma';

export type AuthRole = 'admin' | 'driver';
export type AuthContext = { role: 'admin'; adminId: string; email: string } | { role: 'driver'; driverId: string; name: string };

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET || 'dev-jwt-secret-change-me';

export const signAdminToken = (admin: { id: string; email: string }) =>
  jwt.sign({ sub: admin.id, email: admin.email, role: 'admin' }, JWT_SECRET, { expiresIn: '7d' });

export const requireAuth = async (req: Request, res: Response, next: NextFunction) => {
  const match = /^Bearer\s+(.+)$/i.exec(req.get('authorization') ?? '');
  const token = match?.[1]?.trim();
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const payload = jwt.verify(token, JWT_SECRET) as { sub?: string; email?: string; role?: string };
    if (payload.role === 'admin' && payload.sub) {
      const admin = await prisma.admin.findUnique({ where: { id: payload.sub } });
      if (!admin) return res.status(401).json({ error: 'Unauthorized' });
      req.auth = { role: 'admin', adminId: admin.id, email: admin.email };
      return next();
    }
  } catch {
    // fall through to driver token
  }

  const driver = await prisma.driverSession.findUnique({ where: { token } });
  if (driver) {
    req.auth = { role: 'driver', driverId: driver.id, name: driver.name };
    return next();
  }

  console.warn(JSON.stringify({ event: 'auth_failed', method: req.method, path: req.path }));
  return res.status(401).json({ error: 'Unauthorized' });
};

export const requireRole = (...roles: AuthRole[]) => (req: Request, res: Response, next: NextFunction) => {
  if (!req.auth || !roles.includes(req.auth.role)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  return next();
};
