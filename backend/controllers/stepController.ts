import { Request, Response } from 'express';
import {
  buildPhotoKey,
  createPresignedUploadUrl,
  deleteObject,
  getPublicPhotoUrl,
  inspectUploadedObject,
  isR2Configured,
  isR2PhotoServingConfigured,
  readObject,
  UPLOAD_EXPIRES_IN,
} from '../services/r2';
import { store, type StepProposalRecord } from '../store';
import { validateImageMagicBytes } from '../utils/imageValidation';
import { logWarn } from '../utils/logger';
import { signLocalUploadToken, verifyLocalUploadToken } from '../utils/uploadToken';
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

/** New photos are never public: they are read through the API, which checks the login. */
const privatePhotoUrl = (key: string): string => `/api/files/${key}`;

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

const deleteStoredObjects = async (keys: string[]): Promise<void> => {
  for (const key of keys) store.deletePhotoBlob(key);
  if (!isR2Configured() || keys.length === 0) return;
  await Promise.all(
    keys.map(async (key) => {
      try {
        await deleteObject(key);
      } catch (err) {
        logWarn('r2_delete_failed', {
          key,
          message: err instanceof Error ? err.message : 'Unknown error',
        });
      }
    })
  );
};

const buildState = async (pinId: string): Promise<StepState> => {
  const [steps, photos] = await Promise.all([
    store.getPinSteps(pinId),
    store.getPinPhotos(pinId),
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

const toPendingChange = (p: StepProposalRecord) => ({
  id: p.id,
  stepKey: p.stepKey,
  isNewStep: p.isNewStep,
  title: p.title,
  photoUri: p.photoKey ? privatePhotoUrl(p.photoKey) : null,
  createdAt: p.createdAt,
});

export const getPinSteps = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  if (!(await store.getPin(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  // A driver sees only their own waiting changes; everyone else sees the approved version
  const mine = req.auth?.role === 'driver' ? req.auth.driverId : undefined;
  const pending =
    req.auth?.role === 'driver' || req.auth?.role === 'admin'
      ? await store.listStepProposals({ pinId, status: 'pending', driverAccountId: mine })
      : [];

  return res.status(200).json({
    state: await buildState(pinId),
    pending: pending.map(toPendingChange),
  });
};

export const savePinSteps = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  if (!(await store.getPin(pinId))) {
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
  const existingPhotos = await store.getPinPhotos(pinId);

  if (photoKeys.some((key) => !existingPhotos.some((photo) => photo.objectKey === key))) {
    return res.status(400).json({ error: 'A referenced photo does not belong to this pin' });
  }

  const staleKeys = await store.savePinStepsAndPrune(pinId, keys, details, customSteps);
  await deleteStoredObjects(staleKeys);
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
  if (!(await store.getPin(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const key = buildPhotoKey(pinId, stepKey, extension);
  const url = privatePhotoUrl(key);

  if (isR2Configured()) {
    const uploadUrl = await createPresignedUploadUrl(key, contentType, size);
    return res.status(201).json({
      key,
      uploadUrl,
      url,
      contentType,
      size,
      expiresIn: UPLOAD_EXPIRES_IN,
    });
  }

  const uploadToken = signLocalUploadToken(key, contentType, size, UPLOAD_EXPIRES_IN);
  const uploadUrl = `/api/uploads/${key}?token=${encodeURIComponent(uploadToken)}`;

  return res.status(201).json({
    key,
    uploadUrl,
    url,
    contentType,
    size,
    expiresIn: UPLOAD_EXPIRES_IN,
  });
};

/** Checks that the uploaded file exists, matches what was declared, and is really an image. */
const verifyUploadedPhoto = async (
  key: string,
  contentType: string,
  size: number
): Promise<string | null> => {
  if (isR2Configured()) {
    const inspection = await inspectUploadedObject(key);
    if (!inspection.exists) return 'Uploaded photo was not found in storage';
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
      await deleteStoredObjects([key]);
      return 'Uploaded photo size does not match metadata';
    }
    const magicCheck = validateImageMagicBytes(inspection.headerBytes ?? new Uint8Array(0), contentType);
    if (!magicCheck.ok) {
      logWarn('r2_upload_invalid_image', {
        key,
        declaredType: contentType,
        detectedType: magicCheck.detectedType,
        reason: magicCheck.reason,
      });
      await deleteStoredObjects([key]);
      return 'Invalid or corrupted image file';
    }
    return null;
  }

  const blob = store.getPhotoBlob(key);
  if (!blob) return 'Uploaded photo was not found in storage';
  if (blob.buffer.length !== size || blob.contentType !== contentType) {
    return 'Uploaded photo size or type does not match metadata';
  }
  if (!validateImageMagicBytes(blob.buffer, contentType).ok) return 'Invalid or corrupted image file';
  return null;
};

/** Admin only: the photo goes live straight away. A driver's photo goes through a proposal. */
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
  if (!(await store.getPin(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const problem = await verifyUploadedPhoto(key, contentType, size);
  if (problem) return res.status(400).json({ error: problem });

  const url = privatePhotoUrl(key);
  const { previousObjectKey } = await store.upsertStepPhoto({
    pinId,
    stepKey,
    objectKey: key,
    url,
    contentType,
    size,
  });
  if (previousObjectKey) await deleteStoredObjects([previousObjectKey]);

  return res.status(201).json({ photo: { key, url, contentType, size } });
};

const MAX_PENDING_PER_DRIVER = 10;

export const createStepProposal = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  if (req.auth?.role !== 'driver') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const stepKey = readStepKey(req.body?.stepKey);
  const isNewStep = req.body?.isNewStep === true;
  const titleResult = readBoundedString(req.body?.title, MAX_TITLE_LENGTH);
  const photoKey = req.body?.photoKey !== undefined ? readObjectKey(req.body.photoKey) : null;
  const contentType = req.body?.contentType;
  const size = readPhotoSize(req.body?.size);

  if (!stepKey || !titleResult.ok || (req.body?.photoKey !== undefined && !photoKey)) {
    return res.status(400).json({ error: 'Invalid change' });
  }
  const title = titleResult.value?.trim() || null;
  if (!title && !photoKey) {
    return res.status(400).json({ error: 'Add text or a photo to suggest' });
  }
  if (isNewStep && !title) {
    return res.status(400).json({ error: 'A new step needs some text' });
  }
  if (photoKey) {
    if (
      !photoKey.startsWith(`pins/${pinId}/`) ||
      !CONTENT_TYPE_EXTENSIONS[contentType as string] ||
      size == null
    ) {
      return res.status(400).json({ error: 'Invalid photo metadata' });
    }
  }
  if (!(await store.getPin(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }
  if ((await store.countPendingStepProposals(req.auth.driverId)) >= MAX_PENDING_PER_DRIVER) {
    return res.status(429).json({ error: 'You have too many changes waiting. Wait for the admin to review them.' });
  }
  if (photoKey) {
    const problem = await verifyUploadedPhoto(photoKey, contentType, size as number);
    if (problem) return res.status(400).json({ error: problem });
    if (await store.getStepProposalByPhotoKey(photoKey)) {
      return res.status(409).json({ error: 'That photo was already sent' });
    }
  }

  const proposal = await store.createStepProposal({
    pinId,
    stepKey,
    isNewStep,
    title,
    photoKey,
    photoContentType: photoKey ? (contentType as string) : null,
    photoSize: photoKey ? size : null,
    driverAccountId: req.auth.driverId,
  });
  return res.status(201).json({ pending: toPendingChange(proposal) });
};

/** Pending changes for the admin, with what is live now next to what was suggested. */
export const listStepProposals = async (_req: Request, res: Response) => {
  const items = await store.listStepProposals({ status: 'pending' });
  const states = new Map<string, StepState>();
  const result = [];
  for (const item of items) {
    let state = states.get(item.pinId);
    if (!state) {
      state = await buildState(item.pinId);
      states.set(item.pinId, state);
    }
    const current = state.details[item.stepKey];
    result.push({
      ...toPendingChange(item),
      pinId: item.pinId,
      pinName: item.pinName,
      building: item.building,
      floor: item.floor,
      driverName: item.driverName,
      currentTitle: current?.title ?? null,
      currentPhotoUri: current?.photoUri ?? null,
    });
  }
  return res.status(200).json({ proposals: result });
};

export const approveStepProposal = async (req: Request, res: Response) => {
  const proposal = await store.getStepProposal(req.params.id);
  if (!proposal) return res.status(404).json({ error: 'Change not found' });
  if (proposal.status !== 'pending') {
    return res.status(400).json({ error: 'This change was already reviewed' });
  }
  if (!(await store.getPin(proposal.pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const discard: string[] = [];
  if (proposal.photoKey && proposal.photoContentType && proposal.photoSize) {
    const { previousObjectKey } = await store.upsertStepPhoto({
      pinId: proposal.pinId,
      stepKey: proposal.stepKey,
      objectKey: proposal.photoKey,
      url: privatePhotoUrl(proposal.photoKey),
      contentType: proposal.photoContentType,
      size: proposal.photoSize,
    });
    if (previousObjectKey) discard.push(previousObjectKey);
  }

  const state = await buildState(proposal.pinId);
  const details: Record<string, { title?: string; photoKey?: string }> = {};
  for (const [key, detail] of Object.entries(state.details)) {
    details[key] = {};
    if (detail.title) details[key].title = detail.title;
    if (detail.photoKey) details[key].photoKey = detail.photoKey;
  }
  details[proposal.stepKey] = details[proposal.stepKey] ?? {};
  if (proposal.title) details[proposal.stepKey].title = proposal.title;

  const customSteps = [...state.customSteps];
  if (proposal.isNewStep && !customSteps.includes(proposal.stepKey)) {
    customSteps.push(proposal.stepKey);
  }
  const stepOrder = [...state.stepOrder];
  if (!stepOrder.includes(proposal.stepKey)) stepOrder.push(proposal.stepKey);

  const keys: string[] = [];
  for (const key of [...stepOrder, ...customSteps, ...Object.keys(details)]) {
    if (!keys.includes(key)) keys.push(key);
  }
  discard.push(...(await store.savePinStepsAndPrune(proposal.pinId, keys, details, customSteps)));

  const approved = await store.setStepProposalStatus(proposal.id, 'approved');
  // Approving one change rejects the others for the same step
  const rejected = await store.rejectOtherPendingProposals(proposal.pinId, proposal.stepKey, proposal.id);
  for (const other of rejected) if (other.photoKey) discard.push(other.photoKey);

  await deleteStoredObjects(Array.from(new Set(discard)));
  return res.status(200).json({ proposal: approved, rejectedOthers: rejected.length });
};

export const rejectStepProposal = async (req: Request, res: Response) => {
  const proposal = await store.getStepProposal(req.params.id);
  if (!proposal) return res.status(404).json({ error: 'Change not found' });
  if (proposal.status !== 'pending') {
    return res.status(400).json({ error: 'This change was already reviewed' });
  }
  const rejected = await store.setStepProposalStatus(proposal.id, 'rejected');
  if (proposal.photoKey) await deleteStoredObjects([proposal.photoKey]);
  return res.status(200).json({ proposal: rejected });
};

/** Serves a new photo to a signed-in user: approved photos to anyone, waiting ones only to their sender and admins. */
export const getPrivatePhoto = async (req: Request, res: Response) => {
  const key = `pins/${req.params.pinId}/${req.params.fileName}`;
  if (!OBJECT_KEY_PATTERN.test(key)) {
    return res.status(400).json({ error: 'Invalid object key' });
  }

  const approved = (await store.getPinPhotos(req.params.pinId)).find((p) => p.objectKey === key);
  let contentType = approved?.contentType;
  if (!approved) {
    const proposal = await store.getStepProposalByPhotoKey(key);
    const allowed =
      proposal?.status === 'pending' &&
      (req.auth?.role === 'admin' ||
        (req.auth?.role === 'driver' && proposal.driverAccountId === req.auth.driverId));
    if (!proposal || !allowed) return res.status(404).json({ error: 'Photo not found' });
    contentType = proposal.photoContentType ?? undefined;
  }

  let buffer: Buffer | undefined;
  if (isR2Configured()) {
    buffer = (await readObject(key))?.body;
  } else {
    buffer = store.getPhotoBlob(key)?.buffer;
  }
  if (!buffer) return res.status(404).json({ error: 'Photo not found' });

  res.setHeader('Content-Type', contentType ?? 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.status(200).send(buffer);
};

export const deleteStepPhoto = async (req: Request, res: Response) => {
  const pinId = req.params.id;
  const stepKey = readStepKey(req.params.stepKey);
  if (!stepKey) {
    return res.status(400).json({ error: 'Invalid step key' });
  }
  if (!(await store.getPin(pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  const deletedKey = await store.deleteStepPhoto(pinId, stepKey);
  if (deletedKey) {
    await deleteStoredObjects([deletedKey]);
  }
  return res.status(204).send();
};

export const putUploadedPhoto = async (req: Request, res: Response) => {
  if (isR2Configured()) {
    return res.status(400).json({ error: 'Direct R2 presigned upload is required' });
  }

  const key = `pins/${req.params.pinId}/${req.params.fileName}`;
  if (!OBJECT_KEY_PATTERN.test(key)) {
    return res.status(400).json({ error: 'Invalid object key' });
  }

  const contentType = req.get('content-type') || 'image/jpeg';
  if (!CONTENT_TYPE_EXTENSIONS[contentType]) {
    return res.status(400).json({ error: 'Unsupported content type' });
  }

  const body = req.body;
  if (!Buffer.isBuffer(body) || body.length === 0 || body.length > MAX_PHOTO_BYTES) {
    return res.status(400).json({ error: 'Invalid image payload' });
  }

  const token = typeof req.query.token === 'string' ? req.query.token : undefined;
  if (!verifyLocalUploadToken(token, key, contentType, body.length)) {
    return res.status(401).json({ error: 'Invalid or expired upload token' });
  }

  const magicCheck = validateImageMagicBytes(body, contentType);
  if (!magicCheck.ok) {
    logWarn('local_upload_invalid_image', {
      key,
      declaredType: contentType,
      detectedType: magicCheck.detectedType,
      reason: magicCheck.reason,
    });
    return res.status(400).json({ error: 'Invalid or corrupted image file' });
  }

  if (!(await store.getPin(req.params.pinId))) {
    return res.status(404).json({ error: 'Pin not found' });
  }

  store.putPhotoBlob(key, body, contentType);
  return res.status(200).json({ ok: true });
};

export const getUploadedPhoto = async (req: Request, res: Response) => {
  const key = `pins/${req.params.pinId}/${req.params.fileName}`;
  if (!OBJECT_KEY_PATTERN.test(key)) {
    return res.status(400).json({ error: 'Invalid object key' });
  }
  if (isR2PhotoServingConfigured()) {
    return res.redirect(302, getPublicPhotoUrl(key));
  }
  const blob = store.getPhotoBlob(key);
  if (!blob) {
    return res.status(404).json({ error: 'Photo not found' });
  }

  res.setHeader('Content-Type', blob.contentType);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  return res.status(200).send(blob.buffer);
};
