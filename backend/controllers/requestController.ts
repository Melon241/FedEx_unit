import { Request, Response } from 'express';
import { deleteObject, isR2Configured } from '../services/r2';
import { store } from '../store';
import { parseDecimal, parsePaginationParams, readBoundedString } from '../utils/validation';

const MAX_NAME_LENGTH = 120;
const MAX_NOTES_LENGTH = 4000;
const MAX_ADDRESS_LENGTH = 300;

export const listLocationRequests = async (req: Request, res: Response) => {
  const statusResult = readBoundedString(req.query.status, 20);
  if (!statusResult.ok) {
    return res.status(400).json({ error: 'Invalid status parameter' });
  }
  const status = statusResult.value ?? undefined;
  if (status && !['pending', 'approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'status must be pending, approved, or rejected' });
  }

  const page = parsePaginationParams(req.query as Record<string, unknown>, {
    defaultLimit: 50,
    maxLimit: 200,
  });
  if (!page.ok) {
    return res.status(400).json({ error: page.error });
  }

  const result = await store.listLocationRequestsPaginated({
    status: status as 'pending' | 'approved' | 'rejected' | undefined,
    limit: page.limit,
    offset: page.offset,
  });

  return res.status(200).json({
    requests: result.items,
    total: result.total,
    limit: result.limit,
    offset: result.offset,
    hasMore: result.hasMore,
  });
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
    if (
      latitude == null ||
      longitude == null ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required' });
    }
    if (!name.value) return res.status(400).json({ error: 'Name is required' });
  }

  if (type.value === 'delete' && !pinId.value) {
    return res.status(400).json({ error: 'pinId is required for delete request' });
  }

  const requestedBy =
    req.auth?.role === 'driver'
      ? req.auth.name
      : req.auth?.role === 'admin'
        ? req.auth.email
        : 'unknown';
  const driverAccountId = req.auth?.role === 'driver' ? req.auth.driverId : null;

  const request = await store.createLocationRequest({
    type: type.value as 'add' | 'delete',
    pinId: pinId.value,
    name: name.value,
    address: address.value,
    notes: notes.value,
    latitude,
    longitude,
    requestedBy,
    driverAccountId,
  });
  return res.status(201).json({ request });
};

export const approveLocationRequest = async (req: Request, res: Response) => {
  const request = await store.getLocationRequest(req.params.id);
  if (!request) return res.status(404).json({ error: 'Request not found' });
  if (request.status !== 'pending') return res.status(400).json({ error: 'Request already processed' });

  if (request.type === 'add') {
    if (request.latitude == null || request.longitude == null || !request.name) {
      return res.status(400).json({ error: 'Invalid add request' });
    }
  } else if (request.type === 'delete') {
    if (!request.pinId) return res.status(400).json({ error: 'Invalid delete request' });
  }

  const { updated, deletedPhotoKeys } = await store.approveLocationRequest(request);

  if (isR2Configured() && deletedPhotoKeys.length > 0) {
    await Promise.all(
      deletedPhotoKeys.map(async (key) => {
        try {
          await deleteObject(key);
        } catch (err) {
          console.warn(
            JSON.stringify({
              event: 'r2_delete_failed',
              key,
              message: err instanceof Error ? err.message : 'Unknown error',
            })
          );
        }
      })
    );
  }

  return res.status(200).json({ request: updated });
};

export const rejectLocationRequest = async (req: Request, res: Response) => {
  const request = await store.getLocationRequest(req.params.id);
  if (!request) return res.status(404).json({ error: 'Request not found' });
  if (request.status !== 'pending') return res.status(400).json({ error: 'Request already processed' });
  const updated = await store.updateLocationRequestStatus(request.id, 'rejected');
  return res.status(200).json({ request: updated });
};
