import { Request, Response } from 'express';
import { prisma } from '../database/prisma';
import { deleteObject, isR2Configured } from '../services/r2';
import { parseDecimal, readBoundedString } from '../utils/validation';

const MAX_NAME_LENGTH = 120;
const MAX_NOTES_LENGTH = 4000;
const MAX_ADDRESS_LENGTH = 300;

export const listPins = async (_req: Request, res: Response) => {
  const pins = await prisma.pin.findMany({ orderBy: { createdAt: 'desc' } });
  res.status(200).json({ pins });
};

export const getPin = async (req: Request, res: Response) => {
  const pin = await prisma.pin.findUnique({ where: { id: req.params.id } });
  if (!pin) {
    return res.status(404).json({ error: 'Pin not found' });
  }
  res.status(200).json({ pin });
};

export const createPin = async (req: Request, res: Response) => {
  const { name, notes, address, latitude, longitude } = req.body ?? {};

  const lat = parseDecimal(latitude);
  const lng = parseDecimal(longitude);
  const cleanName = readBoundedString(name, MAX_NAME_LENGTH);
  const cleanNotes = readBoundedString(notes, MAX_NOTES_LENGTH);
  const cleanAddress = readBoundedString(address, MAX_ADDRESS_LENGTH);

  if (lat == null || lng == null) {
    return res.status(400).json({ error: 'latitude and longitude are required numbers' });
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'Coordinates are out of range' });
  }
  if (!cleanName.ok || !cleanNotes.ok || !cleanAddress.ok) {
    return res.status(400).json({ error: 'name, notes or address is invalid' });
  }

  const pin = await prisma.pin.create({
    data: {
      name: cleanName.value ?? 'Untitled pin',
      notes: cleanNotes.value,
      address: cleanAddress.value,
      latitude: lat,
      longitude: lng,
    },
  });

  res.status(201).json({ pin });
};

export const updatePin = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { name, notes, address, latitude, longitude } = req.body ?? {};

  const existing = await prisma.pin.findUnique({ where: { id } });
  if (!existing) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const data: {
    name?: string;
    notes?: string | null;
    address?: string | null;
    latitude?: number;
    longitude?: number;
  } = {};

  if (name !== undefined) {
    const cleanName = readBoundedString(name, MAX_NAME_LENGTH);
    if (!cleanName.ok) return res.status(400).json({ error: 'Invalid name' });
    data.name = cleanName.value ?? existing.name;
  }
  if (notes !== undefined) {
    const cleanNotes = readBoundedString(notes, MAX_NOTES_LENGTH);
    if (!cleanNotes.ok) return res.status(400).json({ error: 'Invalid notes' });
    data.notes = cleanNotes.value;
  }
  if (address !== undefined) {
    const cleanAddress = readBoundedString(address, MAX_ADDRESS_LENGTH);
    if (!cleanAddress.ok) return res.status(400).json({ error: 'Invalid address' });
    data.address = cleanAddress.value;
  }
  if (latitude !== undefined) {
    const lat = parseDecimal(latitude);
    if (lat == null || lat < -90 || lat > 90) {
      return res.status(400).json({ error: 'Invalid latitude' });
    }
    data.latitude = lat;
  }
  if (longitude !== undefined) {
    const lng = parseDecimal(longitude);
    if (lng == null || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'Invalid longitude' });
    }
    data.longitude = lng;
  }

  const pin = await prisma.pin.update({ where: { id }, data });
  res.status(200).json({ pin });
};

export const deletePin = async (req: Request, res: Response) => {
  const { id } = req.params;

  const existing = await prisma.pin.findUnique({ where: { id } });
  if (!existing) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const photos = await prisma.stepPhoto.findMany({ where: { pinId: id }, select: { objectKey: true } });
  await prisma.pin.delete({ where: { id } });

  if (isR2Configured()) {
    await Promise.all(
      photos.map(async ({ objectKey }) => {
        try {
          await deleteObject(objectKey);
        } catch (err) {
          console.warn(
            JSON.stringify({
              event: 'r2_delete_failed',
              key: objectKey,
              message: err instanceof Error ? err.message : 'Unknown error',
            })
          );
        }
      })
    );
  }

  res.status(204).send();
};
