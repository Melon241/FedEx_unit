import { AdminSection } from './AdminSection';
import { useCallback, useEffect, useState } from 'react';
import { apiFetchBlob } from '../api/client';
import { getAdminRun, listAdminRuns, type RunDetail, type RunSummary } from '../api/runs';
import { RunTrailMap } from './RunTrailMap';

const PAGE = 20;

const reasonText: Record<string, string> = {
  arrived: 'Arrived',
  stopped: 'Stopped by driver',
  left_area: 'Left the 1.5 km area',
  time_limit: '3-hour limit',
  closed: 'Closed',
  interrupted: 'Cut off (app closed)',
};

const when = (iso: string) => new Date(iso).toLocaleString();
const minutes = (a: string, b: string) => {
  const s = Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const clock = (tMs: number) => {
  const s = Math.floor(tMs / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const saveFile = async (path: string, name: string) => {
  const blob = await apiFetchBlob(path);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};

function RunView({ id, onBack }: { id: string; onBack: () => void }) {
  const [run, setRun] = useState<RunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getAdminRun(id).then(setRun).catch((e) => setError(e instanceof Error ? e.message : 'Failed'));
  }, [id]);

  const download = async (path: string, name: string) => {
    setError(null);
    try {
      await saveFile(path, name);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Download failed');
    }
  };

  return (
    <div className="admin-card">
      <button type="button" className="run-btn" onClick={onBack}>
        Back to runs
      </button>
      {error ? <div className="error-banner">{error}</div> : null}
      {!run ? (
        <div className="admin-meta">Loading…</div>
      ) : (
        <>
          <div className="admin-name">{run.pinName}</div>
          <div className="admin-meta">
            {run.driverName ?? 'A driver'} · {when(run.startedAt)} · {minutes(run.startedAt, run.endedAt)} ·{' '}
            {reasonText[run.endReason] ?? run.endReason}
          </div>
          {run.fixes.length === 0 ? (
            <div className="admin-meta">No GPS points were recorded for this run.</div>
          ) : (
            <RunTrailMap fixes={run.fixes} />
          )}
          <div className="admin-meta">
            {run.fixes.length} GPS points · {run.motionSamples} motion samples
            {run.device ? ` · ${run.device}` : ''}
          </div>
          <div className="admin-row run-downloads">
            <button
              type="button"
              className="run-btn run-btn-main"
              onClick={() => void download(`/api/admin/runs/${run.id}/csv`, `run-${run.id}-coordinates.csv`)}
            >
              Coordinates (CSV)
            </button>
            <button
              type="button"
              className="run-btn"
              onClick={() => void download(`/api/admin/runs/${run.id}/csv?type=events`, `run-${run.id}-events.csv`)}
            >
              Steps (CSV)
            </button>
            <button
              type="button"
              className="run-btn"
              disabled={run.motionSamples === 0}
              onClick={() => void download(`/api/admin/runs/${run.id}/motion`, `run-${run.id}-motion.json.gz`)}
            >
              Motion file
            </button>
          </div>
          <div className="review-label">Timeline</div>
          <ul className="run-events">
            {run.events.map((e, i) => (
              <li key={i}>
                <span className="run-time">{clock(e.tMs)}</span>{' '}
                {e.type === 'step_shown'
                  ? `Step ${(e.stepIndex ?? 0) + 1}${e.via ? ` (${e.via}${e.direction === 'back' ? ', back' : ''})` : ''}`
                  : e.type.replace(/_/g, ' ')}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function RunsSection() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (offset: number) => {
    setLoading(true);
    setError(null);
    try {
      const page = await listAdminRuns(PAGE, offset);
      setRuns((prev) => (offset === 0 ? page.runs : [...prev, ...page.runs]));
      setTotal(page.total);
      setHasMore(page.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load runs.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(0);
  }, [load]);

  return (
    <AdminSection id="runs" title="Driver runs" count={total}>
      {error ? <div className="error-banner">{error}</div> : null}
      {open ? (
        <RunView id={open} onBack={() => setOpen(null)} />
      ) : runs.length === 0 && !loading ? (
        <div className="admin-card">
          <div className="admin-meta">No runs yet. They appear here after a driver follows a route.</div>
        </div>
      ) : (
        runs.map((r) => (
          <div key={r.id} className="admin-card">
            <div className="admin-area-header">
              <div className="admin-name">{r.pinName}</div>
              <span className="admin-status admin-status-pending">{reasonText[r.endReason] ?? r.endReason}</span>
            </div>
            {r.building ? (
              <div className="admin-meta">
                {r.building}
                {r.floor ? `, floor ${r.floor}` : ''}
              </div>
            ) : null}
            <div className="admin-meta">
              {r.driverName ?? 'A driver'} · {when(r.startedAt)} · {minutes(r.startedAt, r.endedAt)}
            </div>
            <div className="admin-meta">
              {r.fixCount} GPS points · {r.motionSamples} motion samples
            </div>
            <div className="admin-row">
              <button type="button" className="admin-btn admin-approve" onClick={() => setOpen(r.id)}>
                View route
              </button>
            </div>
          </div>
        ))
      )}
      {!open && hasMore ? (
        <button
          type="button"
          className="admin-load-more-btn"
          disabled={loading}
          onClick={() => void load(runs.length)}
        >
          {loading ? 'Loading…' : `Load more runs (${runs.length}/${total})`}
        </button>
      ) : null}
    </AdminSection>
  );
}
