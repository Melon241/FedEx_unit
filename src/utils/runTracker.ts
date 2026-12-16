import { postMotion, postRun } from '../api/runs';
import { buildMotionFile, startMotionLog, type HeadingApi } from './motionLogger';
import { distanceMeters } from './geo';
import { deleteMotion, deleteRun, listRuns, putRun, readMotionRows, type RunRecord } from './trackingStore';

const MIN_FIX_GAP_MS = 2000;
const SAVE_EVERY_MS = 5000;
const MAX_RUN_MS = 3 * 60 * 60 * 1000;

export type EndReason = 'arrived' | 'stopped' | 'left_area' | 'time_limit' | 'closed' | 'interrupted';
export type StartFailure = 'denied' | 'no_gps' | 'too_far' | 'no_storage';

export type ActiveRun = {
  id: string;
  /** Motion readings recorded so far, so the driver's screen can show that sensors are working */
  motionSamples: () => number;
  logStep: (
    stepIndex: number,
    stepKey: string,
    via: 'swipe' | 'button' | null,
    direction: 'next' | 'back' | null
  ) => void;
  stop: (reason: EndReason) => Promise<void>;
};

let activeId: string | null = null;
let flushing = false;

const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 3) | 8).toString(16);
      });

const getFirstFix = (): Promise<GeolocationPosition> =>
  new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 5000,
    })
  );

/**
 * Starts recording only if the phone is inside the radius. Recording is saved on the phone as it
 * goes. It ends on its own when the driver leaves the radius or the time limit passes.
 */
export const startRun = async (opts: {
  pin: { id: string; latitude: number; longitude: number };
  driverId: string;
  radiusMeters: number;
  /** True when the phone allowed motion sensors; location is recorded either way */
  motionAllowed: boolean;
  onEnded: (reason: EndReason) => void;
}): Promise<{ ok: true; run: ActiveRun; motionOn: boolean } | { ok: false; reason: StartFailure }> => {
  if (!('geolocation' in navigator)) return { ok: false, reason: 'no_gps' };
  let first: GeolocationPosition;
  try {
    first = await getFirstFix();
  } catch (e) {
    return { ok: false, reason: (e as GeolocationPositionError)?.code === 1 ? 'denied' : 'no_gps' };
  }
  const target = { latitude: opts.pin.latitude, longitude: opts.pin.longitude };
  const away = (p: GeolocationPosition) =>
    distanceMeters({ latitude: p.coords.latitude, longitude: p.coords.longitude }, target);
  if (away(first) > opts.radiusMeters) return { ok: false, reason: 'too_far' };

  const t0 = performance.now();
  const record: RunRecord = {
    id: newId(),
    driverId: opts.driverId,
    pinId: opts.pin.id,
    startedAt: new Date().toISOString(),
    endedAt: null,
    endReason: null,
    lastSeenAt: new Date().toISOString(),
    fixes: [],
    events: [],
    device: navigator.userAgent.slice(0, 200),
  };
  const now = () => ({ tMs: Math.round(performance.now() - t0), at: new Date().toISOString() });
  let motion: ReturnType<typeof startMotionLog> | null = null;
  const save = () => {
    record.lastSeenAt = new Date().toISOString();
    if (motion) record.motion = motion.meta();
    return putRun({ ...record, fixes: [...record.fixes], events: [...record.events] });
  };

  try {
    record.events.push({ type: 'run_start', ...now() });
    await save();
  } catch {
    return { ok: false, reason: 'no_storage' };
  }
  activeId = record.id;
  if (opts.motionAllowed) {
    motion = startMotionLog({ runId: record.id, now: () => performance.now() - t0 });
  }

  let ended = false;
  let lastFixMs = -Infinity;
  let wake: WakeLockSentinel | null = null;
  const addFix = (p: GeolocationPosition) => {
    const t = now();
    if (t.tMs - lastFixMs < MIN_FIX_GAP_MS) return;
    lastFixMs = t.tMs;
    record.fixes.push({
      ...t,
      lat: p.coords.latitude,
      lng: p.coords.longitude,
      accuracy: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null,
      speed: p.coords.speed != null && Number.isFinite(p.coords.speed) ? Math.max(0, p.coords.speed) : null,
      heading: p.coords.heading != null && Number.isFinite(p.coords.heading) ? p.coords.heading : null,
    });
  };

  const stop = async (reason: EndReason) => {
    if (ended) return;
    ended = true;
    navigator.geolocation.clearWatch(watchId);
    clearInterval(saveTimer);
    clearTimeout(limitTimer);
    document.removeEventListener('visibilitychange', onVisibility);
    void wake?.release().catch(() => undefined);
    if (reason === 'arrived' || reason === 'stopped' || reason === 'left_area' || reason === 'time_limit') {
      record.events.push({ type: reason, ...now() });
    }
    await motion?.stop();
    record.endedAt = new Date().toISOString();
    record.endReason = reason;
    activeId = null;
    try {
      await save();
    } catch {
      // The run stays in memory only if the phone refuses storage; nothing more to do.
    }
    opts.onEnded(reason);
    void flushRuns(opts.driverId);
  };

  const watchId = navigator.geolocation.watchPosition(
    (p) => {
      if (ended) return;
      addFix(p);
      if (away(p) > opts.radiusMeters) void stop('left_area');
    },
    () => undefined,
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 }
  );
  addFix(first);

  const requestWake = () => {
    if (ended) return;
    navigator.wakeLock
      ?.request('screen')
      .then((s) => {
        wake = s;
      })
      .catch(() => undefined);
  };
  const onVisibility = () => {
    record.events.push({ type: document.hidden ? 'page_hidden' : 'page_visible', ...now() });
    if (document.hidden) void save().catch(() => undefined);
    else requestWake();
  };
  document.addEventListener('visibilitychange', onVisibility);
  requestWake();

  const saveTimer = setInterval(() => void save().catch(() => undefined), SAVE_EVERY_MS);
  const limitTimer = setTimeout(() => void stop('time_limit'), MAX_RUN_MS);

  return {
    ok: true,
    motionOn: !!motion,
    run: {
      id: record.id,
      motionSamples: () => motion?.meta().count ?? 0,
      logStep: (stepIndex, stepKey, via, direction) => {
        if (ended) return;
        record.events.push({ type: 'step_shown', stepIndex, stepKey, via, direction, ...now() });
        void save().catch(() => undefined);
      },
      stop,
    },
  };
};

