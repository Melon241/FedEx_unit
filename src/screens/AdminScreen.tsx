import React, { useEffect, useState } from 'react';
import {
  createArea,
  deleteArea,
  listAreasPage,
  updateArea,
  type ZipAreaDef,
} from '../api/houses';
import {
  approveRequest,
  listDriversPage,
  listRequestsPage,
  rejectRequest,
  type DriverSummary,
  type LocationRequest,
} from '../api/requests';

const PAGE_SIZE = 20;

export function AdminScreen({ onClose }: { onClose: () => void }) {
  const [requests, setRequests] = useState<LocationRequest[]>([]);
  const [requestsTotal, setRequestsTotal] = useState(0);
  const [requestsHasMore, setRequestsHasMore] = useState(false);

  const [drivers, setDrivers] = useState<DriverSummary[]>([]);
  const [driversTotal, setDriversTotal] = useState(0);
  const [driversHasMore, setDriversHasMore] = useState(false);

  const [areas, setAreas] = useState<ZipAreaDef[]>([]);
  const [areasTotal, setAreasTotal] = useState(0);
  const [areasHasMore, setAreasHasMore] = useState(false);

  const [newZipCode, setNewZipCode] = useState('');
  const [newCity, setNewCity] = useState('');
  const [newState, setNewState] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [savingArea, setSavingArea] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState<'requests' | 'drivers' | 'areas' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [reqPage, drvPage, areaPage] = await Promise.all([
        listRequestsPage({ limit: PAGE_SIZE, offset: 0 }),
        listDriversPage({ limit: PAGE_SIZE, offset: 0 }),
        listAreasPage({ includeInactive: true, limit: PAGE_SIZE, offset: 0 }),
      ]);
      setRequests(reqPage.requests);
      setRequestsTotal(reqPage.total);
      setRequestsHasMore(reqPage.hasMore);

      setDrivers(drvPage.drivers);
      setDriversTotal(drvPage.total);
      setDriversHasMore(drvPage.hasMore);

      setAreas(areaPage.areas);
      setAreasTotal(areaPage.total);
      setAreasHasMore(areaPage.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const act = async (fn: () => Promise<void>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
    }
  };

  const handleAddZip = async (e: React.FormEvent) => {
    e.preventDefault();
    const zipCode = newZipCode.trim();
    if (!zipCode) {
      setError('ZIP / postal code is required.');
      return;
    }
    setSavingArea(true);
    setError(null);
    try {
      await createArea({
        zipCode,
        name: newLabel.trim() || undefined,
        city: newCity.trim() || undefined,
        state: newState.trim() || undefined,
      });
      setNewZipCode('');
      setNewCity('');
      setNewState('');
      setNewLabel('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add ZIP area.');
    } finally {
      setSavingArea(false);
    }
  };

  const loadMoreRequests = async () => {
    setLoadingMore('requests');
    try {
      const page = await listRequestsPage({ limit: PAGE_SIZE, offset: requests.length });
      setRequests((prev) => [...prev, ...page.requests]);
      setRequestsTotal(page.total);
      setRequestsHasMore(page.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load more requests');
    } finally {
      setLoadingMore(null);
    }
  };

  const loadMoreDrivers = async () => {
    setLoadingMore('drivers');
    try {
      const page = await listDriversPage({ limit: PAGE_SIZE, offset: drivers.length });
      setDrivers((prev) => [...prev, ...page.drivers]);
      setDriversTotal(page.total);
      setDriversHasMore(page.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load more drivers');
    } finally {
      setLoadingMore(null);
    }
  };

  const loadMoreAreas = async () => {
    setLoadingMore('areas');
    try {
      const page = await listAreasPage({
        includeInactive: true,
        limit: PAGE_SIZE,
        offset: areas.length,
      });
      setAreas((prev) => [...prev, ...page.areas]);
      setAreasTotal(page.total);
      setAreasHasMore(page.hasMore);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load more service areas');
    } finally {
      setLoadingMore(null);
    }
  };

  return (
    <div className="admin-container">
      <div className="admin-header">
        <h2 className="admin-title">Admin Management</h2>
        <button type="button" onClick={onClose} className="admin-close-btn">
          Close
        </button>
      </div>
      {error ? <div className="error-banner">{error}</div> : null}
      {loading ? (
        <div className="center-muted">Loading...</div>
      ) : (
        <div className="admin-scroll">
          <div className="admin-section">Service Areas ({areasTotal})</div>
          <form className="admin-card admin-zip-form" onSubmit={(e) => void handleAddZip(e)}>
            <div className="admin-zip-grid">
              <input
                type="text"
                className="sheet-input"
                placeholder="ZIP code * (e.g. 90210)"
                value={newZipCode}
                onChange={(e) => setNewZipCode(e.target.value)}
                required
              />
              <input
                type="text"
                className="sheet-input"
                placeholder="City (optional)"
                value={newCity}
                onChange={(e) => setNewCity(e.target.value)}
              />
              <input
                type="text"
                className="sheet-input"
                placeholder="State (optional)"
                value={newState}
                onChange={(e) => setNewState(e.target.value)}
              />
              <input
                type="text"
                className="sheet-input"
                placeholder="Display label (optional)"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
              />
            </div>
            <button
              type="submit"
              className="admin-btn admin-approve admin-zip-submit"
              disabled={savingArea}
            >
              {savingArea ? 'Adding ZIP Area…' : 'Add ZIP Area'}
            </button>
          </form>

          {areas.length === 0 ? (
            <div className="admin-card">
              <div className="admin-meta">No service areas configured yet.</div>
            </div>
          ) : (
            areas.map((area) => (
              <div key={area.id} className="admin-card">
                <div className="admin-area-header">
                  <div className="admin-name">{area.name}</div>
                  <span
                    className={`admin-status ${area.active ? 'admin-status-active' : 'admin-status-inactive'}`}
                  >
                    {area.active ? 'Active' : 'Disabled'}
                  </span>
                </div>
                <div className="admin-meta">
                  Code: {area.zipCode}
                  {area.city || area.state
                    ? ` · ${[area.city, area.state].filter(Boolean).join(', ')}`
                    : ''}
                </div>
                <div className="admin-row">
                  <button
                    type="button"
                    className="admin-btn admin-secondary-btn"
                    onClick={() =>
                      void act(async () => {
                        await updateArea(area.id, { active: !area.active });
                      })
                    }
                  >
                    {area.active ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    className="admin-btn admin-reject"
                    onClick={() => void act(() => deleteArea(area.id))}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))
          )}
          {areasHasMore ? (
            <button
              type="button"
              className="admin-load-more-btn"
              disabled={loadingMore === 'areas'}
              onClick={() => void loadMoreAreas()}
            >
              {loadingMore === 'areas' ? 'Loading…' : `Load more areas (${areas.length}/${areasTotal})`}
            </button>
          ) : null}

          <div className="admin-section">Location Requests ({requestsTotal})</div>
          {requests.length === 0 ? (
            <div className="admin-card">
              <div className="admin-meta">No location requests yet.</div>
            </div>
          ) : (
            requests.map((item) => (
              <div key={item.id} className="admin-card">
                <div className="admin-name">
                  {item.type.toUpperCase()} - {item.status}
                </div>
                <div className="admin-meta">By {item.requestedBy}</div>
                <div className="admin-meta">{item.name ?? item.pinId ?? ''}</div>
                {item.address ? <div className="admin-meta">{item.address}</div> : null}
                {item.notes ? <div className="admin-meta">Notes: {item.notes}</div> : null}
                {item.status === 'pending' ? (
                  <div className="admin-row">
                    <button
                      type="button"
                      className="admin-btn admin-approve"
                      onClick={() => void act(() => approveRequest(item.id))}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-reject"
                      onClick={() => void act(() => rejectRequest(item.id))}
                    >
                      Reject
                    </button>
                  </div>
                ) : null}
              </div>
            ))
          )}
          {requestsHasMore ? (
            <button
              type="button"
              className="admin-load-more-btn"
              disabled={loadingMore === 'requests'}
              onClick={() => void loadMoreRequests()}
            >
              {loadingMore === 'requests'
                ? 'Loading…'
                : `Load more requests (${requests.length}/${requestsTotal})`}
            </button>
          ) : null}

          <div className="admin-section">Drivers ({driversTotal})</div>
          {drivers.length === 0 ? (
            <div className="admin-card">
              <div className="admin-meta">No driver sessions yet.</div>
            </div>
          ) : (
            drivers.map((d) => (
              <div key={d.id} className="admin-card">
                <div className="admin-name">{d.name}</div>
                <div className="admin-meta">{new Date(d.createdAt).toLocaleString()}</div>
              </div>
            ))
          )}
          {driversHasMore ? (
            <button
              type="button"
              className="admin-load-more-btn"
              disabled={loadingMore === 'drivers'}
              onClick={() => void loadMoreDrivers()}
            >
              {loadingMore === 'drivers'
                ? 'Loading…'
                : `Load more drivers (${drivers.length}/${driversTotal})`}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
