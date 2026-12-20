import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Pin } from '../api/pins';
import { apiFetchBlob } from '../api/client';
import { getStepState, type StepState } from '../api/steps';
import { AuthImage } from '../components/AuthImage';
import { getTrackingConfig, type TrackingConfig } from '../api/runs';
import { requestMotionPermission } from '../utils/motionLogger';
import { startRun, type ActiveRun, type EndReason, type StartFailure } from '../utils/runTracker';
import { getPinPlan, type PlanInfo, type PlanMark } from '../api/plans';
import { PlanView } from '../components/PlanView';
import { loadGuidePlan, saveGuidePlan, loadGuideState, loadPhoto, saveGuideState, savePhoto } from '../utils/guideCache';
import {
  floorAt,
  layoutFromCoords,
  OFF_TRAIL_M,
  planGuide,
  targetName,
  trailStatus,
  whereAmI,
  type Pt,
} from '../utils/siteRoute';
import { useLocation } from '../hooks/useLocation';
import { distanceMeters, formatDistance } from '../utils/geo';
import { COMPLEXES, complexOfPin, gridOf, loadSiteModel, preloadSite3DView } from '../utils/siteModel';
import { isPlanPin } from '../utils/complexes';

const Site3DView = lazy(() => import('../components/Site3DView'));

const NO_STEPS: StepState = { details: {}, customSteps: [], stepOrder: [] };

/**
 * `site` is the index of a 3D route step, or 'follow' for the one live trail step that stands for
 * every walking leg; those steps show the 3D view instead of a photo.
 */
type GuideStep = { key: string; title: string; photoUri: string | null; site?: number | 'follow' };
type Phase = 'loading' | 'ready' | 'consent' | 'guide' | 'failed';

const consentKey = (driverId: string) => `tracking-consent-v1:${driverId}`;
const readConsent = (driverId: string): 'yes' | 'no' | null => {
  const v = localStorage.getItem(consentKey(driverId));
  return v === 'yes' || v === 'no' ? v : null;
};

const formatStopDate = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
};

const failureText: Record<StartFailure, string> = {
  denied: 'Location is blocked for this app, so nothing is recorded.',
  no_gps: 'No GPS signal yet, so nothing is recorded.',
  too_far: 'You are more than 1.5 km from this room, so nothing is recorded.',
  no_storage: 'This phone cannot save the recording, so nothing is recorded.',
};
const endText: Partial<Record<EndReason, string>> = {
  left_area: 'Recording stopped: you left the 1.5 km area.',
  time_limit: 'Recording stopped: the 3-hour limit was reached.',
};

const SWIPE_PX = 60;
const HERE = 'here';

/** Saved steps only: custom steps, plus any built-in step the admin gave text or a photo. */
const savedSteps = (state: StepState): GuideStep[] => {
  const keys: string[] = [];
  for (const key of [...state.stepOrder, ...state.customSteps, ...Object.keys(state.details)]) {
    if (!keys.includes(key)) keys.push(key);
  }
  const steps: GuideStep[] = [];
  for (const key of keys) {
    const detail = state.details[key];
    const title = detail?.title?.trim() ?? '';
    const photoUri = detail?.photoUri ?? null;
    if (!state.customSteps.includes(key) && !title && !photoUri) continue;
    steps.push({ key, title, photoUri });
  }
  return steps;
};

