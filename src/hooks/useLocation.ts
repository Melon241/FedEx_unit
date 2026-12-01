import { useEffect, useState } from 'react';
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

// Default coordinates in Woodland Hills (ZIP 91364/91367 area) when browser geolocation is blocked/unavailable.
const FALLBACK_COORDS: Coords = {
  latitude: 34.1728,
  longitude: -118.5994,
};

export const useLocation = () => {
  const [location, setLocation] = useState<WebLocation | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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
      () => {
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimer = null;
        }
        applyFallback('Location access denied or unavailable; using default area.');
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
  }, []);

  return { location, errorMsg };
};
