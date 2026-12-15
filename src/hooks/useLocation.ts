import { useCallback, useEffect, useState } from 'react';
import type { Coords } from '../utils/geo';

export type WebLocation = {
  coords: {
    latitude: number;
    longitude: number;
    heading: number | null;
    accuracy: number | null;
  };
  isFallback: boolean;
};

export type LocationPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

// Default coordinates in Woodland Hills (ZIP 91364/91367 area) when browser geolocation is blocked/unavailable.
const FALLBACK_COORDS: Coords = {
  latitude: 34.1728,
  longitude: -118.5994,
};

export const useLocation = () => {
  const [location, setLocation] = useState<WebLocation | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [permissionState, setPermissionState] = useState<LocationPermissionState>(() =>
    typeof navigator !== 'undefined' && 'geolocation' in navigator ? 'prompt' : 'unsupported'
  );
  const [watchAttempt, setWatchAttempt] = useState(0);

  const retryLocation = useCallback(() => {
    setWatchAttempt((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.permissions?.query) return;
    let active = true;
    let permStatus: PermissionStatus | null = null;

    const handleChange = () => {
      if (!active || !permStatus) return;
      setPermissionState(permStatus.state);
      if (permStatus.state === 'granted') {
        setWatchAttempt((prev) => prev + 1);
      }
    };

    navigator.permissions
      .query({ name: 'geolocation' })
      .then((status) => {
        if (!active) return;
        permStatus = status;
        setPermissionState(status.state);
        status.addEventListener('change', handleChange);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      permStatus?.removeEventListener('change', handleChange);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let watchId: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const applyFallback = (reason: string) => {
      if (cancelled) return;
      setLocation((prev) =>
        prev ?? {
          coords: {
            latitude: FALLBACK_COORDS.latitude,
            longitude: FALLBACK_COORDS.longitude,
            heading: null,
            accuracy: 50,
          },
          isFallback: true,
        }
      );
      setErrorMsg(reason);
    };

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setPermissionState('unsupported');
      applyFallback('Browser geolocation unavailable; using default Woodland Hills area.');
      return;
    }

    fallbackTimer = setTimeout(() => {
      applyFallback('Waiting for GPS signal; showing default Woodland Hills area.');
    }, 2000);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (cancelled) return;
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        setPermissionState('granted');
        setErrorMsg(null);
        setLocation({
          coords: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            heading: pos.coords.heading ?? null,
            accuracy: pos.coords.accuracy ?? null,
          },
          isFallback: false,
        });
      },
      (err) => {
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        if (err.code === err.PERMISSION_DENIED) {
          setPermissionState('denied');
        }
        applyFallback("Can't get your location. Showing the default area.");
      },
      {
        enableHighAccuracy: true,
        maximumAge: 5000,
        timeout: 8000,
      }
    );

    return () => {
      cancelled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (watchId !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchId);
      }
    };
  }, [watchAttempt]);

  return { location, errorMsg, permissionState, retryLocation };
};
