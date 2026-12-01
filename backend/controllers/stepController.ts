import { randomUUID } from 'crypto';
import { Request, Response } from 'express';
import { store } from '../store';
import { readBoundedString } from '../utils/validation';

const MAX_STEP_ENTRIES = 100;
const MAX_STEP_ID_LENGTH = 80;
const MAX_TITLE_LENGTH = 200;
const MAX_OBJECT_KEY_LENGTH = 500;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const UPLOAD_EXPIRES_IN = 300;
const STEP_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;
const OBJECT_KEY_PATTERN = /^pins\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.[a-z0-9]+$/;

const CONTENT_TYPE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

type StoredDetail = {
  title?: string;
  photoUri?: string;
  photoKey?: string;
};

type StepState = {
  details: Record<string, StoredDetail>;
  customSteps: string[];
  stepOrder: string[];
};

const readStepKey = (value: unknown): string | null => {
  const result = readBoundedString(value, MAX_STEP_ID_LENGTH);
  if (!result.ok || !result.value || !STEP_KEY_PATTERN.test(result.value)) return null;
  return result.value;
};

const readObjectKey = (value: unknown): string | null => {
  const result = readBoundedString(value, MAX_OBJECT_KEY_LENGTH);
  if (!result.ok || !result.value || !OBJECT_KEY_PATTERN.test(result.value)) return null;
  return result.value;
};

const readPhotoSize = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_PHOTO_BYTES
    ? value
    : null;

const readStepKeyList = (value: unknown): string[] | null => {
  if (!Array.isArray(value) || value.length > MAX_STEP_ENTRIES) return null;

  const keys: string[] = [];
  for (const item of value) {
    const key = readStepKey(item);
    if (!key || keys.includes(key)) return null;
    keys.push(key);
  }
  return keys;
};

const buildState = (pinId: string): StepState => {
  const steps = store.getPinSteps(pinId);
  const photos = store.getPinPhotos(pinId);

  const photoByStep = new Map(photos.map((photo) => [photo.stepKey, photo]));
  const details: Record<string, StoredDetail> = {};

  for (const step of steps) {
    const detail: StoredDetail = {};
    if (step.title) detail.title = step.title;

    const photo = photoByStep.get(step.stepKey);
    if (photo) {
      detail.photoKey = photo.objectKey;
      detail.photoUri = photo.url;
    }
    details[step.stepKey] = detail;
  }

  for (const photo of photos) {
    if (details[photo.stepKey]) continue;
    details[photo.stepKey] = { photoKey: photo.objectKey, photoUri: photo.url };
  }

  return {
    details,
    customSteps: steps.filter((step) => step.custom).map((step) => step.stepKey),
    stepOrder: steps.map((step) => step.stepKey),
  };
};

export const getPinSteps = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  if (!store.getPin(pinId)) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  return res.status(200).json({ state: buildState(pinId) });
};

export const savePinSteps = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  if (!store.getPin(pinId)) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const customSteps = readStepKeyList(req.body?.customSteps);
  const stepOrder = readStepKeyList(req.body?.stepOrder);
  const rawDetails = req.body?.details;

  if (!customSteps || !stepOrder || !rawDetails || typeof rawDetails !== 'object' || Array.isArray(rawDetails)) {
    return res.status(400).json({ error: 'Invalid step state' });
  }

  const details: Record<string, { title?: string; photoKey?: string }> = {};
  for (const [rawKey, rawDetail] of Object.entries(rawDetails as Record<string, unknown>)) {
    const stepKey = readStepKey(rawKey);
    if (!stepKey || !rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) {
      return res.status(400).json({ error: 'Invalid step details' });
    }

    const candidate = rawDetail as Record<string, unknown>;
    const titleResult = readBoundedString(candidate.title, MAX_TITLE_LENGTH);
    const photoKey = readObjectKey(candidate.photoKey);
    if (!titleResult.ok || (candidate.photoKey !== undefined && !photoKey)) {
      return res.status(400).json({ error: 'Invalid step details' });
    }

    details[stepKey] = {};
    if (titleResult.value) details[stepKey].title = titleResult.value;
    if (photoKey) details[stepKey].photoKey = photoKey;
  }

  const keys: string[] = [];
  for (const key of [...stepOrder, ...customSteps, ...Object.keys(details)]) {
    if (!keys.includes(key)) keys.push(key);
  }
  if (keys.length > MAX_STEP_ENTRIES) {
    return res.status(400).json({ error: 'Too many steps' });
  }

  const photoKeys = Object.values(details)
    .map((detail) => detail.photoKey)
    .filter((key): key is string => Boolean(key));
  const existingPhotos = store.getPinPhotos(pinId);

  if (photoKeys.some((key) => !existingPhotos.some((photo) => photo.objectKey === key))) {
    return res.status(400).json({ error: 'A referenced photo does not belong to this pin' });
  }

  store.savePinStepsAndPrune(pinId, keys, details, customSteps);
  return res.status(200).json({ state: buildState(pinId) });
};

