import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';

export type StepDetail = {
  title?: string;
  photoUri?: string;
};

type PinStepState = {
  details: Record<string, StepDetail>;
  customSteps: string[];
};

const STORAGE_PREFIX = 'pin-step-details:';
const PHOTO_DIRECTORY = 'pin-photos';
const PERSIST_DEBOUNCE_MS = 300;

const storageKey = (pinId: string) => `${STORAGE_PREFIX}${pinId}`;

const safeSegment = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '_');

const getPhotoDirectory = (pinId: string) =>
  new Directory(Paths.document, PHOTO_DIRECTORY, safeSegment(pinId));

const emptyState = (): PinStepState => ({ details: {}, customSteps: [] });

const parseStoredState = (raw: string): PinStepState => {
  const parsed = JSON.parse(raw) as unknown;

  if (!parsed || typeof parsed !== 'object') return emptyState();

  // Older versions stored the details map directly, without custom steps.
  if (!('details' in parsed)) {
    return { details: parsed as Record<string, StepDetail>, customSteps: [] };
  }

  const candidate = parsed as Partial<PinStepState>;
  return {
    details:
      candidate.details && typeof candidate.details === 'object' ? candidate.details : {},
    customSteps: Array.isArray(candidate.customSteps)
      ? candidate.customSteps.filter((id): id is string => typeof id === 'string')
      : [],
  };
};

export const usePinStepDetails = (pinId: string) => {
  const [state, setState] = useState<PinStepState>(emptyState);
  const [ready, setReady] = useState(false);
  const stateRef = useRef<PinStepState>(emptyState());
  const readyRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    readyRef.current = ready;
  }, [ready]);

  useEffect(() => {
    let cancelled = false;

    setReady(false);
    setState(emptyState());
    stateRef.current = emptyState();

    AsyncStorage.getItem(storageKey(pinId))
      .then((raw) => {
        if (cancelled) return;
        if (raw) {
          try {
            setState(parseStoredState(raw));
          } catch {
            setState(emptyState());
          }
        }
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setState(emptyState());
        setReady(true);
      });

    return () => {
      cancelled = true;
      // Flush pending edits when the pin changes or the screen unmounts.
      if (readyRef.current) {
        AsyncStorage.setItem(storageKey(pinId), JSON.stringify(stateRef.current)).catch((err) => {
          console.warn('Could not save step details', err);
        });
      }
    };
  }, [pinId]);

  // Persist changes shortly after they happen so typing feels instant.
  useEffect(() => {
    if (!ready) return;
    const timeout = setTimeout(() => {
      AsyncStorage.setItem(storageKey(pinId), JSON.stringify(state)).catch((err) => {
        console.warn('Could not save step details', err);
      });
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
    setState((prev) => ({
      ...prev,
      details: {
        ...prev.details,
        [stepKey]: { ...(prev.details[stepKey] ?? {}), title },
      },
    }));
  }, []);

  const resetTitle = useCallback((stepKey: string) => {
    setState((prev) => {
      const current = prev.details[stepKey];
      if (!current) return prev;
      const nextDetail: StepDetail = { ...current };
      delete nextDetail.title;
      return { ...prev, details: { ...prev.details, [stepKey]: nextDetail } };
    });
  }, []);

  const addStep = useCallback(() => {
    const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setState((prev) => {
      const next: PinStepState = {
        ...prev,
        customSteps: [...prev.customSteps, id],
      };
      stateRef.current = next;
      return next;
    });
    return id;
  }, []);

  const removeStep = useCallback((stepKey: string) => {
    const photoUri = stateRef.current.details[stepKey]?.photoUri;

    setState((prev) => {
      if (!prev.customSteps.includes(stepKey)) return prev;
      const nextDetails = { ...prev.details };
      delete nextDetails[stepKey];
      const next: PinStepState = {
        details: nextDetails,
        customSteps: prev.customSteps.filter((id) => id !== stepKey),
      };
      stateRef.current = next;
      return next;
    });

    if (photoUri) {
      try {
        const file = new File(photoUri);
        if (file.exists) file.delete();
      } catch (err) {
        console.warn('Could not delete step photo', err);
      }
    }
  }, []);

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

      const directory = getPhotoDirectory(pinId);
      if (!directory.exists) {
        directory.create({ intermediates: true, idempotent: true });
      }

      const destination = new File(directory, `${safeSegment(stepKey)}-${Date.now()}.jpg`);

      const source = new File(asset.uri);
      await source.copy(destination);

      const previousUri = stateRef.current.details[stepKey]?.photoUri;

      setState((prev) => {
        const next: PinStepState = {
          ...prev,
          details: {
            ...prev.details,
            [stepKey]: { ...(prev.details[stepKey] ?? {}), photoUri: destination.uri },
          },
        };
        stateRef.current = next;
        return next;
      });

      // Remove the replaced photo after the new one is on disk. Unique file
      // names also force React Native's Image cache to show the new picture.
      if (previousUri && previousUri !== destination.uri) {
        try {
          const previousFile = new File(previousUri);
          if (previousFile.exists) previousFile.delete();
        } catch (err) {
          console.warn('Could not delete replaced step photo', err);
        }
      }

      return destination.uri;
    },
    [pinId]
  );

  const removePhoto = useCallback((stepKey: string) => {
    const uri = stateRef.current.details[stepKey]?.photoUri;

    setState((prev) => {
      const current = prev.details[stepKey];
      if (!current?.photoUri) return prev;
      const next: PinStepState = {
        ...prev,
        details: {
          ...prev.details,
          [stepKey]: { ...current, photoUri: undefined },
        },
      };
      stateRef.current = next;
      return next;
    });

    if (uri) {
      try {
        const file = new File(uri);
        if (file.exists) file.delete();
      } catch (err) {
        console.warn('Could not delete step photo', err);
      }
    }
  }, []);

  return {
    ready,
    customSteps: state.customSteps,
    getTitle,
    getPhotoUri,
    setTitle,
    resetTitle,
    addStep,
    removeStep,
    capturePhoto,
    removePhoto,
  };
};
