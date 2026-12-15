import { useCallback, useEffect, useRef, useState } from 'react';
import {
  confirmPhotoUpload,
  createPhotoUpload,
  createStepProposal,
  deleteStepPhoto,
  getStepState,
  saveStepState,
  type PendingChange,
  type StepState,
} from '../api/steps';

export type StepDetail = {
  title?: string;
  photoUri?: string;
  photoKey?: string;
};

type PinStepState = StepState;

const PERSIST_DEBOUNCE_MS = 300;
const MAX_TITLE_LENGTH = 200;
const MAX_STEP_ENTRIES = 100;
const MAX_STEP_ID_LENGTH = 80;
const MAX_URI_LENGTH = 1000;
const MAX_OBJECT_KEY_LENGTH = 500;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const emptyState = (): PinStepState => ({ details: {}, customSteps: [], stepOrder: [] });

const isSafePhotoUri = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAX_URI_LENGTH &&
  (value.startsWith('https://') || value.startsWith('http://') || value.startsWith('/api/uploads/') || value.startsWith('/api/files/'));

const readStrings = (value: unknown, maxLength: number): string[] =>
  Array.isArray(value)
    ? value
        .filter(
          (item): item is string =>
            typeof item === 'string' && item.length > 0 && item.length <= maxLength
        )
        .slice(0, MAX_STEP_ENTRIES)
    : [];

const sanitizeState = (value: unknown): PinStepState => {
  if (!value || typeof value !== 'object') return emptyState();

  const candidate = value as Partial<PinStepState>;
  const details: Record<string, StepDetail> = {};

  if (candidate.details && typeof candidate.details === 'object' && !Array.isArray(candidate.details)) {
    for (const [key, entry] of Object.entries(candidate.details)) {
      if (Object.keys(details).length >= MAX_STEP_ENTRIES) break;
      if (!key || key.length > MAX_STEP_ID_LENGTH || !entry || typeof entry !== 'object') continue;

      const item = entry as Record<string, unknown>;
      const detail: StepDetail = {};
      if (typeof item.title === 'string' && item.title.length <= MAX_TITLE_LENGTH) {
        detail.title = item.title;
      }
      if (isSafePhotoUri(item.photoUri)) detail.photoUri = item.photoUri;
      if (typeof item.photoKey === 'string' && item.photoKey.length <= MAX_OBJECT_KEY_LENGTH) {
        detail.photoKey = item.photoKey;
      }
      if (detail.title !== undefined || detail.photoUri !== undefined || detail.photoKey !== undefined) {
        details[key] = detail;
      }
    }
  }

  return {
    details,
    customSteps: readStrings(candidate.customSteps, MAX_STEP_ID_LENGTH),
    stepOrder: readStrings(candidate.stepOrder, MAX_STEP_ID_LENGTH),
  };
};

export const usePinStepDetails = (pinId: string, role: 'admin' | 'driver' = 'admin') => {
  // Drivers never save steps themselves; they send suggestions for an admin to approve
  const canEdit = role === 'admin';
  const [state, setState] = useState<PinStepState>(emptyState);
  const [pending, setPending] = useState<PendingChange[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stateRef = useRef<PinStepState>(emptyState());
  const skipPersistRef = useRef(false);
  const persistEnabledRef = useRef(true);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    let cancelled = false;

    setReady(false);
    setError(null);
    setState(emptyState());
    stateRef.current = emptyState();
    skipPersistRef.current = false;
    persistEnabledRef.current = canEdit;

    getStepState(pinId)
      .then((loaded) => {
        if (cancelled) return;
        skipPersistRef.current = true;
        setState(sanitizeState(loaded.state));
        setPending(loaded.pending);
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        persistEnabledRef.current = false;
        setError('Could not load saved steps. Check your connection and try again.');
        setReady(true);
      });

    return () => {
      cancelled = true;
    };
  }, [pinId, canEdit]);

  useEffect(() => {
    if (!ready || !persistEnabledRef.current) return;
    if (skipPersistRef.current) {
      skipPersistRef.current = false;
      return;
    }

    const timeout = setTimeout(() => {
      saveStepState(pinId, state)
        .then(() => setError(null))
        .catch(() => setError('Could not save step changes.'));
    }, PERSIST_DEBOUNCE_MS);

    return () => clearTimeout(timeout);
  }, [state, pinId, ready]);

  const getTitle = useCallback(
    (stepKey: string, fallback: string) => state.details[stepKey]?.title ?? fallback,
    [state.details]
  );

  const getPhotoUri = useCallback(
    (stepKey: string) => state.details[stepKey]?.photoUri,
    [state.details]
  );

  const setTitle = useCallback((stepKey: string, title: string) => {
    setState((prev) => {
      const next: PinStepState = {
        ...prev,
        details: {
          ...prev.details,
          [stepKey]: { ...(prev.details[stepKey] ?? {}), title },
        },
      };
      stateRef.current = next;
      return next;
    });
  }, []);

  const resetTitle = useCallback((stepKey: string) => {
    setState((prev) => {
      const current = prev.details[stepKey];
      if (!current) return prev;
      const nextDetail: StepDetail = { ...current };
      delete nextDetail.title;
      const next: PinStepState = {
        ...prev,
        details: { ...prev.details, [stepKey]: nextDetail },
      };
      stateRef.current = next;
      return next;
    });
  }, []);

  const addStep = useCallback(() => {
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setState((prev) => {
      const next: PinStepState = {
        ...prev,
        customSteps: [...prev.customSteps, id],
        stepOrder: [...prev.stepOrder, id],
      };
      stateRef.current = next;
      return next;
    });
    return id;
  }, []);

  const syncStepOrder = useCallback((keys: string[]) => {
    setState((prev) => {
      const known = new Set(keys);
      const kept = prev.stepOrder.filter((key) => known.has(key));
      const missing = keys.filter((key) => !kept.includes(key));
      if (kept.length === prev.stepOrder.length && missing.length === 0) return prev;
      const next: PinStepState = { ...prev, stepOrder: [...kept, ...missing] };
      stateRef.current = next;
      return next;
    });
  }, []);

  const moveStep = useCallback((stepKey: string, direction: -1 | 1) => {
    setState((prev) => {
      const index = prev.stepOrder.indexOf(stepKey);
      if (index < 0) return prev;
      const nextIndex = index + direction;
      if (nextIndex < 0 || nextIndex >= prev.stepOrder.length) return prev;
      const stepOrder = [...prev.stepOrder];
      const [moved] = stepOrder.splice(index, 1);
      stepOrder.splice(nextIndex, 0, moved);
      const next: PinStepState = { ...prev, stepOrder };
      stateRef.current = next;
      return next;
    });
  }, []);

  const removeStep = useCallback(
    (stepKey: string) => {
      const photoKey = stateRef.current.details[stepKey]?.photoKey;

      setState((prev) => {
        if (!prev.customSteps.includes(stepKey)) return prev;
        const nextDetails = { ...prev.details };
        delete nextDetails[stepKey];
        const next: PinStepState = {
          ...prev,
          details: nextDetails,
          customSteps: prev.customSteps.filter((id) => id !== stepKey),
          stepOrder: prev.stepOrder.filter((id) => id !== stepKey),
        };
        stateRef.current = next;
        return next;
      });

      if (photoKey) {
        void deleteStepPhoto(pinId, stepKey).catch(() => {
          setError('Could not remove a stored photo.');
        });
      }
    },
    [pinId]
  );

