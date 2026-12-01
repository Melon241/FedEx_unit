import React, { useEffect, useState } from 'react';
import {
  approveRequest,
  listDrivers,
  listRequests,
  rejectRequest,
  type LocationRequest,
} from '../api/requests';

export function AdminScreen({ onClose }: { onClose: () => void }) {
  const [requests, setRequests] = useState<LocationRequest[]>([]);
  const [drivers, setDrivers] = useState<Array<{ id: string; name: string; createdAt: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [r, d] = await Promise.all([listRequests(), listDrivers()]);
      setRequests(r);
      setDrivers(d);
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
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed');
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
          <div className="admin-section">Location Requests</div>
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

          <div className="admin-section">Drivers</div>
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
        </div>
      )}
    </div>
  );
}
