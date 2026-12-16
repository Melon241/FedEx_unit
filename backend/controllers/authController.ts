import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { randomInt, randomUUID } from 'crypto';
import { store } from '../store';
import { parsePaginationParams, readBoundedString } from '../utils/validation';
import { signAdminToken } from '../utils/auth';
import { openPin, sealPin } from '../utils/pinSeal';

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

const PIN_PATTERN = /^\d{6}$/;
// Compared against when there is no account, so the response time does not reveal which names exist
const NO_ACCOUNT_HASH = bcrypt.hashSync(randomUUID(), 10);

export const driverContinue = async (req: Request, res: Response) => {
  const nameResult = readBoundedString(req.body?.name, 120);
  const pinResult = readBoundedString(req.body?.pin, 12);
  const name = nameResult.value?.replace(/\s+/g, ' ').trim();
  if (!nameResult.ok || !name || !pinResult.ok || !pinResult.value) {
    return res.status(400).json({ error: 'Name and PIN are required' });
  }

  const driver = await store.findDriverByName(name);
  const matches = await bcrypt.compare(pinResult.value, driver?.pinHash || NO_ACCOUNT_HASH);
  if (!driver?.pinHash || !PIN_PATTERN.test(pinResult.value) || !matches) {
    return res.status(401).json({ error: 'Name or PIN is incorrect' });
  }

  const token = randomUUID();
  await store.createDriverSession(driver, token);
  return res.status(200).json({ token, user: { role: 'driver', id: driver.id, name: driver.name } });
};

const newPin = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

export const createDriver = async (req: Request, res: Response) => {
  const nameResult = readBoundedString(req.body?.name, 120);
  const name = nameResult.value?.replace(/\s+/g, ' ').trim();
  if (!nameResult.ok || !name) {
    return res.status(400).json({ error: 'Driver name is required' });
  }

  const pin = newPin();
  const driver = await store.createDriverWithPin(name, await bcrypt.hash(pin, 10), sealPin(pin));
  if (driver === 'exists') {
    return res.status(409).json({ error: 'That driver already has a PIN. Use New PIN to replace it.' });
  }
  return res.status(201).json({ driver: { id: driver.id, name: driver.name }, pin });
};

export const resetDriverPin = async (req: Request, res: Response) => {
  const pin = newPin();
  const driver = await store.setDriverPin(req.params.id, await bcrypt.hash(pin, 10), sealPin(pin));
  if (!driver) return res.status(404).json({ error: 'Driver not found' });
  return res.status(200).json({ driver: { id: driver.id, name: driver.name }, pin });
};

export const revokeDriverPin = async (req: Request, res: Response) => {
  const driver = await store.setDriverPin(req.params.id, null, null);
  if (!driver) return res.status(404).json({ error: 'Driver not found' });
  return res.status(204).send();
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
    // Admin-only route: each driver's current PIN, or null if it was issued before PINs were kept
    drivers: result.items.map(({ pinSealed, ...driver }) => ({ ...driver, pin: openPin(pinSealed) })),
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    hasMore: result.hasMore,
  });
};
