import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { prisma } from '../database/prisma';
import { readBoundedString } from '../utils/validation';
import { signAdminToken } from '../utils/auth';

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
  if (!nameResult.ok || !nameResult.value) {
    return res.status(400).json({ error: 'Name is required' });
  }

  const token = randomUUID();
  const driver = await prisma.driverSession.create({
    data: { name: nameResult.value, token },
  });

  return res.status(201).json({
    token,
    user: { role: 'driver', id: driver.id, name: driver.name },
  });
};

export const me = async (req: Request, res: Response) => {
  if (!req.auth) return res.status(401).json({ error: 'Unauthorized' });
  if (req.auth.role === 'admin') {
    return res.status(200).json({ user: { role: 'admin', id: req.auth.adminId, email: req.auth.email } });
  }
  return res.status(200).json({ user: { role: 'driver', id: req.auth.driverId, name: req.auth.name } });
};

export const listDrivers = async (_req: Request, res: Response) => {
  const drivers = await prisma.driverSession.findMany({
    orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, createdAt: true, updatedAt: true },
  });
  return res.status(200).json({ drivers });
};