/**
 * Sends finished runs that have not reached the server. A run interrupted by a closed tab is
 * closed first. The server ignores a run it already has, so a repeat never makes a duplicate.
 */
export const flushRuns = async (driverId: string): Promise<void> => {
  if (flushing) return;
  flushing = true;
  try {
    const runs = (await listRuns()).filter((r) => r.driverId === driverId);
    for (const r of runs) {
      if (r.id === activeId) continue;
      if (!r.endedAt) {
        r.endedAt = r.lastSeenAt;
        r.endReason = 'interrupted';
        await putRun(r);
      }
      if (!r.runSent) {
        let status: number;
        try {
          status = await postRun({
            id: r.id,
            pinId: r.pinId,
            startedAt: r.startedAt,
            endedAt: r.endedAt,
            endReason: r.endReason,
            fixes: r.fixes,
            events: r.events,
            device: r.device,
          });
        } catch {
          break; // no signal: try again later
        }
        if (status === 201 || status === 200 || status === 409) {
          r.runSent = true;
          await putRun(r);
        } else if (status === 400 || status === 403 || status === 404 || status === 413) {
          await deleteMotion(r.id);
          await deleteRun(r.id);
          continue;
        } else break;
      }
      if (r.motion && r.motion.count > 0) {
        try {
          const rows = await readMotionRows(r.id);
          if (rows.length > 0) {
            const file = await buildMotionFile(r.id, r.startedAt, r.motion.headingApi as HeadingApi, rows);
            const status = await postMotion(r.id, file);
            if (status === 201 || status === 200) {
              // sent
            } else if (status === 400 || status === 403 || status === 404 || status === 413) {
              // the server will never take this file: drop it rather than retry forever
            } else break;
          }
        } catch {
          break;
        }
      }
      await deleteMotion(r.id);
      await deleteRun(r.id);
    }
  } catch {
    // storage unavailable: nothing to send
  } finally {
    flushing = false;
  }
};

/** Keeps trying in the background while the app is open: now, when signal returns, and every minute. */
export const startUploadQueue = (driverId: string): (() => void) => {
  const go = () => void flushRuns(driverId);
  go();
  window.addEventListener('online', go);
  const timer = setInterval(go, 60000);
  return () => {
    window.removeEventListener('online', go);
    clearInterval(timer);
  };
};