const MAX_PHOTO_DIMENSION = 1920;
const COMPRESS_THRESHOLD_BYTES = 1_500_000;

const compressImageIfNeeded = async (file: File): Promise<File> => {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return file;
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxDim = Math.max(bitmap.width, bitmap.height);
    if (maxDim <= MAX_PHOTO_DIMENSION && file.size <= COMPRESS_THRESHOLD_BYTES) {
      bitmap.close();
      return file;
    }

    const scale = maxDim > MAX_PHOTO_DIMENSION ? MAX_PHOTO_DIMENSION / maxDim : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.82)
    );
    if (!blob || blob.size >= file.size) {
      return file;
    }
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
};

  /** Compresses the photo and sends it to storage. It is not attached to a step yet. */
  const uploadToStorage = useCallback(
    async (stepKey: string, rawFile: File) => {
      const file = await compressImageIfNeeded(rawFile);
      const contentType = CONTENT_TYPES.has(file.type) ? file.type : 'image/jpeg';
      const size = file.size;
      if (size <= 0 || size > MAX_PHOTO_BYTES) {
        throw new Error('The photo must be under 10 MB.');
      }

      const upload = await createPhotoUpload(pinId, { stepKey, contentType, size });
      const response = await fetch(upload.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        body: file,
      });
      if (!response.ok) {
        throw new Error('Could not upload the photo. Please try again.');
      }
      return { key: upload.key, contentType, size };
    },
    [pinId]
  );

  const uploadPhotoFile = useCallback(
    async (stepKey: string, rawFile: File) => {
      const uploaded = await uploadToStorage(stepKey, rawFile);
      const photo = await confirmPhotoUpload(pinId, { stepKey, ...uploaded });

      setState((prev) => {
        const next: PinStepState = {
          ...prev,
          details: {
            ...prev.details,
            [stepKey]: {
              ...(prev.details[stepKey] ?? {}),
              photoUri: photo.url,
              photoKey: photo.key,
            },
          },
        };
        stateRef.current = next;
        return next;
      });

      return photo.url;
    },
    [pinId, uploadToStorage]
  );

  /** Driver: send a text and/or photo change for an admin to review. Nothing goes live. */
  const suggestChange = useCallback(
    async (input: { stepKey: string; isNewStep?: boolean; title?: string; photo?: File }) => {
      const uploaded = input.photo ? await uploadToStorage(input.stepKey, input.photo) : null;
      const change = await createStepProposal(pinId, {
        stepKey: input.stepKey,
        isNewStep: input.isNewStep,
        title: input.title,
        ...(uploaded
          ? { photoKey: uploaded.key, contentType: uploaded.contentType, size: uploaded.size }
          : {}),
      });
      setPending((prev) => [...prev, change]);
      return change;
    },
    [pinId, uploadToStorage]
  );

  const removePhoto = useCallback(
    (stepKey: string) => {
      const detail = stateRef.current.details[stepKey];
      if (!detail?.photoUri) return;

      setState((prev) => {
        const current = prev.details[stepKey];
        if (!current?.photoUri) return prev;
        const nextDetail: StepDetail = { ...current };
        delete nextDetail.photoUri;
        delete nextDetail.photoKey;
        const next: PinStepState = {
          ...prev,
          details: { ...prev.details, [stepKey]: nextDetail },
        };
        stateRef.current = next;
        return next;
      });

      if (detail.photoKey) {
        void deleteStepPhoto(pinId, stepKey).catch(() => {
          setError('Could not remove a stored photo.');
        });
      }
    },
    [pinId]
  );

  return {
    ready,
    error,
    customSteps: state.customSteps,
    stepOrder: state.stepOrder,
    getTitle,
    getPhotoUri,
    setTitle,
    resetTitle,
    addStep,
    syncStepOrder,
    moveStep,
    removeStep,
    uploadPhotoFile,
    removePhoto,
    pending,
    suggestChange,
  };
};
