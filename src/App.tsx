import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapDisplay } from './components/MapDisplay';
import { PinDetailScreen } from './screens/PinDetailScreen';
import { LoginScreen } from './screens/LoginScreen';
import { AdminScreen } from './screens/AdminScreen';
import { apiFetch } from './api/client';
import { geocodeQuery, type GeocodeResult } from './api/geocode';
import { listHouses, type HouseRecord, type ZipAreaDef, type ZipBounds } from './api/houses';
import { listPinsPage, type Pin } from './api/pins';
import {
  adminLogin,
  clearSession,
  driverContinue,
  fetchMe,
  loadSession,
  saveSession,
  type AuthSession,
} from './api/auth';
import { createAddRequest } from './api/requests';

type Building = {
  id: string;
  name: string;
  address?: string;
  entranceLat?: number;
  entranceLng?: number;
};

type Area = { id: string; name: string };

const toBuilding = (result: GeocodeResult): Building => ({
  id: `place:${result.id}`,
  name: result.name,
  address: result.address,
  entranceLat: result.latitude,
  entranceLng: result.longitude,
});

const houseToBuilding = (house: HouseRecord): Building => ({
  id: house.id,
  name: `#${house.housenumber}${house.street ? ` ${house.street}` : ''}`,
  address: house.address,
  entranceLat: house.latitude,
  entranceLng: house.longitude,
});

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [destinations, setDestinations] = useState<Building[]>([]);
  const [pins, setPins] = useState<Pin[]>([]);
  const [searchedPins, setSearchedPins] = useState<Pin[]>([]);
  const [areas, setAreas] = useState<Area[]>([]);
  const [zipAreas, setZipAreas] = useState<ZipAreaDef[]>([]);
  const [zipHouses, setZipHouses] = useState<HouseRecord[]>([]);
  const [queriedHouses, setQueriedHouses] = useState<HouseRecord[]>([]);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [selectedDestination, setSelectedDestination] = useState<Building | null>(null);
  const [selectedPin, setSelectedPin] = useState<Pin | null>(null);
  const [inspectedPin, setInspectedPin] = useState<Pin | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingDestinations, setLoadingDestinations] = useState(true);
  const [showAddressLookup, setShowAddressLookup] = useState(false);
  const [adminAddressQuery, setAdminAddressQuery] = useState('');
  const [adminLookupBusy, setAdminLookupBusy] = useState(false);
  const [adminLookupError, setAdminLookupError] = useState<string | null>(null);
  const [adminLookupResults, setAdminLookupResults] = useState<Building[]>([]);
  const pendingAreaFocus = useRef<string | null>(null);
  const viewportBboxRef = useRef<ZipBounds | null>(null);
  const viewportReqIdRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = loadSession();
      if (cancelled) return;
      if (!stored) {
        setAuthReady(true);
        return;
      }
      try {
        const user = await fetchMe();
        if (!cancelled) setSession({ ...stored, user });
      } catch {
        clearSession();
        if (!cancelled) setSession(null);
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const loadAreasAndHouses = useCallback(async () => {
    if (!session) return;
    try {
      const [areasRes, housesRes] = await Promise.allSettled([
        apiFetch('/api/areas').then((res) => res.json() as Promise<{ areas?: Area[] }>),
        listHouses({ bbox: viewportBboxRef.current, limit: 250 }),
      ]);
      if (areasRes.status === 'fulfilled') {
        const next = Array.isArray(areasRes.value.areas) ? areasRes.value.areas : [];
        setAreas(next);
        setSelectedAreaId((prev) =>
          prev && next.some((a) => a.id === prev) ? prev : (next[0]?.id ?? null)
        );
      }
      if (housesRes.status === 'fulfilled') {
        setZipAreas(housesRes.value.areas);
        setZipHouses(housesRes.value.houses);
        if (areasRes.status !== 'fulfilled' && housesRes.value.areas.length > 0) {
          const next = housesRes.value.areas;
          setAreas(next.map((a) => ({ id: a.id, name: a.name })));
          setSelectedAreaId((prev) =>
            prev && next.some((a) => a.id === prev) ? prev : (next[0]?.id ?? null)
          );
        }
      }
    } catch (err) {
      console.warn('Could not load areas and house numbers', err);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    void loadAreasAndHouses();
  }, [loadAreasAndHouses, session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const loadData = async () => {
      setLoadingDestinations(true);
      const areaParam = selectedAreaId ? `&areaId=${encodeURIComponent(selectedAreaId)}` : '';
      const [destResult, pinResult] = await Promise.allSettled([
        apiFetch(`/api/search?query=${areaParam}`).then((res) => res.json()),
        listPinsPage({
          bbox: viewportBboxRef.current,
          limit: 250,
        }),
      ]);
      if (cancelled) return;
      if (destResult.status === 'fulfilled') {
        const results = (destResult.value as { results?: Building[] } | null)?.results;
        const nextDestinations = Array.isArray(results) ? results : [];
        setDestinations(nextDestinations);
        const focusAreaId = pendingAreaFocus.current;
        if (focusAreaId && (!selectedAreaId || focusAreaId === selectedAreaId)) {
          const target =
            nextDestinations.find((d) => d.id === `zip-${focusAreaId}`) ?? nextDestinations[0];
          if (target) setSelectedDestination(target);
          pendingAreaFocus.current = null;
        }
      } else {
        console.warn('Could not load destinations', destResult.reason);
      }
      if (pinResult.status === 'fulfilled') {
        setPins(pinResult.value.pins);
      } else {
        console.warn('Could not load pins', pinResult.reason);
      }
      setLoadError(
        destResult.status === 'rejected' && pinResult.status === 'rejected'
          ? 'Could not load data.'
          : null
      );
      setLoadingDestinations(false);
    };
    void loadData();
    return () => {
      cancelled = true;
    };
  }, [selectedAreaId, session]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  useEffect(() => {
    if (!session || normalizedQuery.length < 2) {
      setSearchedPins([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void listPinsPage({ query: normalizedQuery, limit: 50 })
        .then((page) => {
          if (!cancelled) setSearchedPins(page.pins);
        })
        .catch(() => {
          if (!cancelled) setSearchedPins([]);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [normalizedQuery, session]);

  const refreshPins = useCallback(async () => {
    try {
      const page = await listPinsPage({
        bbox: viewportBboxRef.current,
        limit: 250,
      });
      setPins(page.pins);
    } catch (err) {
      console.warn('Could not refresh pins', err);
    }
  }, []);

  const handleViewportChange = useCallback(
    (bounds: ZipBounds) => {
      viewportBboxRef.current = bounds;
      if (!session) return;
      const reqId = ++viewportReqIdRef.current;
      void Promise.allSettled([
        listPinsPage({ bbox: bounds, limit: 250 }),
        listHouses({ bbox: bounds, limit: 250 }),
      ]).then(([pinsRes, housesRes]) => {
        if (reqId !== viewportReqIdRef.current) return;
        if (pinsRes.status === 'fulfilled') {
          setPins(pinsRes.value.pins);
        }
        if (housesRes.status === 'fulfilled') {
          setZipAreas(housesRes.value.areas);
          setZipHouses(housesRes.value.houses);
        }
      });
    },
    [session]
  );

  const handleAdminAddressQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = adminAddressQuery.trim();
    if (trimmed.length < 2) {
      setAdminLookupError('Enter at least 2 characters for the address or house number.');
      return;
    }
    setAdminLookupBusy(true);
    setAdminLookupError(null);
    try {
      const [housesRes, geoRes] = await Promise.allSettled([
        listHouses({ query: trimmed, limit: 25 }),
        geocodeQuery(trimmed),
      ]);
      const matchedHouses =
        housesRes.status === 'fulfilled' ? housesRes.value.houses : [];
      if (matchedHouses.length > 0) {
        setQueriedHouses((prev) => {
          const merged = new Map<string, HouseRecord>();
          for (const h of [...prev, ...matchedHouses]) merged.set(h.id, h);
          return Array.from(merged.values());
        });
      }
      const houseBuildings = matchedHouses.map(houseToBuilding);
      const geoBuildings =
        geoRes.status === 'fulfilled' ? geoRes.value.map(toBuilding) : [];
      const combined = new Map<string, Building>();
      for (const b of [...houseBuildings, ...geoBuildings]) {
        const key = `${b.name.toLowerCase()}:${b.entranceLat?.toFixed(4) ?? ''}`;
        if (!combined.has(key)) combined.set(key, b);
      }
      const buildings = Array.from(combined.values());
      setAdminLookupResults(buildings);
      if (buildings.length === 0) {
        setAdminLookupError('No matching house number or address found on the map.');
      } else {
        setSelectedDestination(buildings[0]);
        setSelectedPin(null);
      }
    } catch (err) {
      setAdminLookupResults([]);
      setAdminLookupError(err instanceof Error ? err.message : 'Address lookup failed.');
    } finally {
      setAdminLookupBusy(false);
    }
  };

  const allHouses = useMemo(() => {
    const merged = new Map<string, HouseRecord>();
    for (const h of [...zipHouses, ...queriedHouses]) {
      merged.set(h.id, h);
    }
    return Array.from(merged.values());
  }, [queriedHouses, zipHouses]);

  const mapPins = useMemo(() => {
    const merged = new Map<string, Pin>();
    for (const p of pins) merged.set(p.id, p);
    for (const p of searchedPins) merged.set(p.id, p);
    if (selectedPin) merged.set(selectedPin.id, selectedPin);
    return Array.from(merged.values());
  }, [pins, searchedPins, selectedPin]);

  const searchResults = useMemo(() => {
    if (!normalizedQuery) return [];
    const source = normalizedQuery.length >= 2 && searchedPins.length > 0 ? searchedPins : pins;
    return source.filter(
      (p) =>
        p.name.toLowerCase().includes(normalizedQuery) ||
        (p.address ?? '').toLowerCase().includes(normalizedQuery) ||
        (p.notes ?? '').toLowerCase().includes(normalizedQuery)
    );
  }, [pins, searchedPins, normalizedQuery]);

  if (!authReady) {
    return (
      <div className="loading-screen">
        <div className="loading-text">Loading...</div>
      </div>
    );
  }

  if (!session) {
    return (
      <LoginScreen
        onAdminLogin={async (email, password) => {
          const s = await adminLogin(email, password);
          saveSession(s);
          setSession(s);
        }}
        onDriverContinue={async (name) => {
          const s = await driverContinue(name);
          saveSession(s);
          setSession(s);
        }}
      />
    );
  }

  if (showAdmin && session.user.role === 'admin') {
    return (
      <AdminScreen
        onClose={() => {
          setShowAdmin(false);
          void refreshPins();
          void loadAreasAndHouses();
        }}
      />
    );
  }

  const showResults = normalizedQuery.length > 0;

  return (
    <div className="app-container">
      <div className="search-container">
        <div className="top-bar">
          <div className="role-text">
            {session.user.role === 'driver' ? `Driver: ${session.user.name}` : ''}
          </div>
          <div className="top-actions">
            {session.user.role === 'admin' ? (
              <>
                <button
                  type="button"
                  className={`small-btn ${showAddressLookup ? 'small-btn-active' : ''}`}
                  onClick={() => {
                    setShowAddressLookup((prev) => !prev);
                    setAdminLookupError(null);
                  }}
                >
                  Find Address
                </button>
                <button type="button" className="small-btn" onClick={() => setShowAdmin(true)}>
                  Manage
                </button>
              </>
            ) : null}
            <button
              type="button"
              className="small-btn"
              onClick={() => {
                clearSession();
                setSession(null);
                setShowAdmin(false);
                setShowAddressLookup(false);
              }}
            >
              Sign out
            </button>
          </div>
        </div>

        {session.user.role === 'admin' && showAddressLookup ? (
          <div className="admin-address-panel">
            <form className="admin-address-form" onSubmit={(e) => void handleAdminAddressQuery(e)}>
              <input
                type="text"
                className="search-input admin-address-input"
                placeholder="Enter specific address to locate on map..."
                value={adminAddressQuery}
                onChange={(e) => setAdminAddressQuery(e.target.value)}
                autoFocus
              />
              <button type="submit" className="admin-query-btn" disabled={adminLookupBusy}>
                {adminLookupBusy ? 'Finding…' : 'Find on Map'}
              </button>
            </form>
            {adminLookupError ? <div className="admin-lookup-error">{adminLookupError}</div> : null}
            {adminLookupResults.length > 0 ? (
              <div className="admin-lookup-results">
                {adminLookupResults.map((item) => {
                  const active = selectedDestination?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`admin-lookup-item ${active ? 'admin-lookup-item-active' : ''}`}
                      onClick={() => {
                        setSelectedDestination(item);
                        setSelectedPin(null);
                      }}
                    >
                      <div className="result-title">{item.name}</div>
                      {item.address ? <div className="result-subtitle">{item.address}</div> : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="area-row">
          {areas.map((area) => {
            const active = area.id === selectedAreaId;
            return (
              <button
                key={area.id}
                type="button"
                className={`area-chip ${active ? 'area-chip-active' : ''}`}
                onClick={() => {
                  setSelectedAreaId(area.id);
                  setSelectedDestination(null);
                  setSelectedPin(null);
                  setSearchQuery('');
                  const building = destinations.find((d) => d.id === `zip-${area.id}`);
                  if (building) setSelectedDestination(building);
                  else pendingAreaFocus.current = area.id;
                }}
              >
                {area.name}
              </button>
            );
          })}
        </div>

        <div className="search-input-wrap">
          <input
            type="text"
            className="search-input"
            placeholder="Search pins by house #, name, or address..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            autoComplete="off"
          />
          {showResults ? (
            <div className="results-dropdown">
              {loadingDestinations && pins.length === 0 ? (
                <div className="dropdown-empty">Loading pins…</div>
              ) : loadError && pins.length === 0 ? (
                <div className="dropdown-error">{loadError}</div>
              ) : searchResults.length > 0 ? (
                searchResults.map((pin) => (
                  <button
                    key={`pin:${pin.id}`}
                    type="button"
                    className="result-item"
                    onClick={() => {
                      setSelectedPin(pin);
                      setSelectedDestination(null);
                      setSearchQuery('');
                    }}
                  >
                    <div className="result-title">📍 {pin.name}</div>
                    {pin.address || pin.notes ? (
                      <div className="result-subtitle">{pin.address || pin.notes}</div>
                    ) : null}
                  </button>
                ))
              ) : (
                <div className="dropdown-empty">No matching pins found</div>
              )}
            </div>
          ) : null}
        </div>
      </div>

      {selectedDestination || selectedPin ? (
        <div className="info-banner">
          <div className="info-banner-text">
            Target: {selectedDestination?.name ?? selectedPin?.name}
          </div>
          <div className="info-banner-actions">
            {selectedPin ? (
              <button
                type="button"
                className="banner-btn"
                onClick={() => setInspectedPin(selectedPin)}
              >
                Steps &amp; Photos
              </button>
            ) : null}
            <button
              type="button"
              className="banner-btn"
              onClick={() => {
                setSelectedDestination(null);
                setSelectedPin(null);
              }}
            >
              Clear
            </button>
          </div>
        </div>
      ) : null}

      <MapDisplay
        role={session.user.role}
        destination={selectedDestination}
        selectedPin={selectedPin}
        query={searchQuery}
        pins={mapPins}
        zipAreas={zipAreas}
        selectedAreaId={selectedAreaId}
        houses={allHouses}
        onSelectHouse={(house) => {
          setSelectedDestination(houseToBuilding(house));
          setSelectedPin(null);
        }}
        onViewportChange={handleViewportChange}
        onPinsChanged={refreshPins}
        onInspectPin={setInspectedPin}
        inspectionActive={!!inspectedPin}
        onRequestAdd={async (input) => {
          await createAddRequest(input);
        }}
      />

      {inspectedPin ? (
        <div className="detail-overlay">
          <PinDetailScreen
            key={inspectedPin.id}
            pin={inspectedPin}
            role={session.user.role}
            onClose={() => {
              setInspectedPin(null);
              void refreshPins();
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
