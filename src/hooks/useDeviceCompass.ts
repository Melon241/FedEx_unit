import { useCallback, useEffect, useState } from 'react';

type DeviceOrientationWithWebkit = DeviceOrientationEvent & {
  webkitCompassHeading?: number;
};

type DeviceOrientationStatic = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

const normalizeHeading = (deg: number): number => ((deg % 360) + 360) % 360;

export const useDeviceCompass = (enabled: boolean) => {
  const [heading, setHeading] = useState<number | null>(null);

  const requestPermission = useCallback(async (): Promise<boolean> => {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      return false;
    }
    const ctor = DeviceOrientationEvent as DeviceOrientationStatic;
    if (typeof ctor.requestPermission === 'function') {
      try {
        const result = await ctor.requestPermission();
        return result === 'granted';
      } catch {
        return false;
      }
    }
    return true;
  }, []);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setHeading(null);
      return;
    }

    const handleOrientation = (event: Event) => {
      const e = event as DeviceOrientationWithWebkit;
      if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
        setHeading(normalizeHeading(e.webkitCompassHeading));
        return;
      }
      if (e.absolute && typeof e.alpha === 'number' && Number.isFinite(e.alpha)) {
        setHeading(normalizeHeading(360 - e.alpha));
      }
    };

    window.addEventListener('deviceorientationabsolute', handleOrientation, true);
    window.addEventListener('deviceorientation', handleOrientation, true);

    return () => {
      window.removeEventListener('deviceorientationabsolute', handleOrientation, true);
      window.removeEventListener('deviceorientation', handleOrientation, true);
    };
  }, [enabled]);

  return { heading, requestPermission };
};
