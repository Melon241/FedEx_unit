import { Request, Response } from 'express';
import { prisma } from '../database/prisma';
import { parseDecimal, readBoundedString } from '../utils/validation';

const MAX_NAME_LENGTH = 120;
const MAX_NOTES_LENGTH = 4000;
const MAX_ADDRESS_LENGTH = 300;

export const listLocationRequests = async (_req: Request, res: Response) => {
  const requests = await prisma.locationRequest.findMany({ orderBy: { createdAt: 'desc' } });
  return res.status(200).json({ requests });
};

export const createLocationRequest = async (req: Request, res: Response) => {
  const type = readBoundedString(req.body?.type, 20);
  if (!type.ok || !type.value || !['add', 'delete'].includes(type.value)) {
    return res.status(400).json({ error: 'type must be add or delete' });
  }

  const pinId = readBoundedString(req.body?.pinId, 120);
  const name = readBoundedString(req.body?.name, MAX_NAME_LENGTH);
  const notes = readBoundedString(req.body?.notes, MAX_NOTES_LENGTH);
  const address = readBoundedString(req.body?.address, MAX_ADDRESS_LENGTH);
  const latRaw = req.body?.latitude;
  const lngRaw = req.body?.longitude;
  const latitude = latRaw === undefined || latRaw === null ? null : parseDecimal(latRaw);
  const longitude = lngRaw === undefined || lngRaw === null ? null : parseDecimal(lngRaw);

  if (!pinId.ok || !name.ok || !notes.ok || !address.ok) {
    return res.status(400).json({ error: 'Invalid request payload' });
  }

  if (type.value === 'add') {
    if (latitude == null || longitude == null || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required' });
    }
    if (!name.value) return res.status(400).json({ error: 'Name is required' });
  }

  if (type.value === 'delete' && !pinId.value) {
    return res.status(400).json({ error: 'pinId is required for delete request' });
  }

  const requestedBy = req.auth?.role === 'driver' ? req.auth.name : req.auth?.role === 'admin' ? req.auth.email : 'unknown';
  console.info(JSON.stringify({ event: 'location_request', type: type.value, requestedBy, role: req.auth?.role }));
  const request = await prisma.locationRequest.create({
    data: {
      type: type.value,
      status: 'pending',
      pinId: pinId.value,
      name: name.value,
      address: address.value,
      notes: notes.value,
      latitude,
      longitude,
      requestedBy,
    },
  });
  return res.status(201).json({ request });
};

export const approveLocationRequest = async (req: Request, res: Response) => {
  const request = await prisma.locationRequest.findUnique({ where: { id: req.params.id } });
  if (!request) return res.status(404).json({ error: 'Request not found' });
  if (request.status !== 'pending') return res.status(400).json({ error: 'Request already processed' });

  if (request.type === 'add') {
    if (request.latitude == null || request.longitude == null || !request.name) {
      return res.status(400).json({ error: 'Invalid add request' });
    }
    await prisma.pin.create({
      data: {
        name: request.name,
        notes: request.notes,
        address: request.address,
        latitude: request.latitude,
        longitude: request.longitude,
      },
    });
  } else if (request.type === 'delete') {
    if (!request.pinId) return res.status(400).json({ error: 'Invalid delete request' });
    await prisma.pin.deleteMany({ where: { id: request.pinId } });
  }

  const updated = await prisma.locationRequest.update({
    where: { id: request.id },
    data: { status: 'approved' },
  });
  return res.status(200).json({ request: updated });
};

export const rejectLocationRequest = async (req: Request, res: Response) => {
  const request = await prisma.locationRequest.findUnique({ where: { id: req.params.id } });
  if (!request) return res.status(404).json({ error: 'Request not found' });
  if (request.status !== 'pending') return res.status(400).json({ error: 'Request already processed' });
  const updated = await prisma.locationRequest.update({
    where: { id: request.id },
    data: { status: 'rejected' },
  });
  return res.status(200).json({ request: updated });
};
