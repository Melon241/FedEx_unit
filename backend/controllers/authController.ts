import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { store } from '../store';
import { parsePaginationParams, readBoundedString } from '../utils/validation';
import { signAdminToken } from '../utils/auth';

export const adminLogin = async (req: Request, res: Response) => {
  const emailResult = readBoundedString(req.body?.email, 200);
  const passwordResult = readBoundedString(req.body?.password, 200);
  if (!emailResult.ok || !passwordResult.ok || !emailResult.value || !passwordResult.value) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const email = emailResult.value.toLowerCase();
  const admin = await store.findAdminByEmail(email);
  if (!admin || !(await bcrypt.compare(passwordResult.value, admin.passwordHash))) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = signAdminToken(admin);
  return res.status(200).json({
    token,
    user: { role: 'admin', id: admin.id, email: admin.email },
  });
};

export const driverContinue = async (req: Request, res: Response) => {
  const nameResult = readBoundedString(req.body?.name, 120);
  const displayName = nameResult.value?.replace(/\s+/g, ' ').trim();
  if (!nameResult.ok || !displayName) {
    return res.status(400).json({ error: 'Name is required' });
  }

  const token = randomUUID();
  const { driver, created } = await store.findOrCreateDriverSession(displayName, token);

  return res.status(created ? 201 : 200).json({
    token,
    user: { role: 'driver', id: driver.id, name: driver.name },
  });
};

export const driverSuggestions = async (req: Request, res: Response) => {
  const queryResult = readBoundedString(req.query.query, 120);
  if (!queryResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameter' });
  }
  const suggestions = await store.listDriverNameSuggestions(queryResult.value ?? '', 8);
  return res.status(200).json({ suggestions });
};

export const me = async (req: Request, res: Response) => {
  if (!req.auth) return res.status(401).json({ error: 'Unauthorized' });
  if (req.auth.role === 'admin') {
    return res.status(200).json({ user: { role: 'admin', id: req.auth.adminId, email: req.auth.email } });
  }
  return res.status(200).json({ user: { role: 'driver', id: req.auth.driverId, name: req.auth.name } });
};

export const listDrivers = async (req: Request, res: Response) => {
  const queryResult = readBoundedString(req.query.query, 120);
  if (!queryResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameter' });
  }

  const page = parsePaginationParams(req.query as Record<string, unknown>, {
    defaultLimit: 50,
    maxLimit: 200,
  });
  if (!page.ok) {
    return res.status(400).json({ error: page.error });
  }

  const result = await store.listDriversPaginated({
    query: queryResult.value ?? undefined,
    limit: page.limit,
    offset: page.offset,
  });
  return res.status(200).json({
    drivers: result.items,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    hasMore: result.hasMore,
  });
};
