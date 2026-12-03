import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, TextInput, FlatList, TouchableOpacity } from 'react-native';
import { MapDisplay } from './src/components/MapDisplay';
import { PinDetailScreen } from './src/screens/PinDetailScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { AdminScreen } from './src/screens/AdminScreen';
import { apiFetch } from './src/api/client';
import { geocodeQuery, type GeocodeResult } from './src/api/geocode';
import { listPinsPage, type Pin } from './src/api/pins';
import {
  adminLogin,
  clearSession,
  driverContinue,
  fetchMe,
  loadSession,
  saveSession,
  type AuthSession,
} from './src/api/auth';
import { createAddRequest } from './src/api/requests';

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

const isPin = (item: Building | Pin): item is Pin => 'latitude' in item;

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [destinations, setDestinations] = useState<Building[]>([]);
  const [geocodeResults, setGeocodeResults] = useState<Building[]>([]);
  const [pins, setPins] = useState<Pin[]>([]);
  const [searchedPins, setSearchedPins] = useState<Pin[]>([]);
  const [areas, setAreas] = useState<Area[]>([]);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [selectedDestination, setSelectedDestination] = useState<Building | null>(null);
  const [selectedPin, setSelectedPin] = useState<Pin | null>(null);
  const [inspectedPin, setInspectedPin] = useState<Pin | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingDestinations, setLoadingDestinations] = useState(true);
  const [loadingPlaces, setLoadingPlaces] = useState(false);
  const [showAddressLookup, setShowAddressLookup] = useState(false);
  const [adminAddressQuery, setAdminAddressQuery] = useState('');
  const [adminLookupBusy, setAdminLookupBusy] = useState(false);
  const [adminLookupError, setAdminLookupError] = useState<string | null>(null);
  const [adminLookupResults, setAdminLookupResults] = useState<Building[]>([]);
  const pendingAreaFocus = useRef<string | null>(null);
  const viewportBboxRef = useRef<{ south: number; west: number; north: number; east: number } | null>(null);
  const viewportReqIdRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const stored = await loadSession();
      if (cancelled) return;
      if (!stored) {
        setAuthReady(true);
        return;
      }
      try {
        const user = await fetchMe();
        if (!cancelled) setSession({ ...stored, user });
      } catch {
        await clearSession();
        if (!cancelled) setSession(null);
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const loadAreas = useCallback(async () => {
    if (!session) return;
    try {
      const res = await apiFetch('/api/areas');
      const data = (await res.json()) as { areas?: Area[] };
      const next = Array.isArray(data.areas) ? data.areas : [];
      setAreas(next);
      setSelectedAreaId((prev) =>
        prev && next.some((a) => a.id === prev) ? prev : (next[0]?.id ?? null)
      );
    } catch (err) {
      console.warn('Could not load areas', err);
    }
  }, [session]);

  useEffect(() => {
    if (!session) return;
    void loadAreas();
  }, [loadAreas, session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const loadData = async () => {
      setLoadingDestinations(true);
      const areaParam = selectedAreaId ? `&areaId=${encodeURIComponent(selectedAreaId)}` : '';
      const [destResult, pinResult] = await Promise.allSettled([
        apiFetch(`/api/search?query=${areaParam}`).then((res) => res.json()),
        listPinsPage({ bbox: viewportBboxRef.current, limit: 250 }),
      ]);
      if (cancelled) return;
      if (destResult.status === 'fulfilled') {
        const results = (destResult.value as { results?: Building[] } | null)?.results;
        const nextDestinations = Array.isArray(results) ? results : [];
        setDestinations(nextDestinations);
        const focusAreaId = pendingAreaFocus.current;
        if (focusAreaId && (!selectedAreaId || focusAreaId === selectedAreaId)) {
          const target = nextDestinations.find((d) => d.id === `zip-${focusAreaId}`) ?? nextDestinations[0];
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
      setLoadError(destResult.status === 'rejected' && pinResult.status === 'rejected' ? 'Could not load data.' : null);
      setLoadingDestinations(false);
    };
    loadData();
    return () => { cancelled = true; };
  }, [selectedAreaId, session]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    if (normalizedQuery.length < 2) {
      setGeocodeResults([]);
      setSearchedPins([]);
      setLoadingPlaces(false);
      return;
    }
    setLoadingPlaces(true);
    const timer = setTimeout(() => {
      Promise.allSettled([
        geocodeQuery(normalizedQuery),
        listPinsPage({ query: normalizedQuery, limit: 50 }),
      ])
        .then(([geoRes, pinsRes]) => {
          if (cancelled) return;
          setGeocodeResults(geoRes.status === 'fulfilled' ? geoRes.value.map(toBuilding) : []);
          setSearchedPins(pinsRes.status === 'fulfilled' ? pinsRes.value.pins : []);
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn('Could not look up address', err);
            setGeocodeResults([]);
            setSearchedPins([]);
          }
        })
        .finally(() => { if (!cancelled) setLoadingPlaces(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [normalizedQuery, session]);

  const refreshPins = useCallback(async () => {
    try {
      const page = await listPinsPage({ bbox: viewportBboxRef.current, limit: 250 });
      setPins(page.pins);
    } catch (err) {
      console.warn('Could not refresh pins', err);
    }
  }, []);

  const handleViewportChange = useCallback(
    (bounds: { south: number; west: number; north: number; east: number }) => {
      viewportBboxRef.current = bounds;
      if (!session) return;
      const reqId = ++viewportReqIdRef.current;
      void listPinsPage({ bbox: bounds, limit: 250 })
        .then((page) => {
          if (reqId === viewportReqIdRef.current) setPins(page.pins);
        })
        .catch(() => {});
    },
    [session]
  );

  const handleAdminAddressQuery = async () => {
    const trimmed = adminAddressQuery.trim();
    if (trimmed.length < 2) {
      setAdminLookupError('Enter at least 2 characters for the address.');
      return;
    }
    setAdminLookupBusy(true);
    setAdminLookupError(null);
    try {
      const results = await geocodeQuery(trimmed);
      const buildings = results.map(toBuilding);
      setAdminLookupResults(buildings);
      if (buildings.length === 0) {
        setAdminLookupError('No matching address found on the map.');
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

  const mapPins = useMemo(() => {
    const merged = new Map<string, Pin>();
    for (const p of pins) merged.set(p.id, p);
    for (const p of searchedPins) merged.set(p.id, p);
    if (selectedPin) merged.set(selectedPin.id, selectedPin);
    return Array.from(merged.values());
  }, [pins, searchedPins, selectedPin]);

  const searchResults = useMemo(() => {
    if (!normalizedQuery) return [];
    const pinSource = normalizedQuery.length >= 2 && searchedPins.length > 0 ? searchedPins : pins;
    return [
      ...geocodeResults,
      ...destinations.filter(
        (d) =>
          d.name.toLowerCase().includes(normalizedQuery) ||
          d.id.toLowerCase().includes(normalizedQuery) ||
          (d.address ?? '').toLowerCase().includes(normalizedQuery)
      ),
      ...pinSource.filter(
        (p) =>
          p.name.toLowerCase().includes(normalizedQuery) ||
          (p.address ?? '').toLowerCase().includes(normalizedQuery)
      ),
    ];
  }, [destinations, geocodeResults, pins, searchedPins, normalizedQuery]);

  if (!authReady) {
    return <View style={styles.loading}><Text style={styles.loadingText}>Loading...</Text></View>;
  }

  if (!session) {
    return (
      <LoginScreen
        onAdminLogin={async (email, password) => {
          const s = await adminLogin(email, password);
          await saveSession(s);
          setSession(s);
        }}
        onDriverContinue={async (name) => {
          const s = await driverContinue(name);
          await saveSession(s);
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
          void loadAreas();
        }}
      />
    );
  }

  const showResults = normalizedQuery.length > 0;

  return (
    <View style={styles.container}>
      <View style={styles.searchContainer}>
        <View style={styles.topBar}>
          <Text style={styles.roleText}>
            {session.user.role === 'driver' ? `Driver: ${session.user.name}` : ''}
          </Text>
          <View style={styles.topActions}>
            {session.user.role === 'admin' ? (
              <>
                <Pressable
                  style={[styles.smallBtn, showAddressLookup && styles.smallBtnActive]}
                  onPress={() => {
                    setShowAddressLookup((prev) => !prev);
                    setAdminLookupError(null);
                  }}
                >
                  <Text style={[styles.smallBtnText, showAddressLookup && styles.smallBtnTextActive]}>
                    Find Address
                  </Text>
                </Pressable>
                <Pressable style={styles.smallBtn} onPress={() => setShowAdmin(true)}>
                  <Text style={styles.smallBtnText}>Manage</Text>
                </Pressable>
              </>
            ) : null}
            <Pressable
              style={styles.smallBtn}
              onPress={async () => {
                await clearSession();
                setSession(null);
                setShowAdmin(false);
                setShowAddressLookup(false);
              }}
            >
              <Text style={styles.smallBtnText}>Sign out</Text>
            </Pressable>
          </View>
        </View>
        {session.user.role === 'admin' && showAddressLookup ? (
          <View style={styles.adminAddressPanel}>
            <View style={styles.adminAddressForm}>
              <TextInput
                style={styles.adminAddressInput}
                placeholder="Enter specific address to locate on map..."
                placeholderTextColor="#9aa0a6"
                value={adminAddressQuery}
                onChangeText={setAdminAddressQuery}
                onSubmitEditing={() => void handleAdminAddressQuery()}
                autoCorrect={false}
                autoCapitalize="none"
              />
              <Pressable
                style={[styles.adminQueryBtn, adminLookupBusy && styles.disabledBtn]}
                disabled={adminLookupBusy}
                onPress={() => void handleAdminAddressQuery()}
              >
                <Text style={styles.adminQueryBtnText}>
                  {adminLookupBusy ? 'Finding…' : 'Find on Map'}
                </Text>
              </Pressable>
            </View>
            {adminLookupError ? <Text style={styles.adminLookupError}>{adminLookupError}</Text> : null}
            {adminLookupResults.length > 0 ? (
              <ScrollView style={styles.adminLookupResults} keyboardShouldPersistTaps="handled">
                {adminLookupResults.map((item) => {
                  const active = selectedDestination?.id === item.id;
                  return (
                    <TouchableOpacity
                      key={item.id}
                      style={[styles.adminLookupItem, active && styles.adminLookupItemActive]}
                      onPress={() => {
                        setSelectedDestination(item);
                        setSelectedPin(null);
                      }}
                    >
                      <Text style={styles.resultText}>{item.name}</Text>
                      {item.address ? <Text style={styles.resultSubtext}>{item.address}</Text> : null}
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        ) : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.areaRow}>
          {areas.map((area) => {
            const active = area.id === selectedAreaId;
            return (
              <TouchableOpacity
                key={area.id}
                style={[styles.areaChip, active && styles.areaChipActive]}
                onPress={() => {
                  setSelectedAreaId(area.id);
                  setSelectedDestination(null);
                  setSelectedPin(null);
                  setSearchQuery('');
                  const building = destinations.find((d) => d.id === `zip-${area.id}`);
                  if (building) setSelectedDestination(building);
                  else pendingAreaFocus.current = area.id;
                }}
              >
                <Text style={[styles.areaChipText, active && styles.areaChipTextActive]}>{area.name}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        <TextInput
          style={styles.input}
          placeholder="Search destination, address, or ZIP..."
          placeholderTextColor="#9aa0a6"
          value={searchQuery}
          onChangeText={setSearchQuery}
          autoCorrect={false}
          autoCapitalize="none"
        />
      </View>
      {showResults && (
        <View style={styles.resultsContainer}>
          {loadingDestinations || loadingPlaces ? (
            <Text style={styles.emptyText}>Loading places…</Text>
          ) : loadError ? (
            <Text style={styles.errorText}>{loadError}</Text>
          ) : searchResults.length > 0 ? (
            <FlatList
              data={searchResults}
              keyExtractor={(item) => (isPin(item) ? `pin:${item.id}` : `destination:${item.id}`)}
              keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={styles.resultItem}
                  onPress={() => {
                    if (isPin(item)) {
                      setSelectedPin(item);
                      setSelectedDestination(null);
                    } else {
                      setSelectedDestination(item);
                      setSelectedPin(null);
                    }
                    setSearchQuery('');
                  }}
                >
                  <Text style={styles.resultText}>{isPin(item) ? `📍 ${item.name}` : item.name}</Text>
                  {!isPin(item) && item.address ? <Text style={styles.resultSubtext}>{item.address}</Text> : null}
                </TouchableOpacity>
              )}
            />
          ) : (
            <Text style={styles.emptyText}>No destinations found</Text>
          )}
        </View>
      )}

      {(selectedDestination || selectedPin) && (
        <View style={styles.infoBanner}>
          <Text style={styles.infoText}>Target: {selectedDestination?.name ?? selectedPin?.name}</Text>
          <TouchableOpacity style={styles.cancelButton} onPress={() => { setSelectedDestination(null); setSelectedPin(null); }}>
            <Text style={styles.cancelButtonText}>Clear</Text>
          </TouchableOpacity>
        </View>
      )}

      <MapDisplay
        role={session.user.role}
        destination={selectedDestination}
        selectedPin={selectedPin}
        query={searchQuery}
        pins={mapPins}
        onViewportChange={handleViewportChange}
        onPinsChanged={refreshPins}
        onInspectPin={setInspectedPin}
        inspectionActive={!!inspectedPin}
        onRequestAdd={async (input) => { await createAddRequest(input); }}
      />

      {inspectedPin ? (
        <View style={styles.detailOverlay}>
          <PinDetailScreen
            key={inspectedPin.id}
            pin={inspectedPin}
            role={session.user.role}
            onClose={() => { setInspectedPin(null); refreshPins(); }}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  loading: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  loadingText: { color: '#155724', fontSize: 16, fontWeight: '600' },
  searchContainer: { padding: 10, paddingTop: 50, backgroundColor: '#eee', zIndex: 10 },
  topBar: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 },
  roleText: { fontSize: 12, color: '#374151', fontWeight: '600', flexShrink: 1 },
  topActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  smallBtn: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#ccc', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  smallBtnActive: { backgroundColor: '#155724', borderColor: '#155724' },
  smallBtnText: { fontSize: 12, fontWeight: '600', color: '#155724' },
  smallBtnTextActive: { color: '#fff' },
  adminAddressPanel: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#d1d5db', borderRadius: 8, padding: 8, marginBottom: 8 },
  adminAddressForm: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  adminAddressInput: { flex: 1, borderWidth: 1, borderColor: '#ccc', borderRadius: 4, paddingHorizontal: 8, paddingVertical: 7, backgroundColor: '#fff', color: '#111' },
  adminQueryBtn: { backgroundColor: '#155724', borderRadius: 4, paddingHorizontal: 12, paddingVertical: 9 },
  adminQueryBtnText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  disabledBtn: { opacity: 0.6 },
  adminLookupError: { marginTop: 6, backgroundColor: '#fdecea', color: '#b00020', padding: 6, borderRadius: 6, fontSize: 12 },
  adminLookupResults: { marginTop: 6, maxHeight: 150, borderTopWidth: 1, borderTopColor: '#eee' },
  adminLookupItem: { paddingVertical: 8, paddingHorizontal: 6, borderBottomWidth: 1, borderBottomColor: '#eee' },
  adminLookupItemActive: { backgroundColor: '#e8f5e9' },
  areaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  areaChip: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 16, backgroundColor: '#fff', borderWidth: 1, borderColor: '#ccc' },
  areaChipActive: { backgroundColor: '#155724', borderColor: '#155724' },
  areaChipText: { fontSize: 12, fontWeight: '600', color: '#155724' },
  areaChipTextActive: { color: '#fff' },
  input: { borderWidth: 1, borderColor: '#ccc', borderRadius: 4, paddingHorizontal: 8, paddingVertical: 8, backgroundColor: '#fff', color: '#111' },
  resultsContainer: { position: 'absolute', top: 145, left: 10, right: 10, backgroundColor: '#fff', elevation: 5, zIndex: 20, maxHeight: 220, borderWidth: 1, borderColor: '#ccc' },
  resultItem: { padding: 12, borderBottomWidth: 1, borderBottomColor: '#eee' },
  resultText: { fontSize: 16 },
  resultSubtext: { fontSize: 12, color: '#777', marginTop: 2 },
  emptyText: { padding: 12, fontSize: 14, color: '#777', textAlign: 'center' },
  errorText: { padding: 12, fontSize: 13, color: '#b00020', textAlign: 'center' },
  infoBanner: { padding: 10, backgroundColor: '#d4edda', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  infoText: { color: '#155724', fontWeight: 'bold' },
  cancelButton: { backgroundColor: '#c8e6c9', padding: 5, borderRadius: 4 },
  cancelButtonText: { color: '#155724', fontSize: 12, fontWeight: 'bold' },
  detailOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000 },
});