export function GuideScreen({
  pin,
  driverId,
  initialUnit = null,
  onClose,
}: {
  pin: Pin;
  /** Set for drivers only. Admins can try the guide without anything being recorded. */
  driverId?: string | null;
  /** Unit picked in search (e.g. 57 in 57 · 58), shown first in the 3D guide */
  initialUnit?: number | null;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [steps, setSteps] = useState<GuideStep[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [offlineCopy, setOfflineCopy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const touchStartX = useRef<number | null>(null);
  const [plan, setPlan] = useState<{ plan: PlanInfo; mark: PlanMark | null } | null>(null);
  const [showPlan, setShowPlan] = useState(false);
  const runRef = useRef<ActiveRun | null>(null);
  const stepsRef = useRef<GuideStep[]>([]);
  const [config, setConfig] = useState<TrackingConfig | null>(null);
  const [consent, setConsent] = useState<'yes' | 'no' | null>(driverId ? readConsent(driverId) : null);
  const [recording, setRecording] = useState(false);
  const [motionOn, setMotionOn] = useState(false);
  const [motionSamples, setMotionSamples] = useState(0);

  // Mapped complex (Burbank, Avalon): a 3D model with the walking route, before any photo steps
  const mapped = useMemo(() => complexOfPin(pin), [pin]);
  const siteTarget = mapped?.target ?? null;
  const complex = mapped?.complex ?? COMPLEXES[0];
  const site = complex.site;
  // Starts worth offering: the main entrance, and driveways next to this building
  const starts = useMemo(
    () => site.entrances.filter((e) => !e.buildings || e.buildings.includes(siteTarget?.building?.id ?? '')),
    [site, siteTarget]
  );
  // A place from the community plan is not on the server, so it has no photo steps or recording
  const fromPlan = isPlanPin(pin.id);
  const [siteModel, setSiteModel] = useState<ArrayBuffer | null>(null);
  const [siteError, setSiteError] = useState<string | null>(null);
  const [siteUnit, setSiteUnit] = useState<number | null>(() => {
    if (!siteTarget) return null;
    if (initialUnit !== null && siteTarget.units.includes(initialUnit)) return initialUnit;
    if (siteTarget.unit !== null) return siteTarget.unit;
    const floor = Number(pin.floor);
    return Number.isInteger(floor) && floor >= 1
      ? (siteTarget.units.find((_, i) => floorAt(siteTarget, i) === floor) ?? null)
      : null;
  });
  const [entranceId, setEntranceId] = useState(site.entrances[0]?.id ?? '');
  // "Where am I?": the driver's spot in the courtyard, fixed when asked so the route does not jump with GPS
  const [herePoint, setHerePoint] = useState<Pt | null>(null);
  const [whereNote, setWhereNote] = useState<string | null>(null);
  const startChoiceMade = useRef(false);
  const { location, retryLocation } = useLocation();
  const gpsFix = location && !location.isFallback ? location.coords : null;
  // Live dot in the 3D view while near the complex
  const youPoint = useMemo<Pt | null>(
    () =>
      siteTarget && gpsFix && distanceMeters(site.center, gpsFix) <= 400
        ? layoutFromCoords(site, gpsFix)
        : null,
    [siteTarget, gpsFix?.latitude, gpsFix?.longitude]
  );

  const locate = useCallback(
    (asked: boolean) => {
      if (!gpsFix) {
        if (asked) {
          setWhereNote('No GPS fix yet. Allow location for this app, step outside if you can, and try again.');
          retryLocation();
        }
        return;
      }
      const where = whereAmI(site, gridOf(complex), gpsFix);
      if (where.status === 'inside') {
        setHerePoint(where.point);
        setEntranceId(HERE);
        setWhereNote(
          `You are ${site.buildings ? 'in the complex' : 'in the courtyard'}${where.near ? `, by ${where.near}` : ''}. The route starts where you are.`
        );
      } else if (where.status === 'outside') {
        setHerePoint(null);
        setEntranceId('gate');
        setWhereNote(
          site.buildings
            ? 'You are outside the complex. Go to the Community Entrance on Ventura Blvd; the route starts there.'
            : 'You are outside the buildings, on the road. Go in through the front gate and the Rec Room; the route starts there.'
        );
      } else if (asked) {
        setWhereNote(`You are ${formatDistance(where.meters)} from the complex. Pick where you will start.`);
      }
    },
    [complex, gpsFix, retryLocation, site]
  );

  // Once, on the first GPS fix: start where the driver is, unless they already picked a start
  useEffect(() => {
    if (!siteTarget || !gpsFix || startChoiceMade.current) return;
    startChoiceMade.current = true;
    locate(false);
  }, [siteTarget, gpsFix, locate]);

  const sitePlan = useMemo(
    () =>
      siteTarget && siteModel
        ? planGuide(
            site,
            gridOf(complex),
            siteTarget,
            siteUnit,
            entranceId === HERE && herePoint ? { here: herePoint } : entranceId
          )
        : null,
    [complex, site, siteTarget, siteModel, siteUnit, entranceId, herePoint]
  );

  // Live check against the trail: how far off it the driver is and how much is left
  const trail = useMemo(
    () => (sitePlan && youPoint ? trailStatus(site, sitePlan.path, youPoint) : null),
    [site, sitePlan, youPoint]
  );
  const offTrail = trail !== null && trail.offMeters > OFF_TRAIL_M;
  const wasOff = useRef(false);
  useEffect(() => {
    // A short buzz when the driver strays off the trail
    if (offTrail && !wasOff.current) navigator.vibrate?.(200);
    wasOff.current = offTrail;
  }, [offTrail]);
  const trailNote = useMemo(() => {
    if (!sitePlan) return null;
    if (!trail) {
      if (gpsFix) {
        return {
          off: false,
          text: `You are ${formatDistance(distanceMeters(site.center, gpsFix))} from the complex. Your blue dot shows up once you are near it.`,
        };
      }
      return { off: false, text: 'No GPS fix on you yet, so there is no blue dot. Follow the blue trail.' };
    }
    if (offTrail) {
      return {
        off: true,
        text: `Off the trail: you are ${Math.round(trail.offMeters)} m from the blue line. Follow the red dashed line back to it.`,
      };
    }
    if (trail.toGoMeters < 8) return { off: false, text: 'You are there. Press Next.' };
    const leg = sitePlan.steps[trail.leg];
    return {
      off: false,
      text: `On the trail · about ${Math.max(5, Math.round(trail.toGoMeters / 5) * 5)} m to go.${leg?.kind === 'walk' ? ` ${leg.title}` : ''}`,
    };
  }, [site, sitePlan, trail, offTrail, gpsFix?.latitude, gpsFix?.longitude]);

  useEffect(() => {
    if (!recording || !motionOn) return;
    const timer = setInterval(() => setMotionSamples(runRef.current?.motionSamples() ?? 0), 1000);
    return () => clearInterval(timer);
  }, [recording, motionOn]);
  const [trackNote, setTrackNote] = useState<string | null>(null);
  const trackingOffered = !!driverId && !!config?.active && !fromPlan;

  useEffect(() => {
    if (!driverId) return;
    getTrackingConfig().then(setConfig).catch(() => setConfig(null));
  }, [driverId]);

  // Leaving the guide any other way still ends the recording
  useEffect(
    () => () => {
      void runRef.current?.stop('closed');
    },
    []
  );

  const beginGuide = useCallback(
    async (allowed: boolean, motionAsk: Promise<boolean> | null) => {
      setPhase('guide');
      setIndex(0);
      setTrackNote(null);
      if (!allowed || !driverId || !config) return;
      const motionAllowed = motionAsk ? await motionAsk : false;
      const started = await startRun({
        pin,
        driverId,
        radiusMeters: config.radiusMeters,
        motionAllowed,
        onEnded: (reason) => {
          runRef.current = null;
          setRecording(false);
          setTrackNote(endText[reason] ?? null);
        },
      });
      if (!started.ok) {
        setTrackNote(failureText[started.reason]);
        return;
      }
      runRef.current = started.run;
      setMotionOn(started.motionOn);
      setMotionSamples(0);
      setRecording(true);
      const first = stepsRef.current[0];
      if (first) started.run.logStep(0, first.key, null, null);
    },
    [config, driverId, pin]
  );

  const pressStart = () => {
    if (trackingOffered && consent === null) {
      setPhase('consent');
      return;
    }
    const record = trackingOffered && consent === 'yes';
    // The motion prompt on iPhone only works inside this tap, so ask before anything else
    void beginGuide(record, record ? requestMotionPermission() : null);
  };

  const answerConsent = (yes: boolean) => {
    if (driverId) localStorage.setItem(consentKey(driverId), yes ? 'yes' : 'no');
    setConsent(yes ? 'yes' : 'no');
    void beginGuide(yes, yes ? requestMotionPermission() : null);
  };

  // Load every step and photo up front so the guide keeps working without signal
  useEffect(() => {
    let cancelled = false;
    setPhase('loading');
    setError(null);

    const run = async () => {
      let state: StepState | null = null;
      let fromPhone = false;
      if (fromPlan) {
        state = NO_STEPS;
      } else {
        try {
          state = (await getStepState(pin.id)).state;
          await saveGuideState(pin.id, state);
        } catch {
          state = await loadGuideState(pin.id);
          fromPhone = state !== null;
        }
      }
      if (!state) throw new Error('Could not load this room. Check your signal and try again.');

      // The floor plan is optional: a missing or failed plan never blocks the steps. A mapped
      // complex has one uploaded plan for every building, which names the wrong one,
      // so its 3D view is the reference instead.
      let planInfo: { plan: PlanInfo | null; mark: PlanMark | null } | null = null;
      if (!siteTarget) {
        try {
          planInfo = await getPinPlan(pin.id);
          await saveGuidePlan(pin.id, planInfo);
          if (planInfo.plan && !(await loadPhoto(planInfo.plan.imageUrl))) {
            await savePhoto(planInfo.plan.imageUrl, await apiFetchBlob(planInfo.plan.imageUrl));
          }
        } catch {
          planInfo = await loadGuidePlan<{ plan: PlanInfo | null; mark: PlanMark | null }>(pin.id);
        }
      }
      if (!cancelled) setPlan(planInfo?.plan ? { plan: planInfo.plan, mark: planInfo.mark } : null);

      // The 3D view is optional too: without it the photo steps still work
      if (siteTarget) {
        try {
          const [buffer] = await Promise.all([loadSiteModel(complex.modelUrl), preloadSite3DView()]);
          if (!cancelled) {
            setSiteModel(buffer);
            setSiteError(null);
          }
        } catch (e) {
          if (!cancelled) {
            setSiteModel(null);
            setSiteError(e instanceof Error ? e.message : 'unknown error');
          }
        }
      }

      const list = savedSteps(state);
      const photos = list.map((s) => s.photoUri).filter((u): u is string => !!u);
      if (!cancelled) setProgress({ done: 0, total: photos.length });

      let done = 0;
      for (const url of photos) {
        if (cancelled) return;
        if (!(await loadPhoto(url))) {
          const blob = await apiFetchBlob(url);
          if (!(await savePhoto(url, blob))) {
            throw new Error('This phone has no room to save the photos. Free some space and try again.');
          }
        }
        done += 1;
        if (!cancelled) setProgress({ done, total: photos.length });
      }
      if (cancelled) return;
      setSteps(list);
      setOfflineCopy(fromPhone);
      setIndex(0);
      setPhase('ready');
    };

    run().catch((e) => {
      if (cancelled) return;
      setError(e instanceof Error ? e.message : 'Could not load this room.');
      setPhase('failed');
    });
    return () => {
      cancelled = true;
    };
  }, [pin.id, attempt, siteTarget, complex, fromPlan]);

  /**
   * 3D route steps first (mapped complexes only): one live "follow the trail" step for the whole walk, then
   * arriving, the stairs and the unit. Then the admin's photo steps.
   */
  const guideSteps = useMemo<GuideStep[]>(() => {
    const route: GuideStep[] = [];
    if (sitePlan) {
      const start = sitePlan.entrance.id === HERE ? 'where you are' : `the ${sitePlan.entrance.name}`;
      const name = targetName(sitePlan.target);
      route.push({
        key: 'site-follow',
        title: `Follow the blue trail from ${start} to ${name}, about ${sitePlan.lengthMeters} m.`,
        photoUri: null,
        site: 'follow',
      });
      sitePlan.steps.forEach((st, i) => {
        if (st.kind !== 'walk') route.push({ key: `site-${i}`, title: st.title, photoUri: null, site: i });
      });
    }
    return [...route, ...steps];
  }, [sitePlan, steps]);
  useEffect(() => {
    stepsRef.current = guideSteps;
  }, [guideSteps]);

  const current = guideSteps[index];
  const isLast = index === guideSteps.length - 1;

  const goTo = useCallback(
    (to: number, via: 'swipe' | 'button', direction: 'next' | 'back') => {
      const clamped = Math.max(0, Math.min(to, guideSteps.length - 1));
      if (clamped === index) return;
      setIndex(clamped);
      runRef.current?.logStep(clamped, guideSteps[clamped].key, via, direction);
    },
    [index, guideSteps]
  );
  const finish = useCallback(
    async (reason: 'arrived' | 'stopped') => {
      await runRef.current?.stop(reason);
      onClose();
    },
    [onClose]
  );
  const next = useCallback(
    (via: 'swipe' | 'button' = 'button') => {
      if (isLast) {
        if (via === 'button') void finish('arrived');
        return;
      }
      goTo(index + 1, via, 'next');
    },
    [finish, goTo, index, isLast]
  );
  const back = useCallback(
    (via: 'swipe' | 'button' = 'button') => goTo(index - 1, via, 'back'),
    [goTo, index]
  );

  const place = useMemo(
    () => [pin.building, pin.floor ? `floor ${pin.floor}` : null].filter(Boolean).join(', '),
    [pin.building, pin.floor]
  );

  const onTouchEnd = (e: React.TouchEvent) => {
    const start = touchStartX.current;
    touchStartX.current = null;
    if (start === null) return;
    const dx = e.changedTouches[0].clientX - start;
    if (dx <= -SWIPE_PX) next('swipe');
    else if (dx >= SWIPE_PX) back('swipe');
  };

  return (
    <div className="guide-container">
      <div className="guide-header">
        <div className="guide-room">{pin.name}</div>
        {place ? <div className="guide-place">{place}</div> : null}
      </div>

      {phase === 'loading' ? (
        <div className="guide-center" role="status">
          <div className="guide-big">Loading</div>
          <div className="guide-sub">
            {progress.total > 0
              ? `Saving photos to this phone: ${progress.done} of ${progress.total}`
              : 'Getting the steps…'}
          </div>
        </div>
      ) : null}

      {phase === 'ready' && plan && !sitePlan ? (
        <div className="guide-plan-ready">
          <PlanView imageUrl={plan.plan.imageUrl} mark={plan.mark} />
          <div className="guide-hint">Floor plan of {plan.plan.building}. A reference picture only.</div>
        </div>
      ) : null}

      {phase === 'ready' && siteTarget && sitePlan && siteModel ? (
        <div className="guide-site-ready">
          <div className="guide-site-view">
            <Suspense fallback={<div className="site3d-note">Loading the 3D view…</div>}>
              <Site3DView site={site} model={siteModel} plan={sitePlan} stepIndex={null} you={youPoint} />
            </Suspense>
          </div>
          {siteTarget.units.length > 1 ? (
            <div className="guide-chips" role="group" aria-label="Which unit">
              {siteTarget.units.map((u, i) => (
                <button
                  key={u}
                  type="button"
                  className={`guide-chip ${siteUnit === u ? 'guide-chip-on' : ''}`}
                  aria-pressed={siteUnit === u}
                  onClick={() => setSiteUnit(siteUnit === u ? null : u)}
                >
                  {u} <span className="guide-chip-floor">floor {floorAt(siteTarget, i)}</span>
                </button>
              ))}
            </div>
          ) : null}
          <div className="guide-site-from">
            <label>
              From{' '}
              <select
                value={entranceId}
                onChange={(e) => {
                  startChoiceMade.current = true;
                  setEntranceId(e.target.value);
                  setWhereNote(null);
                }}
              >
                {herePoint ? <option value={HERE}>Where I am now</option> : null}
                {starts.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </select>
            </label>{' '}
            · about {sitePlan.lengthMeters} m walk
            <button
              type="button"
              className="guide-where-btn"
              onClick={() => {
                startChoiceMade.current = true;
                locate(true);
              }}
            >
              Where am I?
            </button>
            {whereNote ? (
              <div className="guide-where-note" role="status">
                {whereNote}
              </div>
            ) : null}
            {trailNote && youPoint ? (
              <div className={`guide-trail-note ${trailNote.off ? 'guide-trail-off' : ''}`} role="status">
                {trailNote.text}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {phase === 'ready' && siteTarget && !(sitePlan && siteModel) ? (
        <div className="guide-track-note" role="status">
          {siteError
            ? `The 3D view could not load (${siteError}). Check your signal and press Close, then Guide me again.`
            : 'No 3D route found to this building.'}
        </div>
      ) : null}

      {phase === 'failed' ? (
        <div className="guide-center" role="alert">
          <div className="guide-big">Not ready</div>
          <div className="guide-sub">{error}</div>
          <button type="button" className="guide-btn guide-btn-main" onClick={() => setAttempt((a) => a + 1)}>
            Try again
          </button>
          <button type="button" className="guide-btn" onClick={onClose}>
            Close
          </button>
        </div>
      ) : null}

      {phase === 'ready' ? (
        <div className="guide-center" role="status">
          <div className="guide-big guide-ready">Ready</div>
          {guideSteps.length === 0 ? (
            <div className="guide-sub">
              No saved steps for this room yet. Ask the admin to add them, or suggest some from Steps &amp; Photos.
            </div>
          ) : (
            <div className="guide-sub">
              {guideSteps.length} {guideSteps.length === 1 ? 'step' : 'steps'} saved on this phone. You can go offline now.
              {offlineCopy ? ' (Using the copy saved earlier.)' : ''}
            </div>
          )}
          {guideSteps.length > 0 && trackingOffered ? (
            <div className="guide-track-note">
              {consent === 'yes'
                ? `Your route is recorded while you follow it, until ${formatStopDate(config!.stopDate)}.`
                : consent === 'no'
                  ? 'Recording is off. You still get the full route.'
                  : null}
              {consent !== null ? (
                <button
                  type="button"
                  className="guide-link"
                  onClick={() => {
                    if (driverId) localStorage.removeItem(consentKey(driverId));
                    setConsent(null);
                  }}
                >
                  Change my choice
                </button>
              ) : null}
            </div>
          ) : null}
          {guideSteps.length > 0 ? (
            <button type="button" className="guide-btn guide-btn-main" onClick={pressStart}>
              Start
            </button>
          ) : null}
          <button type="button" className="guide-btn" onClick={onClose}>
            Close
          </button>
        </div>
      ) : null}

      {phase === 'consent' && config ? (
        <div className="guide-center" role="dialog" aria-label="Recording">
          <div className="guide-big">Recording</div>
          <div className="guide-sub">
            Your location and movement are recorded while you follow a route, until{' '}
            {formatStopDate(config.stopDate)}. The admin keeps the data until they remove it.
          </div>
          <div className="guide-sub">It only records while the guide is open and you are within 1.5 km of the room.</div>
          <button type="button" className="guide-btn guide-btn-main" onClick={() => answerConsent(true)}>
            Allow
          </button>
          <button type="button" className="guide-btn" onClick={() => answerConsent(false)}>
            No thanks, just show the route
          </button>
        </div>
      ) : null}

      {phase === 'guide' && current ? (
        <>
          {recording ? (
            <div className="guide-rec" role="status">
              <span className="guide-rec-dot" aria-hidden="true" /> Recording your route
              {!motionOn
                ? ' (location only, motion not allowed)'
                : motionSamples > 0
                  ? ` · motion ${motionSamples}`
                  : ' · waiting for motion'}
            </div>
          ) : trackNote ? (
            <div className="guide-rec guide-rec-off" role="status">
              {trackNote}
            </div>
          ) : null}
          <div
            className="guide-card"
            onTouchStart={(e) => {
              touchStartX.current = e.touches[0].clientX;
            }}
            onTouchEnd={onTouchEnd}
          >
            <div className="guide-count">
              Step {index + 1} of {guideSteps.length}
            </div>
            {current.site !== undefined && siteModel && sitePlan ? (
              <div className="guide-site-card">
                <Suspense fallback={<div className="site3d-note">Loading the 3D view…</div>}>
                  <Site3DView
                    site={site}
                    model={siteModel}
                    plan={sitePlan}
                    stepIndex={current.site === 'follow' ? null : current.site}
                    you={youPoint}
                  />
                </Suspense>
              </div>
            ) : showPlan && plan ? (
              <div className="guide-plan-card">
                <PlanView imageUrl={plan.plan.imageUrl} mark={plan.mark} />
              </div>
            ) : current.photoUri ? (
              <AuthImage src={current.photoUri} alt={`Step ${index + 1}`} className="guide-photo" />
            ) : (
              <div className="guide-nophoto">No photo yet</div>
            )}
            <div className="guide-text">{current.title || `Step ${index + 1}`}</div>
            {current.site === 'follow' && trailNote ? (
              <div className={`guide-trail-note ${trailNote.off ? 'guide-trail-off' : ''}`} role="status" aria-live="polite">
                {trailNote.text}
              </div>
            ) : null}
            {plan && current.site === undefined ? (
              <button type="button" className="guide-link" onClick={() => setShowPlan((v) => !v)}>
                {showPlan ? 'Show the step photo' : 'Show floor plan'}
              </button>
            ) : null}
            <div className="guide-hint">
              {current.site === 'follow'
                ? 'Your blue dot moves with you. Press Next when you reach the building.'
                : current.site !== undefined && sitePlan?.steps[current.site]?.kind === 'floor'
                ? 'The line shows which way to go, not the exact hallway. Unit numbers are from the community plan.'
                : current.site !== undefined
                ? 'Drag the 3D view to look around. Swipe the text, or use Next and Back.'
                : 'Swipe left for the next step, right to go back.'}
            </div>
          </div>
          <div className="guide-actions">
            <button type="button" className="guide-btn" onClick={() => back()} disabled={index === 0}>
              Back
            </button>
            <button type="button" className="guide-btn guide-btn-main" onClick={() => next()}>
              {isLast ? 'Arrived' : 'Next'}
            </button>
            <button type="button" className="guide-btn guide-btn-stop" onClick={() => void finish('stopped')}>
              Stop
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
