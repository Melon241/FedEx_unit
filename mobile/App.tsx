import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, TextInput, FlatList, TouchableOpacity } from 'react-native';
import { MapDisplay } from './src/components/MapDisplay';
import { PinDetailScreen } from './src/screens/PinDetailScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { AdminScreen } from './src/screens/AdminScreen';
import { apiFetch } from './src/api/client';
import { geocodeQuery, type GeocodeResult } from './src/api/geocode';
import { listPins, type Pin } from './src/api/pins';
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
  const [areas, setAreas] = useState<Area[]>([]);
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [selectedDestination, setSelectedDestination] = useState<Building | null>(null);
  const [selectedPin, setSelectedPin] = useState<Pin | null>(null);
  const [inspectedPin, setInspectedPin] = useState<Pin | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadingDestinations, setLoadingDestinations] = useState(true);
  const [loadingPlaces, setLoadingPlaces] = useState(false);
  const pendingAreaFocus = useRef<string | null>(null);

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

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const loadAreas = async () => {
      try {
        const res = await apiFetch('/api/areas');
        const data = (await res.json()) as { areas?: Area[] };
        if (cancelled) return;
        const next = Array.isArray(data.areas) ? data.areas : [];
        setAreas(next);
        setSelectedAreaId((prev) => prev ?? next[0]?.id ?? null);
      } catch (err) {
        console.warn('Could not load areas', err);
      }
    };
    loadAreas();
    return () => { cancelled = true; };
  }, [session]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    const loadData = async () => {
      setLoadingDestinations(true);
      const areaParam = selectedAreaId ? `&areaId=${encodeURIComponent(selectedAreaId)}` : '';
      const [destResult, pinResult] = await Promise.allSettled([
        apiFetch(`/api/search?query=${areaParam}`).then((res) => res.json()),
        listPins(),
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
        setPins(Array.isArray(pinResult.value) ? pinResult.value : []);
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
      setLoadingPlaces(false);
      return;
    }
    setLoadingPlaces(true);
    const timer = setTimeout(() => {
      geocodeQuery(normalizedQuery)
        .then((results) => { if (!cancelled) setGeocodeResults(results.map(toBuilding)); })
        .catch((err) => { if (!cancelled) { console.warn('Could not look up address', err); setGeocodeResults([]); } })
        .finally(() => { if (!cancelled) setLoadingPlaces(false); });
    }, 300);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [normalizedQuery, session]);

  const refreshPins = async () => {
    try {
      const data = await listPins();
      setPins(Array.isArray(data) ? data : []);
    } catch (err) {
      console.warn('Could not refresh pins', err);
    }
  };

  const searchResults = useMemo(
    () =>
      normalizedQuery
        ? [
            ...geocodeResults,
            ...destinations.filter(
              (d) =>
                d.name.toLowerCase().includes(normalizedQuery) ||
                d.id.toLowerCase().includes(normalizedQuery) ||
                (d.address ?? '').toLowerCase().includes(normalizedQuery)
            ),
            ...pins.filter(
              (p) =>
                p.name.toLowerCase().includes(normalizedQuery) ||
                (p.address ?? '').toLowerCase().includes(normalizedQuery)
            ),
          ]
        : [],
    [destinations, geocodeResults, pins, normalizedQuery]
  );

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
    return <AdminScreen onClose={() => { setShowAdmin(false); refreshPins(); }} />;
  }

  const showResults = normalizedQuery.length > 0;

  return (
    <View style={styles.container}>
      <View style={styles.searchContainer}>
        <View style={styles.topBar}>
          <Text style={styles.roleText}>{session.user.role === 'admin' ? `Admin: ${session.user.email}` : `Driver: ${session.user.name}`}</Text>
          <View style={styles.topActions}>
            {session.user.role === 'admin' ? (
              <Pressable style={styles.smallBtn} onPress={() => setShowAdmin(true)}><Text style={styles.smallBtnText}>Manage</Text></Pressable>
            ) : null}
            <Pressable style={styles.smallBtn} onPress={async () => { await clearSession(); setSession(null); setShowAdmin(false); }}><Text style={styles.smallBtnText}>Sign out</Text></Pressable>
          </View>
        </View>
        <View style={styles.areaRow}>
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
        </View>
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
        pins={pins}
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
  topBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  roleText: { fontSize: 12, color: '#374151', fontWeight: '600', flex: 1 },
  topActions: { flexDirection: 'row', gap: 8 },
  smallBtn: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#ccc', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8 },
  smallBtnText: { fontSize: 12, fontWeight: '600', color: '#155724' },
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
