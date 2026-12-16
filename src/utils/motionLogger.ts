import { addMotionChunk } from './trackingStore';

export type MotionRow = (number | null)[];
export type HeadingApi = 'webkitCompassHeading' | 'deviceorientationabsolute' | 'deviceorientation' | null;

const MIN_GAP_MS = 50; // at most 20 samples a second
const SAVE_EVERY_MS = 5000;

export const MOTION_COLUMNS = ['t_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'heading'];

type PermissionApi = { requestPermission?: () => Promise<string> };

/**
 * iPhones ask for motion access, and only inside a tap. Call this straight from the button
 * handler. Resolves true when allowed or when the phone needs no permission.
 */
export const requestMotionPermission = (): Promise<boolean> => {
  const motion = (window as unknown as { DeviceMotionEvent?: PermissionApi }).DeviceMotionEvent;
  if (!motion) return Promise.resolve(false);
  if (typeof motion.requestPermission !== 'function') return Promise.resolve(true);
  const orientation = (window as unknown as { DeviceOrientationEvent?: PermissionApi }).DeviceOrientationEvent;
  // The compass is asked for in the same tap, but only motion decides. A refused compass leaves
  // the heading column empty; it must not stop acceleration and rotation from being recorded.
  const motionAsk = motion.requestPermission();
  if (typeof orientation?.requestPermission === 'function') {
    void orientation.requestPermission().catch(() => undefined);
  }
  return motionAsk.then((answer) => answer === 'granted').catch(() => false);
};

/**
 * Records acceleration (with gravity, m/s²), rotation rate (deg/s) and compass heading, raw and
 * unsmoothed, on the same clock as the run's location points. Written to the phone in chunks.
 */
export const startMotionLog = (opts: { runId: string; now: () => number }) => {
  let buffer: MotionRow[] = [];
  let count = 0;
  let last = -Infinity;
  let heading: number | null = null;
  let headingApi: HeadingApi = null;

  const onMotion = (e: DeviceMotionEvent) => {
    const t = opts.now();
    if (t - last < MIN_GAP_MS) return;
    last = t;
    const a = e.accelerationIncludingGravity;
    const r = e.rotationRate;
    buffer.push([
      Math.round(t),
      a?.x ?? null,
      a?.y ?? null,
      a?.z ?? null,
      r?.beta ?? null, // around x
      r?.gamma ?? null, // around y
      r?.alpha ?? null, // around z
      heading,
    ]);
    count += 1;
  };
  const onAbsolute = (e: DeviceOrientationEvent) => {
    if (e.alpha === null) return;
    heading = (360 - e.alpha) % 360;
    headingApi = 'deviceorientationabsolute';
  };
  const onOrientation = (e: DeviceOrientationEvent) => {
    const compass = (e as DeviceOrientationEvent & { webkitCompassHeading?: number }).webkitCompassHeading;
    if (typeof compass === 'number' && Number.isFinite(compass)) {
      heading = compass;
      headingApi = 'webkitCompassHeading';
    } else if (headingApi === null && e.absolute === true && e.alpha !== null) {
      heading = (360 - e.alpha) % 360;
      headingApi = 'deviceorientation';
    }
  };

  window.addEventListener('devicemotion', onMotion);
  window.addEventListener('deviceorientationabsolute', onAbsolute as EventListener);
  window.addEventListener('deviceorientation', onOrientation);

  const flush = async () => {
    if (buffer.length === 0) return;
    const rows = buffer;
    buffer = [];
    try {
      await addMotionChunk(opts.runId, rows);
    } catch {
      // Storage refused this chunk; the rest of the run is still recorded.
    }
  };
  const timer = setInterval(() => void flush(), SAVE_EVERY_MS);

  return {
    meta: () => ({ count, headingApi }),
    stop: async () => {
      clearInterval(timer);
      window.removeEventListener('devicemotion', onMotion);
      window.removeEventListener('deviceorientationabsolute', onAbsolute as EventListener);
      window.removeEventListener('deviceorientation', onOrientation);
      await flush();
    },
  };
};

/** Builds the run's motion file from the saved chunks. Gzipped when the phone can compress. */
export const buildMotionFile = async (
  runId: string,
  startedAt: string,
  headingApi: HeadingApi,
  rows: MotionRow[]
): Promise<Blob> => {
  const json = JSON.stringify({
    runId,
    startedAt,
    columns: MOTION_COLUMNS,
    units: { a: 'm/s2 including gravity', g: 'deg/s', heading: 'degrees clockwise from north' },
    headingApi,
    sampleCount: rows.length,
    rows,
  });
  if (typeof CompressionStream === 'undefined') return new Blob([json]);
  return new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
};
