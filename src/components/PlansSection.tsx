import { useCallback, useEffect, useRef, useState } from 'react';
import {
  deletePlan,
  listBuildings,
  prepareFloorPlan,
  uploadPlan,
  type BuildingEntry,
} from '../api/plans';
import { AdminSection } from './AdminSection';
import { AuthImage } from './AuthImage';

/** Admin: one floor plan picture per building. */
export function PlansSection() {
  const [buildings, setBuildings] = useState<BuildingEntry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const target = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      setBuildings(await listBuildings());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load buildings.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const choose = (building: string) => {
    target.current = building;
    setError(null);
    setNotice(null);
    fileRef.current?.click();
  };

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const building = target.current;
    if (!file || !building) return;
    setBusy(building);
    setError(null);
    try {
      const prepared = await prepareFloorPlan(file);
      await uploadPlan(building, prepared.blob, prepared.width, prepared.height);
      setNotice(`Floor plan saved for ${building}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the plan.');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (b: BuildingEntry) => {
    if (!b.plan || !window.confirm(`Remove the floor plan for ${b.building}?`)) return;
    setBusy(b.building);
    setError(null);
    try {
      await deletePlan(b.plan.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the plan.');
    } finally {
      setBusy(null);
    }
  };

  return (
    <AdminSection id="plans" title="Floor plans" count={buildings.length}>
      <input
        ref={fileRef}
        type="file"
        accept="image/jpeg,image/png"
        hidden
        onChange={(e) => void onFile(e)}
      />
      {error ? <div className="error-banner">{error}</div> : null}
      {notice ? <div className="info-notice">{notice}</div> : null}
      {buildings.length === 0 ? (
        <div className="admin-card">
          <div className="admin-meta">
            No buildings yet. Give a room a building name when you edit its pin, then add its plan here.
          </div>
        </div>
      ) : (
        buildings.map((b) => (
          <div key={b.building} className="admin-card">
            <div className="admin-name">{b.building}</div>
            <div className="admin-meta">
              {b.roomCount} {b.roomCount === 1 ? 'room' : 'rooms'} · {b.plan ? 'plan added' : 'no plan yet'}
            </div>
            {b.plan ? <AuthImage src={b.plan.imageUrl} alt={`Plan of ${b.building}`} className="review-photo" /> : null}
            <button type="button" className="run-btn run-btn-main" disabled={busy === b.building} onClick={() => choose(b.building)}>
              {busy === b.building ? 'Saving…' : b.plan ? 'Replace plan (JPG or PNG)' : 'Add plan (JPG or PNG)'}
            </button>
            {b.plan ? (
              <button type="button" className="run-btn" disabled={busy === b.building} onClick={() => void remove(b)}>
                Remove plan
              </button>
            ) : null}
          </div>
        ))
      )}
    </AdminSection>
  );
}
