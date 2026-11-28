import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View, TextInput, FlatList, TouchableOpacity } from 'react-native';
import { MapDisplay } from './src/components/MapDisplay';
import { PinDetailScreen } from './src/screens/PinDetailScreen';
import { apiFetch } from './src/api/client';
import { geocodeQuery, type GeocodeResult } from './src/api/geocode';
import { listPins, type Pin } from './src/api/pins';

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

  useEffect(() => {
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
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadData = async () => {
      setLoadingDestinations(true);
      const areaParam = selectedAreaId ? `&areaId=${encodeURIComponent(selectedAreaId)}` : '';
      // Load independently so a failing endpoint does not hide the other one.
      const [destResult, pinResult] = await Promise.allSettled([
        apiFetch(`/api/search?query=${areaParam}`).then((res) => res.json()),
        listPins(),
      ]);

      if (cancelled) return;

      if (destResult.status === 'fulfilled') {
        const results = (destResult.value as { results?: Building[] } | null)?.results;
        setDestinations(Array.isArray(results) ? results : []);
      } else {
        console.warn('Could not load destinations', destResult.reason);
      }

      if (pinResult.status === 'fulfilled') {
        setPins(Array.isArray(pinResult.value) ? pinResult.value : []);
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

    loadData();

    return () => {
      cancelled = true;
    };
  }, [selectedAreaId]);

  const normalizedQuery = searchQuery.trim().toLowerCase();

  useEffect(() => {
    let cancelled = false;

    if (normalizedQuery.length < 2) {
      setGeocodeResults([]);
      setLoadingPlaces(false);
      return;
    }

    setLoadingPlaces(true);
    const timer = setTimeout(() => {
      geocodeQuery(normalizedQuery)
        .then((results) => {
          if (!cancelled) setGeocodeResults(results.map(toBuilding));
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn('Could not look up address', err);
            setGeocodeResults([]);
          }
        })
        .finally(() => {
          if (!cancelled) setLoadingPlaces(false);
        });
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [normalizedQuery]);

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
            )
          ]
        : [],
    [destinations, geocodeResults, pins, normalizedQuery]
  );

  const showResults = normalizedQuery.length > 0;

  return (
    <View style={styles.container}>
      <View style={styles.searchContainer}>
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
              keyExtractor={(item) =>
                isPin(item) ? `pin:${item.id}` : `destination:${item.id}`
              }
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
                  <Text style={styles.resultText}>{item.name}</Text>
                  {!isPin(item) && item.address ? (
                    <Text style={styles.resultSubtext} numberOfLines={2}>
                      {item.address}
                    </Text>
                  ) : !isPin(item) && item.entranceLat != null && item.entranceLng != null ? (
                    <Text style={styles.resultSubtext}>
                      {item.entranceLat.toFixed(5)}, {item.entranceLng.toFixed(5)}
                    </Text>
                  ) : isPin(item) ? (
                    <Text style={styles.resultSubtext}>
                      {item.latitude.toFixed(5)}, {item.longitude.toFixed(5)}
                    </Text>
                  ) : null}
                </TouchableOpacity>
              )}
            />
          ) : (
            <Text style={styles.emptyText}>No matching destinations</Text>
          )}
        </View>
      )}

      {(selectedDestination || selectedPin) && (
        <View style={styles.infoBanner}>
          <Text style={styles.infoText}>
            Target: {selectedDestination?.name ?? selectedPin?.name}
          </Text>
          <TouchableOpacity
            onPress={() => {
              setSelectedDestination(null);
              setSelectedPin(null);
            }}
            style={styles.cancelButton}
          >
            <Text style={styles.cancelButtonText}>Cancel</Text>
          </TouchableOpacity>
        </View>
      )}

      <MapDisplay
        destination={selectedDestination}
        selectedPin={selectedPin}
        query={searchQuery}
        pins={pins}
        onPinsChanged={refreshPins}
        onInspectPin={setInspectedPin}
        inspectionActive={!!inspectedPin}
      />

      {inspectedPin ? (
        <View style={styles.detailOverlay}>
          <PinDetailScreen
            key={inspectedPin.id}
            pin={inspectedPin}
            onClose={() => setInspectedPin(null)}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fff' },
  searchContainer: { padding: 10, paddingTop: 50, backgroundColor: '#eee', zIndex: 10 },
  areaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
  areaChip: { paddingVertical: 6, paddingHorizontal: 10, borderRadius: 16, backgroundColor: '#fff', borderWidth: 1, borderColor: '#ccc' },
  areaChipActive: { backgroundColor: '#155724', borderColor: '#155724' },
  areaChipText: { fontSize: 12, fontWeight: '600', color: '#155724' },
  areaChipTextActive: { color: '#fff' },
  input: { borderWidth: 1, borderColor: '#ccc', borderRadius: 4, paddingHorizontal: 8, paddingVertical: 8, backgroundColor: '#fff', color: '#111' },
  resultsContainer: { position: 'absolute', top: 70, left: 10, right: 10, backgroundColor: '#fff', elevation: 5, zIndex: 20, maxHeight: 220, borderWidth: 1, borderColor: '#ccc' },
  resultItem: { padding: 12, borderBottomWidth: 1, borderBottomColor: '#eee' },
  resultText: { fontSize: 16 },
  resultSubtext: { fontSize: 12, color: '#777', marginTop: 2 },
  emptyText: { padding: 12, fontSize: 14, color: '#777', textAlign: 'center' },
  errorText: { padding: 12, fontSize: 13, color: '#b00020', textAlign: 'center' },
  infoBanner: {
    padding: 10,
    backgroundColor: '#d4edda',
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center'
  },
  infoText: { color: '#155724', fontWeight: 'bold' },
  cancelButton: { backgroundColor: '#c8e6c9', padding: 5, borderRadius: 4 },
  cancelButtonText: { color: '#155724', fontSize: 12, fontWeight: 'bold' },
  detailOverlay: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 1000 },
});
