import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MapDisplay } from './components/MapDisplay';
import { PinDetailScreen } from './screens/PinDetailScreen';
import { GuideScreen } from './screens/GuideScreen';
import { PlanPlaceScreen } from './screens/PlanPlaceScreen';
import { clearGuideCache } from './utils/guideCache';
import { startUploadQueue } from './utils/runTracker';
import { LoginScreen } from './screens/LoginScreen';
import { AdminScreen } from './screens/AdminScreen';
import { ZipSelect } from './components/ZipSelect';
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
import { COMPLEXES, planPinsOf } from './utils/siteModel';
import { isNumberOnly, isPlanPin, parseComplexQuery, searchComplex } from './utils/complexes';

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
  /** Complex picked in search ("Burbank"); the search text then looks inside it */
  const [complexId, setComplexId] = useState<string | null>(null);
  const [complexPins, setComplexPins] = useState<Pin[]>([]);
  const [searchFocused, setSearchFocused] = useState(false);
  /** Unit picked from search ("57" in 57 · 58), so Guide me can start on it */
  const [pickedUnit, setPickedUnit] = useState<{ pinId: string; unit: number } | null>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const [zipAreas, setZipAreas] = useState<ZipAreaDef[]>([]);
  const [zipHouses, setZipHouses] = useState<HouseRecord[]>([]);
  const [queriedHouses, setQueriedHouses] = useState<HouseRecord[]>([]);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [selectedDestination, setSelectedDestination] = useState<Building | null>(null);
  const [selectedPin, setSelectedPin] = useState<Pin | null>(null);
  const [inspectedPin, setInspectedPin] = useState<Pin | null>(null);
  const [guidePin, setGuidePin] = useState<Pin | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingDestinations, setLoadingDestinations] = useState(true);
  const [showAddressLookup, setShowAddressLookup] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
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

  // Send any saved route recordings now, when signal returns, and every minute
  const driverIdForUpload = session?.user.role === 'driver' ? session.user.id : null;
  useEffect(() => {
    if (!driverIdForUpload) return;
    return startUploadQueue(driverIdForUpload);
  }, [driverIdForUpload]);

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
  // A bare number is searched only inside a chosen complex
  const numberWithoutComplex = complexId === null && isNumberOnly(normalizedQuery);

  useEffect(() => {
    if (!session || normalizedQuery.length < 2 || numberWithoutComplex) {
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
  }, [normalizedQuery, numberWithoutComplex, session]);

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
    for (const p of complexPins) merged.set(p.id, p);
    // Places from a community plan are shown as a destination, not as a saved pin that can be edited
    if (selectedPin && !isPlanPin(selectedPin.id)) merged.set(selectedPin.id, selectedPin);
    return Array.from(merged.values());
  }, [pins, searchedPins, complexPins, selectedPin]);

  const complexSearch = useMemo(() => {
    const chosen = complexId ? COMPLEXES.find((c) => c.id === complexId) : undefined;
    if (chosen) return { complex: chosen, rest: searchQuery, typed: false };
    const parsed = parseComplexQuery(COMPLEXES, searchQuery);
    return parsed ? { ...parsed, typed: true } : null;
  }, [complexId, searchQuery]);
  const activeComplexId = complexSearch?.complex.id ?? null;

  // All pins of the complex, wherever the map is looking
  useEffect(() => {
    const complex = COMPLEXES.find((c) => c.id === activeComplexId);
    if (!session || !complex) {
      setComplexPins([]);
      return;
    }
    let cancelled = false;
    void listPinsPage({
      lat: complex.site.center.latitude,
      lng: complex.site.center.longitude,
      radius: 1000,
      limit: 500,
    })
      .then((page) => {
        if (!cancelled) setComplexPins(page.pins);
      })
      .catch(() => {
        if (!cancelled) setComplexPins([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeComplexId, session]);

  const complexHits = useMemo(
    () =>
      complexSearch
        ? searchComplex(
            complexSearch.complex,
            [...planPinsOf(complexSearch.complex), ...complexPins, ...pins, ...searchedPins],
            // Until the complex is picked, the rest of the search is not looked up
            complexSearch.typed ? '' : complexSearch.rest
          )
        : null,
    [complexSearch, complexPins, pins, searchedPins]
  );
  const complexPinIds = useMemo(
    () => (complexHits ? new Set(complexHits.map((h) => h.pin.id)) : null),
    [complexHits]
  );
  const complexFocus = useMemo(() => {
    const complex = COMPLEXES.find((c) => c.id === complexId);
    return complex
      ? { key: `complex:${complex.id}`, ...complex.site.center, zoom: 17 }
      : null;
  }, [complexId]);

  const planDestination = useMemo<Building | null>(
    () =>
      selectedPin && isPlanPin(selectedPin.id)
        ? {
            id: selectedPin.id,
            name: selectedPin.name,
            address: selectedPin.address ?? undefined,
            entranceLat: selectedPin.latitude,
            entranceLng: selectedPin.longitude,
          }
        : null,
    [selectedPin]
  );

  const pickComplex = (id: string, rest: string) => {
    setComplexId(id);
    setSearchQuery(rest);
    setSelectedDestination(null);
  };
  const clearComplex = () => {
    setComplexId(null);
    setSearchQuery('');
  };

  const searchResults = useMemo(() => {
    if (!normalizedQuery || numberWithoutComplex) return [];
    const source = normalizedQuery.length >= 2 && searchedPins.length > 0 ? searchedPins : pins;
    return source.filter(
      (p) =>
        p.name.toLowerCase().includes(normalizedQuery) ||
        (p.address ?? '').toLowerCase().includes(normalizedQuery) ||
        (p.notes ?? '').toLowerCase().includes(normalizedQuery)
    );
  }, [pins, searchedPins, normalizedQuery, numberWithoutComplex]);

  // The menu only slides over the map on narrow screens; on wide ones it is always showing
  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeMenu, menuOpen]);

  if (!authReady) {
    return (
      <div className="loading-screen" role="status">
        <div className="loading-text">Loading…</div>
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
        onDriverContinue={async (name, pin) => {
          const s = await driverContinue(name, pin);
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

  const showResults = normalizedQuery.length > 0 || (complexId !== null && searchFocused);
  const zipOptions = areas.map((area) => {
    const zip = zipAreas.find((z) => z.id === area.id);
    const detail = zip
      ? [area.name.includes(zip.zipCode) ? '' : zip.zipCode, [zip.city, zip.state].filter(Boolean).join(', ')]
          .filter(Boolean)
          .join(' · ')
      : '';
    return { id: area.id, name: area.name, detail };
  });

  return (
    <div className="app-container">
      <div className="search-container">
        <div className="top-bar">
          <button
            ref={menuButtonRef}
            type="button"
            className="small-btn menu-btn"
            onClick={() => setMenuOpen(true)}
            aria-expanded={menuOpen}
            aria-controls="side-bar"
          >
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path d="M2 4h14M2 9h14M2 14h14" stroke="currentColor" strokeWidth="2.5" />
            </svg>
            Menu
          </button>

          <div className="search-input-wrap">
            <div className={`search-field ${complexSearch && !complexSearch.typed ? 'search-field-chip' : ''}`}>
              {complexSearch && !complexSearch.typed ? (
                <button
                  type="button"
                  className="search-chip"
                  onClick={clearComplex}
                  aria-label={`Stop searching only in ${complexSearch.complex.name}`}
                >
                  {complexSearch.complex.name} <span aria-hidden="true">✕</span>
                </button>
              ) : null}
              <input
                type="text"
                className="search-input"
                placeholder={
                  complexSearch && !complexSearch.typed
                    ? `Building or unit # in ${complexSearch.complex.name}`
                    : 'Search complex, house #, name, or street'
                }
                aria-label="Search saved pins"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onFocus={() => setSearchFocused(true)}
                // A short delay lets a tap on a result land before the list closes
                onBlur={() => setTimeout(() => setSearchFocused(false), 200)}
                onKeyDown={(e) => {
                  if (e.key === 'Backspace' && !searchQuery && complexId) clearComplex();
                }}
                autoComplete="off"
                enterKeyHint="search"
              />
            </div>
            {showResults ? (
              <div className="results-dropdown">
                {loadingDestinations && pins.length === 0 ? (
                  <div className="dropdown-empty">Loading pins…</div>
                ) : loadError && pins.length === 0 ? (
                  <div className="dropdown-error">{loadError}</div>
                ) : complexSearch && complexSearch.typed ? (
                  // Pick the complex first; its building and unit numbers are searched after that
                  <button
                    type="button"
                    className="result-item result-complex"
                    onClick={() => pickComplex(complexSearch.complex.id, complexSearch.rest)}
                  >
                    <div className="result-title">{complexSearch.complex.name} complex</div>
                    <div className="result-subtitle">
                      {complexSearch.rest
                        ? `Tap to find ${complexSearch.rest} in this complex`
                        : 'Tap, then type a building or unit number'}
                    </div>
                  </button>
                ) : numberWithoutComplex ? (
                  <>
                    <div className="dropdown-empty">Pick a complex first, then type the number.</div>
                    {COMPLEXES.map((c) => (
                      <button
                        key={`complex:${c.id}`}
                        type="button"
                        className="result-item result-complex"
                        onClick={() => pickComplex(c.id, searchQuery.trim())}
                      >
                        <div className="result-title">{c.name} complex</div>
                        <div className="result-subtitle">Find {searchQuery.trim()} in {c.name}</div>
                      </button>
                    ))}
                  </>
                ) : complexSearch && complexHits ? (
                  <>
                    {complexHits.length > 0 ? (
                      complexHits.slice(0, 60).map(({ pin, unit, floor }) => (
                        <button
                          key={`complex-pin:${pin.id}`}
                          type="button"
                          className="result-item"
                          onClick={() => {
                            setSelectedPin(pin);
                            setSelectedDestination(null);
                            setPickedUnit(unit !== null ? { pinId: pin.id, unit } : null);
                            if (!complexId) setComplexId(complexSearch.complex.id);
                            setSearchQuery('');
                          }}
                        >
                          <div className="result-title">{pin.name}</div>
                          <div className="result-subtitle">
                            {isPlanPin(pin.id) && unit !== null ? `${pin.building}. ` : ''}
                            {unit !== null
                              ? `Unit ${unit}${floor ? `, floor ${floor}` : ''} · ${complexSearch.complex.name}`
                              : `${complexSearch.complex.name} complex`}
                          </div>
                        </button>
                      ))
                    ) : (
                      <div className="dropdown-empty">
                        {complexPins.length === 0 && !complexSearch.rest
                          ? 'Loading buildings…'
                          : `No building in ${complexSearch.complex.name} has that number.`}
                      </div>
                    )}
                  </>
                ) : searchResults.length > 0 ? (
                  searchResults.map((pin) => (
                    <button
                      key={`pin:${pin.id}`}
                      type="button"
                      className="result-item"
                      onClick={() => {
                        setSelectedPin(pin);
                        setSelectedDestination(null);
                        setPickedUnit(null);
                        setSearchQuery('');
                      }}
                    >
                      <div className="result-title">{pin.name}</div>
                      {pin.building || pin.address || pin.notes ? (
                        <div className="result-subtitle">
                          {pin.building
                            ? `${pin.building}${pin.floor ? `, floor ${pin.floor}` : ''}`
                            : pin.address || pin.notes}
                        </div>
                      ) : null}
                    </button>
                  ))
                ) : (
                  <div className="dropdown-empty">No pins match. Try a house number or street name.</div>
                )}
              </div>
            ) : null}
          </div>
        </div>

        {menuOpen ? (
          <div className="side-backdrop" onClick={closeMenu} aria-hidden="true" />
        ) : null}

        <aside id="side-bar" className={`side-bar ${menuOpen ? 'side-bar-open' : ''}`} aria-label="Menu">
          <div className="side-head">
            <div className="role-text">
              {session.user.role === 'driver' ? `Driver: ${session.user.name}` : 'Admin'}
            </div>
            <button type="button" className="small-btn side-close" onClick={closeMenu}>
              Close
            </button>
          </div>

          {areas.length > 0 ? (
            <ZipSelect
              options={zipOptions}
              selectedId={selectedAreaId}
              onSelect={(id) => {
                setSelectedAreaId(id);
                setSelectedDestination(null);
                setSelectedPin(null);
                setSearchQuery('');
                const building = destinations.find((d) => d.id === `zip-${id}`);
                if (building) setSelectedDestination(building);
                else pendingAreaFocus.current = id;
                closeMenu();
              }}
            />
          ) : null}

          <button
            type="button"
            className={`small-btn ${showAddressLookup ? 'small-btn-active' : ''}`}
            onClick={() => {
              setShowAddressLookup((prev) => !prev);
              setAdminLookupError(null);
            }}
            aria-expanded={showAddressLookup}
          >
            Find address
          </button>

        {showAddressLookup ? (
          <div className="admin-address-panel">
            <form className="admin-address-form" onSubmit={(e) => void handleAdminAddressQuery(e)}>
              <input
                type="text"
                className="search-input admin-address-input"
                placeholder="Address or house number"
                aria-label="Address or house number to find on the map"
                value={adminAddressQuery}
                onChange={(e) => setAdminAddressQuery(e.target.value)}
                autoFocus
                enterKeyHint="search"
              />
              <button type="submit" className="admin-query-btn" disabled={adminLookupBusy}>
                {adminLookupBusy ? 'Finding…' : 'Find on map'}
              </button>
            </form>
            {adminLookupError ? (
              <div className="admin-lookup-error" role="alert">
                {adminLookupError}
              </div>
            ) : null}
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
                        closeMenu();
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

          <div className="side-footer">
            {session.user.role === 'admin' ? (
              <button
                type="button"
                className="small-btn"
                onClick={() => {
                  setMenuOpen(false);
                  setShowAdmin(true);
                }}
              >
                Manage
              </button>
            ) : null}
            <button
              type="button"
              className="small-btn"
              onClick={() => {
                clearSession();
                void clearGuideCache();
                setSession(null);
                setShowAdmin(false);
                setShowAddressLookup(false);
                setMenuOpen(false);
              }}
            >
              Sign out
            </button>
          </div>
        </aside>
      </div>

      {selectedDestination || selectedPin ? (
        <div className="info-banner">
          <div className="info-banner-text">
            <span className="info-banner-kicker">Target</span>
            <strong className="info-banner-name">
              {selectedDestination?.name ?? selectedPin?.name}
            </strong>
          </div>
          <div className="info-banner-actions">
            {selectedPin ? (
              <button
                type="button"
                className="banner-btn banner-btn-primary"
                onClick={() => setInspectedPin(selectedPin)}
              >
                {isPlanPin(selectedPin.id) ? 'Where it is' : <>Steps &amp; Photos</>}
              </button>
            ) : null}
            {selectedPin ? (
              <button type="button" className="banner-btn" onClick={() => setGuidePin(selectedPin)}>
                Guide me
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
        destination={planDestination ?? selectedDestination}
        selectedPin={planDestination ? null : selectedPin}
        query={numberWithoutComplex ? '' : searchQuery}
        pinFilterIds={complexPinIds}
        focus={complexFocus}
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
        onGuidePin={setGuidePin}
        inspectionActive={!!inspectedPin}
        onRequestAdd={async (input) => {
          await createAddRequest(input);
        }}
      />

      {guidePin ? (
        <div className="detail-overlay">
          <GuideScreen
            key={guidePin.id}
            pin={guidePin}
            initialUnit={pickedUnit?.pinId === guidePin.id ? pickedUnit.unit : null}
            driverId={session.user.role === 'driver' ? session.user.id : null}
            onClose={() => setGuidePin(null)}
          />
        </div>
      ) : null}

      {inspectedPin ? (
        <div className="detail-overlay">
          {isPlanPin(inspectedPin.id) ? (
            <PlanPlaceScreen
              key={inspectedPin.id}
              pin={inspectedPin}
              initialUnit={pickedUnit?.pinId === inspectedPin.id ? pickedUnit.unit : null}
              onGuide={(unit) => {
                setPickedUnit(unit !== null ? { pinId: inspectedPin.id, unit } : null);
                setInspectedPin(null);
                setGuidePin(inspectedPin);
              }}
              onClose={() => setInspectedPin(null)}
            />
          ) : (
          <PinDetailScreen
            key={inspectedPin.id}
            pin={inspectedPin}
            role={session.user.role}
            initialUnit={pickedUnit?.pinId === inspectedPin.id ? pickedUnit.unit : null}
            onClose={() => {
              setInspectedPin(null);
              void refreshPins();
            }}
          />
          )}
        </div>
      ) : null}
    </div>
  );
}
