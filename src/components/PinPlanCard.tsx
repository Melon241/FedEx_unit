import { useEffect, useState } from 'react';
import { clearPlanMark, getPinPlan, setPlanMark, type PlanInfo, type PlanMark } from '../api/plans';
import { PlanView } from './PlanView';

/** The building's floor plan on the room screen. Admins tap to mark where the room is. */
export function PinPlanCard({ pinId, role }: { pinId: string; role: 'admin' | 'driver' }) {
  const [plan, setPlan] = useState<PlanInfo | null>(null);
  const [saved, setSaved] = useState<PlanMark | null>(null);
  const [draft, setDraft] = useState<PlanMark | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getPinPlan(pinId)
      .then((r) => {
        if (cancelled) return;
        setPlan(r.plan);
        setSaved(r.mark);
        setDraft(r.mark);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pinId]);

  if (!plan) return null;
  const isAdmin = role === 'admin';
  const changed = draft !== null && (saved === null || draft.x !== saved.x || draft.y !== saved.y);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="detail-card">
      <div className="detail-section-title">Floor plan</div>
      <div className="detail-label">{plan.building}. A reference picture only.</div>
      <PlanView imageUrl={plan.imageUrl} mark={draft} onPick={isAdmin ? setDraft : undefined} />
      {!draft && !isAdmin ? <div className="detail-label">The room is not marked on this plan yet.</div> : null}
      {isAdmin ? (
        <>
          <div className="detail-label">
            {draft ? 'Tap the picture to move the mark.' : 'Tap the picture to mark where this room is.'}
          </div>
          {error ? <div className="error-banner">{error}</div> : null}
          {changed ? (
            <button
              type="button"
              className="send-change-btn"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await setPlanMark(pinId, draft!);
                  setSaved(draft);
                })
              }
            >
              Save mark
            </button>
          ) : null}
          {saved ? (
            <button
              type="button"
              className="run-btn"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await clearPlanMark(pinId);
                  setSaved(null);
                  setDraft(null);
                })
              }
            >
              Remove mark
            </button>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
