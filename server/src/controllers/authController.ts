import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { prisma } from '../database/prisma';
import { parsePaginationParams, readBoundedString } from '../utils/validation';
import { signAdminToken } from '../utils/auth';

const DRIVER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const adminLogin = async (req: Request, res: Response) => {
  const emailResult = readBoundedString(req.body?.email, 200);
  const passwordResult = readBoundedString(req.body?.password, 200);
  if (!emailResult.ok || !passwordResult.ok || !emailResult.value || !passwordResult.value) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const email = emailResult.value.toLowerCase();
  const admin = await prisma.admin.findUnique({ where: { email } });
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

  const normalizedName = displayName.toLowerCase();
  const token = randomUUID();
  const expiresAt = new Date(Date.now() + DRIVER_SESSION_TTL_MS);

  const { account, created } = await prisma.$transaction(async (tx) => {
    const existing = await tx.driverAccount.findUnique({ where: { normalizedName } });
    let driverAccount;
    let isNew = false;

    if (existing) {
      driverAccount = await tx.driverAccount.update({
        where: { id: existing.id },
        data: { updatedAt: new Date() },
      });
    } else {
      isNew = true;
      driverAccount = await tx.driverAccount.create({
        data: { name: displayName, normalizedName },
      });
    }

    await tx.driverSession.create({
      data: {
        name: driverAccount.name,
        token,
        driverAccountId: driverAccount.id,
        expiresAt,
      },
    });

    return { account: driverAccount, created: isNew };
  });

  return res.status(created ? 201 : 200).json({
    token,
    user: { role: 'driver', id: account.id, name: account.name },
  });
};

export const driverSuggestions = async (req: Request, res: Response) => {
  const queryResult = readBoundedString(req.query.query, 120);
  if (!queryResult.ok) {
    return res.status(400).json({ error: 'Invalid query parameter' });
  }

  const q = (queryResult.value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const accounts = await prisma.driverAccount.findMany({
    where: q ? { normalizedName: { contains: q } } : undefined,
    orderBy: { updatedAt: 'desc' },
    take: 25,
    select: { name: true, normalizedName: true, updatedAt: true },
  });

  if (q) {
    accounts.sort((a, b) => {
      const aPrefix = a.normalizedName.startsWith(q) ? 0 : 1;
      const bPrefix = b.normalizedName.startsWith(q) ? 0 : 1;
      if (aPrefix !== bPrefix) return aPrefix - bPrefix;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });
  }

  return res.status(200).json({
    suggestions: accounts.slice(0, 8).map((a) => a.name),
  });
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

  const q = queryResult.value?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';
  const where = q ? { normalizedName: { contains: q } } : undefined;
  const [total, drivers] = await Promise.all([
    prisma.driverAccount.count({ where }),
    prisma.driverAccount.findMany({
      where,
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: page.limit,
      skip: page.offset,
      select: { id: true, name: true, createdAt: true, updatedAt: true },
    }),
  ]);

  return res.status(200).json({
    drivers,
    total,
    limit: page.limit,
    offset: page.offset,
    hasMore: page.offset + drivers.length < total,
  });
};
