import { useCallback, useEffect, useRef, useState } from 'react';

type DeviceOrientationWithWebkit = DeviceOrientationEvent & {
  webkitCompassHeading?: number;
};

type DeviceOrientationStatic = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

export type CompassStatus = 'off' | 'waiting' | 'working' | 'denied' | 'unavailable';

const RAD = Math.PI / 180;
const WAIT_FOR_FIRST_READING_MS = 3000;
const MIN_CHANGE_DEGREES = 1.5;
const SMOOTHING = 0.35;

const normalizeHeading = (deg: number): number => ((deg % 360) + 360) % 360;

/** Shortest signed turn from one heading to another, in degrees (-180 to 180). */
const turnBetween = (from: number, to: number): number => ((to - from + 540) % 360) - 180;

/**
 * Compass heading from the absolute alpha, beta and gamma angles (Android and other browsers
 * without webkitCompassHeading). Reading only alpha is correct when the phone lies flat, but wrong
 * when it is held upright for walking. So this follows the top edge when the phone is flat and the
 * back of the phone when it is upright. Both agree at a 45 degree tilt, so the heading does not jump.
 */
export const headingFromOrientation = (alpha: number, beta: number, gamma: number): number => {
  const cX = Math.cos(beta * RAD);
  const sX = Math.sin(beta * RAD);
  const cY = Math.cos(gamma * RAD);
  const sY = Math.sin(gamma * RAD);
  const cZ = Math.cos(alpha * RAD);
  const sZ = Math.sin(alpha * RAD);

  // Top edge of the phone (device Y axis) and the direction out of the screen (device Z axis),
  // as East / North / Up components
  const topEast = -cX * sZ;
  const topNorth = cZ * cX;
  const screenEast = cY * sZ * sX + cZ * sY;
  const screenNorth = sZ * sY - cZ * cY * sX;
  const screenUp = cX * cY;

  const flat = Math.abs(screenUp) > Math.SQRT1_2;
  const east = flat ? topEast : -screenEast;
  const north = flat ? topNorth : -screenNorth;
  // Face-up uses the top edge. Face-down flips it, which is rare and not worth special handling.
  return normalizeHeading(Math.atan2(east, north) / RAD);
};

export const useDeviceCompass = (enabled: boolean) => {
  const [heading, setHeading] = useState<number | null>(null);
  const [status, setStatus] = useState<CompassStatus>('off');
  const latest = useRef<number | null>(null);
  const denied = useRef(false);

  const requestPermission = useCallback(async (): Promise<boolean> => {
    denied.current = false;
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      return false;
    }
    const ctor = DeviceOrientationEvent as DeviceOrientationStatic;
    if (typeof ctor.requestPermission === 'function') {
      try {
        const result = await ctor.requestPermission();
        denied.current = result !== 'granted';
        return result === 'granted';
      } catch {
        denied.current = true;
        return false;
      }
    }
    return true;
  }, []);

  useEffect(() => {
    latest.current = null;
    if (!enabled || typeof window === 'undefined') {
      setHeading(null);
      setStatus('off');
      return;
    }

    if (denied.current) {
      setStatus('denied');
      return;
    }
    if (typeof DeviceOrientationEvent === 'undefined') {
      setStatus('unavailable');
      return;
    }
    setStatus('waiting');

    const accept = (raw: number) => {
      const prev = latest.current;
      // Ignore tiny wobble, but otherwise move toward the reading so the map never stops short of it
      if (prev != null && Math.abs(turnBetween(prev, raw)) < MIN_CHANGE_DEGREES) return;
      const next = prev == null ? raw : normalizeHeading(prev + turnBetween(prev, raw) * SMOOTHING);
      latest.current = next;
      setHeading(next);
      setStatus('working');
    };

    const handleOrientation = (event: Event) => {
      const e = event as DeviceOrientationWithWebkit;
      if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
        accept(normalizeHeading(e.webkitCompassHeading));
        return;
      }
      if (
        e.absolute &&
        typeof e.alpha === 'number' &&
        Number.isFinite(e.alpha) &&
        typeof e.beta === 'number' &&
        Number.isFinite(e.beta) &&
        typeof e.gamma === 'number' &&
        Number.isFinite(e.gamma)
      ) {
        accept(headingFromOrientation(e.alpha, e.beta, e.gamma));
      }
    };

    // Phones that never send a usable reading (no compass chip, motion access blocked) get told
    const timer = window.setTimeout(() => {
      if (latest.current == null) setStatus('unavailable');
    }, WAIT_FOR_FIRST_READING_MS);

    window.addEventListener('deviceorientationabsolute', handleOrientation, true);
    window.addEventListener('deviceorientation', handleOrientation, true);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('deviceorientationabsolute', handleOrientation, true);
      window.removeEventListener('deviceorientation', handleOrientation, true);
    };
  }, [enabled]);

  return { heading, status, requestPermission };
};