export const createPhotoUpload = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  const stepKey = readStepKey(req.body?.stepKey);
  const contentType = req.body?.contentType;
  const extension = typeof contentType === 'string' ? CONTENT_TYPE_EXTENSIONS[contentType] : undefined;
  const size = readPhotoSize(req.body?.size);

  if (!stepKey || !extension || size == null) {
    return res.status(400).json({ error: 'stepKey, contentType and size are invalid' });
  }
  if (!store.getPin(pinId)) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const key = `pins/${pinId}/${stepKey}-${randomUUID()}.${extension}`;
  const url = `/api/uploads/${key}`;

  return res.status(201).json({
    key,
    uploadUrl: url,
    url,
    contentType,
    size,
    expiresIn: UPLOAD_EXPIRES_IN,
  });
};

export const confirmPhotoUpload = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  const stepKey = readStepKey(req.body?.stepKey);
  const key = readObjectKey(req.body?.key);
  const contentType = req.body?.contentType;
  const size = readPhotoSize(req.body?.size);

  if (
    !stepKey ||
    !key ||
    !key.startsWith(`pins/${pinId}/`) ||
    !CONTENT_TYPE_EXTENSIONS[contentType as string] ||
    size == null
  ) {
    return res.status(400).json({ error: 'Invalid photo metadata' });
  }
  if (!store.getPin(pinId)) {
    return res.status(404).json({ error: 'Pin not found' });
  }
  if (!store.hasPhotoBlob(key)) {
    return res.status(400).json({ error: 'Uploaded photo was not found in storage' });
  }

  const url = `/api/uploads/${key}`;
  store.upsertStepPhoto({
    pinId,
    stepKey,
    objectKey: key,
    url,
    contentType,
    size,
  });

  return res.status(201).json({
    photo: { key, url, contentType, size },
  });
};

export const deleteStepPhoto = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  const stepKey = readStepKey(req.params.stepKey);
  if (!stepKey) {
    return res.status(400).json({ error: 'Invalid step key' });
  }
  if (!store.getPin(pinId)) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  store.deleteStepPhoto(pinId, stepKey);
  return res.status(204).send();
};

export const putUploadedPhoto = async (req: Request, res: Response) => {
  const key = `pins/${req.params.pinId}/${req.params.fileName}`;
  if (!OBJECT_KEY_PATTERN.test(key)) {
    return res.status(400).json({ error: 'Invalid object key' });
  }
  if (!store.getPin(req.params.pinId)) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const contentType = req.get('content-type') || 'image/jpeg';
  if (!CONTENT_TYPE_EXTENSIONS[contentType]) {
    return res.status(400).json({ error: 'Unsupported content type' });
  }

  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0 || body.length > MAX_PHOTO_BYTES) {
    return res.status(400).json({ error: 'Invalid image payload' });
  }

  store.putPhotoBlob(key, body, contentType);
  return res.status(200).json({ ok: true });
};

export const getUploadedPhoto = async (req: Request, res: Response) => {
  const key = `pins/${req.params.pinId}/${req.params.fileName}`;
  const blob = store.getPhotoBlob(key);
  if (!blob) {
    return res.status(404).json({ error: 'Photo not found' });
  }

  res.setHeader('Content-Type', blob.contentType);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.status(200).send(blob.buffer);
};
