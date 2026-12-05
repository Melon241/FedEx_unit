import { Request, Response } from 'express';
import { prisma } from '../database/prisma';
import {
  buildPhotoKey,
  createPresignedUploadUrl,
  deleteObject,
  getPublicPhotoUrl,
  inspectUploadedObject,
  isR2Configured,
  isR2PhotoServingConfigured,
  UPLOAD_EXPIRES_IN,
} from '../services/r2';
import { validateImageMagicBytes } from '../utils/imageValidation';
import { logWarn } from '../utils/logger';
import { readBoundedString } from '../utils/validation';

const MAX_STEP_ENTRIES = 100;
const MAX_STEP_ID_LENGTH = 80;
const MAX_TITLE_LENGTH = 200;
const MAX_OBJECT_KEY_LENGTH = 500;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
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

const buildState = async (pinId: string): Promise<StepState> => {
  const [steps, photos] = await Promise.all([
    prisma.pinStep.findMany({ where: { pinId }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] }),
    prisma.stepPhoto.findMany({ where: { pinId } }),
  ]);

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

const pinExists = async (pinId: string): Promise<boolean> =>
  (await prisma.pin.count({ where: { id: pinId } })) > 0;

const deletePhotoObjects = async (keys: string[]): Promise<void> => {
  if (!isR2Configured()) return;

  await Promise.all(
    keys.map(async (key) => {
      try {
        await deleteObject(key);
      } catch (error) {
        logWarn('r2_delete_failed', {
          key,
          message: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    })
  );
};

export const getPinSteps = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  if (!(await pinExists(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  return res.status(200).json({ state: await buildState(pinId) });
};

export const savePinSteps = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  if (!(await pinExists(pinId))) {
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
  const [existingSteps, existingPhotos] = await Promise.all([
    prisma.pinStep.findMany({ where: { pinId }, select: { stepKey: true } }),
    prisma.stepPhoto.findMany({ where: { pinId } }),
  ]);

  if (photoKeys.some((key) => !existingPhotos.some((photo) => photo.objectKey === key))) {
    return res.status(400).json({ error: 'A referenced photo does not belong to this pin' });
  }

  const keptKeys = new Set(keys);
  const removedKeys = existingSteps
    .map((step) => step.stepKey)
    .filter((key) => !keptKeys.has(key));
  const referencedPhotoKeys = new Set(photoKeys);
  const stalePhotos = existingPhotos.filter(
    (photo) => removedKeys.includes(photo.stepKey) || !referencedPhotoKeys.has(photo.objectKey)
  );

  await prisma.$transaction(async (tx) => {
    for (const [index, stepKey] of keys.entries()) {
      const detail = details[stepKey];
      const data = {
        title: detail?.title ?? null,
        custom: customSteps.includes(stepKey),
        position: index,
      };

      await tx.pinStep.upsert({
        where: { pinId_stepKey: { pinId, stepKey } },
        create: { pinId, stepKey, ...data },
        update: data,
      });
    }

    if (removedKeys.length > 0) {
      await tx.pinStep.deleteMany({ where: { pinId, stepKey: { in: removedKeys } } });
    }
    if (stalePhotos.length > 0) {
      await tx.stepPhoto.deleteMany({ where: { id: { in: stalePhotos.map((photo) => photo.id) } } });
    }
  });

  await deletePhotoObjects(stalePhotos.map((photo) => photo.objectKey));
  return res.status(200).json({ state: await buildState(pinId) });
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
  if (!(await pinExists(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }
  if (!isR2Configured()) {
    return res.status(503).json({ error: 'Photo storage is not configured' });
  }
  if (!isR2PhotoServingConfigured()) {
    return res.status(503).json({ error: 'Photo storage public URL is not configured' });
  }

  const key = buildPhotoKey(pinId, stepKey, extension);
  const uploadUrl = await createPresignedUploadUrl(key, contentType, size);

  return res.status(201).json({
    key,
    uploadUrl,
    url: getPublicPhotoUrl(key),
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

  if (!stepKey || !key || !key.startsWith(`pins/${pinId}/`) || !CONTENT_TYPE_EXTENSIONS[contentType as string] || size == null) {
    return res.status(400).json({ error: 'Invalid photo metadata' });
  }
  if (!(await pinExists(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }
  if (!isR2Configured()) {
    return res.status(503).json({ error: 'Photo storage is not configured' });
  }

  const inspection = await inspectUploadedObject(key);
  if (!inspection.exists) {
    return res.status(400).json({ error: 'Uploaded photo was not found in storage' });
  }

  if (
    inspection.contentLength == null ||
    inspection.contentLength <= 0 ||
    inspection.contentLength > MAX_PHOTO_BYTES ||
    inspection.contentLength !== size
  ) {
    logWarn('r2_upload_size_mismatch', {
      key,
      expectedSize: size,
      actualSize: inspection.contentLength ?? null,
    });
    await deletePhotoObjects([key]);
    return res.status(400).json({ error: 'Uploaded photo size does not match metadata' });
  }

  const magicCheck = validateImageMagicBytes(
    inspection.headerBytes ?? new Uint8Array(0),
    contentType
  );
  if (!magicCheck.ok) {
    logWarn('r2_upload_invalid_image', {
      key,
      declaredType: contentType,
      detectedType: magicCheck.detectedType,
      reason: magicCheck.reason,
    });
    await deletePhotoObjects([key]);
    return res.status(400).json({ error: 'Invalid or corrupted image file' });
  }

  const previous = await prisma.stepPhoto.findUnique({ where: { pinId_stepKey: { pinId, stepKey } } });
  const url = getPublicPhotoUrl(key);

  await prisma.stepPhoto.upsert({
    where: { pinId_stepKey: { pinId, stepKey } },
    create: { pinId, stepKey, objectKey: key, url, contentType, size },
    update: { objectKey: key, url, contentType, size },
  });

  if (previous && previous.objectKey !== key) {
    await deletePhotoObjects([previous.objectKey]);
  }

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
  if (!(await pinExists(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const photo = await prisma.stepPhoto.findUnique({ where: { pinId_stepKey: { pinId, stepKey } } });
  if (!photo) return res.status(204).send();

  await prisma.stepPhoto.delete({ where: { id: photo.id } });
  await deletePhotoObjects([photo.objectKey]);
  return res.status(204).send();
};
