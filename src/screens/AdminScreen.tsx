import React, { useEffect, useState } from 'react';
import {
  createArea,
  deleteArea,
  listAreasPage,
  updateArea,
  type ZipAreaDef,
} from '../api/houses';
import { AdminSection } from '../components/AdminSection';
import { AuthImage } from '../components/AuthImage';
import { RunsSection } from '../components/RunsSection';
import { PlansSection } from '../components/PlansSection';
import {
  approveReviewItem,
  listReviewItems,
  rejectReviewItem,
  type ReviewItem,
} from '../api/steps';
import {
  approveRequest,
  createDriver,
  listDriversPage,
  listRequestsPage,
  rejectRequest,
  resetDriverPin,
  revokeDriverPin,
  type DriverSummary,
  type IssuedPin,
  type LocationRequest,
} from '../api/requests';

const PAGE_SIZE = 20;

export function AdminScreen({ onClose }: { onClose: () => void }) {
  const [requests, setRequests] = useState<LocationRequest[]>([]);
  const [requestsTotal, setRequestsTotal] = useState(0);
  const [requestsHasMore, setRequestsHasMore] = useState(false);

  const [reviewItems, setReviewItems] = useState<ReviewItem[]>([]);

  const [drivers, setDrivers] = useState<DriverSummary[]>([]);
  const [driversTotal, setDriversTotal] = useState(0);
  const [driversHasMore, setDriversHasMore] = useState(false);

  const [newDriverName, setNewDriverName] = useState('');
  const [issuedPin, setIssuedPin] = useState<IssuedPin | null>(null);
  const [savingDriver, setSavingDriver] = useState(false);
  const [shownPins, setShownPins] = useState<Set<string>>(() => new Set());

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
      const [reqPage, drvPage, areaPage, review] = await Promise.all([
        listRequestsPage({ limit: PAGE_SIZE, offset: 0 }),
        listDriversPage({ limit: PAGE_SIZE, offset: 0 }),
        listAreasPage({ includeInactive: true, limit: PAGE_SIZE, offset: 0 }),
        listReviewItems(),
      ]);
      setReviewItems(
        [...review].sort(
          (a, b) =>
            a.pinName.localeCompare(b.pinName) ||
            a.stepKey.localeCompare(b.stepKey) ||
            a.createdAt.localeCompare(b.createdAt)
        )
      );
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

  const driverAction = async (fn: () => Promise<void>) => {
    setSavingDriver(true);
    setError(null);
    try {
      await fn();
      const page = await listDriversPage({ limit: Math.max(PAGE_SIZE, drivers.length + 1), offset: 0 });
      setDrivers(page.drivers);
      setDriversTotal(page.total);
      setDriversHasMore(page.hasMore);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed';
      setError(message);
      window.alert(message);
    } finally {
      setSavingDriver(false);
    }
  };

  const handleAddDriver = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newDriverName.trim();
    if (!name) return;
    void driverAction(async () => {
      setIssuedPin(await createDriver(name));
      setNewDriverName('');
    });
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
        <h2 className="admin-title">Manage</h2>
        <button type="button" onClick={onClose} className="admin-close-btn">
          Back to map
        </button>
      </div>
      {error ? (
        <div className="error-banner" role="alert">
          {error}
        </div>
      ) : null}
      {loading ? (
        <div className="center-muted" role="status">
          Loading…
        </div>
      ) : (
        <div className="admin-scroll">
          <AdminSection id="areas" title="Service areas" count={areasTotal}>
          <form className="admin-card admin-zip-form" onSubmit={(e) => void handleAddZip(e)}>
            <div className="admin-zip-grid">
              <label className="admin-field">
                ZIP code
                <input
                  type="text"
                  className="sheet-input"
                  value={newZipCode}
                  onChange={(e) => setNewZipCode(e.target.value)}
                  inputMode="numeric" autoComplete="off" required
                />
              </label>
              <label className="admin-field">
                City (optional)
                <input
                  type="text"
                  className="sheet-input"
                  value={newCity}
                  onChange={(e) => setNewCity(e.target.value)}
                  autoCapitalize="words"
                />
              </label>
              <label className="admin-field">
                State (optional)
                <input
                  type="text"
                  className="sheet-input"
                  value={newState}
                  onChange={(e) => setNewState(e.target.value)}
                  autoCapitalize="characters"
                />
              </label>
              <label className="admin-field">
                Display label (optional)
                <input
                  type="text"
                  className="sheet-input"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                />
              </label>
            </div>
            <button
              type="submit"
              className="admin-btn admin-approve admin-zip-submit"
              disabled={savingArea}
            >
              {savingArea ? 'Adding ZIP area…' : 'Add ZIP area'}
            </button>
          </form>

          {areas.length === 0 ? (
            <div className="admin-card">
              <div className="admin-meta">No service areas yet. Add a ZIP code above.</div>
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
                    onClick={() => {
                      if (window.confirm(`Remove ${area.name}? This can't be undone.`)) {
                        void act(() => deleteArea(area.id));
                      }
                    }}
                  >
                    Remove area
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
          </AdminSection>

          <AdminSection id="review" title="Step changes waiting" count={reviewItems.length}>
          {reviewItems.length === 0 ? (
            <div className="admin-card">
              <div className="admin-meta">
                Nothing waiting. Drivers' suggested photos and text show up here.
              </div>
            </div>
          ) : (
            reviewItems.map((item) => {
              const rivals = reviewItems.filter(
                (o) => o.pinId === item.pinId && o.stepKey === item.stepKey
              ).length;
              return (
                <div key={item.id} className="admin-card">
                  <div className="admin-area-header">
                    <div className="admin-name">{item.pinName}</div>
                    <span className="admin-status admin-status-pending">
                      {item.isNewStep ? 'new step' : 'change'}
                    </span>
                  </div>
                  {item.building ? (
                    <div className="admin-meta">
                      {item.building}
                      {item.floor ? `, floor ${item.floor}` : ''}
                    </div>
                  ) : null}
                  <div className="admin-meta">From {item.driverName ?? 'a driver'}</div>
                  {rivals > 1 ? (
                    <div className="admin-meta">
                      {rivals} suggestions for this step. Approving one rejects the others.
                    </div>
                  ) : null}
                  {item.title ? (
                    <div className="review-block">
                      <div className="review-label">Suggested text</div>
                      <div>{item.title}</div>
                      {!item.isNewStep ? (
                        <div className="admin-meta">Now: {item.currentTitle ?? 'no saved text'}</div>
                      ) : null}
                    </div>
                  ) : null}
                  {item.photoUri ? (
                    <div className="review-block">
                      <div className="review-label">Suggested photo</div>
                      <AuthImage src={item.photoUri} alt="Suggested photo" className="review-photo" />
                      {item.currentPhotoUri ? (
                        <>
                          <div className="review-label">Photo now</div>
                          <AuthImage src={item.currentPhotoUri} alt="Current photo" className="review-photo" />
                        </>
                      ) : (
                        <div className="admin-meta">No photo yet for this step.</div>
                      )}
                    </div>
                  ) : null}
                  <div className="admin-row">
                    <button
                      type="button"
                      className="admin-btn admin-approve"
                      onClick={() => void act(async () => void (await approveReviewItem(item.id)))}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="admin-btn admin-reject"
                      onClick={() => void act(() => rejectReviewItem(item.id))}
                    >
                      Reject
                    </button>
                  </div>
                </div>
              );
            })
          )}
          </AdminSection>

          <PlansSection />

          <RunsSection />

          <AdminSection id="requests" title="Location requests" count={requestsTotal}>
          {requests.length === 0 ? (
            <div className="admin-card">
              <div className="admin-meta">
                No requests yet. Drivers' add and delete requests show up here.
              </div>
            </div>
          ) : (
            requests.map((item) => (
              <div key={item.id} className="admin-card">
                <div className="admin-area-header">
                  <div className="admin-name">
                    {item.type === 'add' ? 'Add pin' : 'Delete pin'}
                  </div>
                  <span className={`admin-status admin-status-${item.status}`}>{item.status}</span>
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
          </AdminSection>

          <AdminSection id="drivers" title="Drivers" count={driversTotal}>
          <form className="admin-card" onSubmit={handleAddDriver}>
            <label className="admin-field">
              New driver's name
              <input
                type="text"
                className="sheet-input"
                value={newDriverName}
                onChange={(e) => setNewDriverName(e.target.value)}
                autoCapitalize="words"
                autoComplete="off"
                maxLength={120}
                required
              />
            </label>
            <button type="submit" className="admin-btn admin-approve admin-zip-submit" disabled={savingDriver}>
              Add driver
            </button>
          </form>

          {issuedPin ? (
            <div
              className="admin-card admin-pin-card"
              role="status"
              ref={(el) => el?.scrollIntoView({ block: 'nearest' })}
            >
              <div className="admin-name">PIN for {issuedPin.driver.name}</div>
              <div className="admin-pin">{issuedPin.pin}</div>
              <div className="admin-meta">Give it to the driver. You can see it again under their name below.</div>
              <div className="admin-row">
                <button type="button" className="admin-btn admin-secondary-btn" onClick={() => setIssuedPin(null)}>
                  Done
                </button>
              </div>
            </div>
          ) : null}

          {drivers.length === 0 ? (
            <div className="admin-card">
              <div className="admin-meta">No drivers yet. Add one above to get a PIN.</div>
            </div>
          ) : (
            drivers.map((d) => (
              <div key={d.id} className="admin-card">
                <div className="admin-name">{d.name}</div>
                <div className="admin-meta">{d.hasPin ? 'Can sign in' : "No PIN, can't sign in"}</div>
                {d.hasPin ? (
                  d.pin ? (
                    <div className="admin-pin-row">
                      <span className="admin-pin-small" aria-label={shownPins.has(d.id) ? `PIN ${d.pin.split('').join(' ')}` : 'PIN hidden'}>
                        {shownPins.has(d.id) ? d.pin : '••••••'}
                      </span>
                      <button
                        type="button"
                        className="admin-btn admin-secondary-btn"
                        aria-pressed={shownPins.has(d.id)}
                        onClick={() =>
                          setShownPins((prev) => {
                            const next = new Set(prev);
                            if (next.has(d.id)) next.delete(d.id);
                            else next.add(d.id);
                            return next;
                          })
                        }
                      >
                        {shownPins.has(d.id) ? 'Hide PIN' : 'Show PIN'}
                      </button>
                    </div>
                  ) : (
                    <div className="admin-meta">
                      This PIN was made before PINs could be shown again. Tap New PIN to make one you can see.
                    </div>
                  )
                ) : null}
                <div className="admin-row">
                  <button
                    type="button"
                    className="admin-btn admin-secondary-btn"
                    disabled={savingDriver}
                    onClick={() => {
                      if (!d.hasPin || window.confirm(`Replace the PIN for ${d.name}? The old one stops working.`)) {
                        void driverAction(async () => setIssuedPin(await resetDriverPin(d.id)));
                      }
                    }}
                  >
                    New PIN
                  </button>
                  {d.hasPin ? (
                    <button
                      type="button"
                      className="admin-btn admin-reject"
                      disabled={savingDriver}
                      onClick={() => {
                        if (window.confirm(`Remove access for ${d.name}? They are signed out right away.`)) {
                          void driverAction(async () => {
                            await revokeDriverPin(d.id);
                            setIssuedPin(null);
                          });
                        }
                      }}
                    >
                      Remove access
                    </button>
                  ) : null}
                </div>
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
          </AdminSection>
        </div>
      )}
    </div>
  );
}
