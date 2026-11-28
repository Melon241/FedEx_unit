import { useCallback, useEffect, useRef, useState } from 'react';
import * as ImagePicker from 'expo-image-picker';
import { File, UploadType } from 'expo-file-system';
import {
  confirmPhotoUpload,
  createPhotoUpload,
  deleteStepPhoto,
  getStepState,
  saveStepState,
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
  (value.startsWith('https://') || value.startsWith('http://'));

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

export const usePinStepDetails = (pinId: string) => {
  const [state, setState] = useState<PinStepState>(emptyState);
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
    persistEnabledRef.current = true;

    getStepState(pinId)
      .then((loaded) => {
        if (cancelled) return;
        skipPersistRef.current = true;
        setState(sanitizeState(loaded));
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
  }, [pinId]);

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

  const capturePhoto = useCallback(
    async (stepKey: string) => {
      const permission = await ImagePicker.requestCameraPermissionsAsync();
      if (!permission.granted) {
        throw new Error('Camera permission is required to attach a picture.');
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.7,
        allowsEditing: false,
      });

      if (result.canceled) return null;

      const asset = result.assets?.[0];
      if (!asset?.uri) return null;

      const contentType = CONTENT_TYPES.has(asset.mimeType ?? '') ? asset.mimeType! : 'image/jpeg';
      const source = new File(asset.uri);
      const size = source.info().size ?? 0;
      if (size <= 0 || size > MAX_PHOTO_BYTES) {
        throw new Error('The photo is too large. Please try again.');
      }

      const upload = await createPhotoUpload(pinId, { stepKey, contentType, size });
      const response = await source.upload(upload.uploadUrl, {
        httpMethod: 'PUT',
        uploadType: UploadType.BINARY_CONTENT,
        mimeType: contentType,
        headers: { 'Content-Type': contentType },
      });

      if (response.status < 200 || response.status >= 300) {
        throw new Error('Could not upload the photo. Please try again.');
      }

      const photo = await confirmPhotoUpload(pinId, {
        stepKey,
        key: upload.key,
        contentType,
        size,
      });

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

      try {
        if (source.exists) source.delete();
      } catch {
        setError('Photo uploaded, but the temporary file could not be cleaned up.');
      }

      return photo.url;
    },
    [pinId]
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
    capturePhoto,
    removePhoto,
  };
};
