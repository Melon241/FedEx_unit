import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  View,
  StyleSheet,
  Text,
  ActivityIndicator,
  Pressable,
  TextInput,
  Modal,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import MapView, {
  Marker,
  type MapPressEvent,
  type MapType,
  type Region,
} from 'react-native-maps';
import * as Location from 'expo-location';
import { createPin, deletePin, listPins, updatePin, type Pin } from '../api/pins';
import { listNearbyParking, type ParkingLot } from '../api/parking';
import { distanceMeters, formatDistance, type Coords } from '../utils/geo';

type Destination = {
  id: string;
  name?: string;
  entranceLat?: number;
  entranceLng?: number;
};

type Draft = {
  id?: string;
  latitude: number;
  longitude: number;
  name: string;
  notes: string;
  address: string;
  createdAt?: string;
  updatedAt?: string;
};

const formatAddress = (place?: Location.LocationGeocodedAddress) => {
  if (!place) return '';
  const street = [place.streetNumber, place.street].filter(Boolean).join(' ');
  const parts = [place.name, street, place.city, place.region, place.postalCode, place.country]
    .filter((value): value is string => Boolean(value));
  return Array.from(new Set(parts)).join(', ');
};

const ARRIVAL_RADIUS_METERS = 20;
const ARRIVAL_EXIT_RADIUS_METERS = 40;
// Pins further than this from the user are only shown when searched for.
const PIN_VISIBILITY_RADIUS_METERS = 1000;
// Only parking lots within this distance of the user are marked.
const PARKING_RADIUS_METERS = 1000;
// Refetch parking when the user has moved this far.
const PARKING_REFETCH_DISTANCE_METERS = 200;
// Wait for the map to settle before asking the server for the new viewport.
const PARKING_FETCH_DEBOUNCE_MS = 450;
// Marker presses can also trigger the map's onPress on some platforms. Ignore
// map presses for a short window, but do not leave a permanent flag behind.
const MARKER_PRESS_GUARD_MS = 400;
// Throttle compass-driven camera updates so the map rotates smoothly.
const HEADING_UPDATE_INTERVAL_MS = 200;
const HEADING_MIN_CHANGE_DEGREES = 2;
const HEADING_ANIMATION_MS = 300;

const normalizeHeading = (value: number) => ((value % 360) + 360) % 360;
const headingDelta = (a: number, b: number) =>
  Math.abs(((a - b + 540) % 360) - 180);

const formatTimestamp = (value?: string) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
};

type MapDisplayProps = {
  destination?: Destination | null;
  selectedPin?: Pin | null;
  query?: string;
  pins: Pin[];
  onPinsChanged?: () => Promise<void> | void;
  onInspectPin?: (pin: Pin) => void;
  inspectionActive?: boolean;
};

type Bounds = {
  south: number;
  west: number;
  north: number;
  east: number;
};

const regionBounds = (region: Region): Bounds => ({
  south: region.latitude - region.latitudeDelta / 2,
  west: region.longitude - region.longitudeDelta / 2,
  north: region.latitude + region.latitudeDelta / 2,
  east: region.longitude + region.longitudeDelta / 2,
});

// Bounding box of the circle in which parking lots are shown.
const radiusBounds = (center: Coords, radiusMeters: number): Bounds => {
  const latDelta = radiusMeters / 111320;
  const lngDelta =
    radiusMeters /
    (111320 * Math.max(Math.cos((center.latitude * Math.PI) / 180), 0.01));

  return {
    south: center.latitude - latDelta,
    west: center.longitude - lngDelta,
    north: center.latitude + latDelta,
    east: center.longitude + lngDelta,
  };
};

const intersectBounds = (a: Bounds, b: Bounds): Bounds | null => {
  const bounds = {
    south: Math.max(a.south, b.south),
    west: Math.max(a.west, b.west),
    north: Math.min(a.north, b.north),
    east: Math.min(a.east, b.east),
  };

  return bounds.south < bounds.north && bounds.west < bounds.east ? bounds : null;
};

const sameRegion = (a: Region, b: Region) =>
  Math.abs(a.latitude - b.latitude) < 1e-6 &&
  Math.abs(a.longitude - b.longitude) < 1e-6 &&
  Math.abs(a.latitudeDelta - b.latitudeDelta) < 1e-6 &&
  Math.abs(a.longitudeDelta - b.longitudeDelta) < 1e-6;

export const MapDisplay = ({
  destination,
  selectedPin,
  query = '',
  pins,
  onPinsChanged,
  onInspectPin,
  inspectionActive = false,
}: MapDisplayProps) => {
  const [location, setLocation] = useState<Location.LocationObject | null>(null);
  const [arrivalStatus, setArrivalStatus] = useState<string>('');
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [mapType, setMapType] = useState<MapType>('satellite');
  const [compassEnabled, setCompassEnabled] = useState(false);
  const [deviceHeading, setDeviceHeading] = useState<number | null>(null);
  const [headingError, setHeadingError] = useState<string | null>(null);
  const [isPinMode, setIsPinMode] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [geocoding, setGeocoding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parkingLots, setParkingLots] = useState<ParkingLot[]>([]);
  const lastMarkerPressAt = useRef(0);
  const lastAppliedHeading = useRef<number | null>(null);
  const lastHeadingUpdateAt = useRef(0);
  const lastParkingLookup = useRef<Coords | null>(null);
  const parkingRequestId = useRef(0);
  const parkingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const locationRef = useRef<Location.LocationObject | null>(null);
  const viewportRef = useRef<Region | null>(null);
  const lastReportedViewport = useRef<Region | null>(null);
  const mountedRef = useRef(true);
  const mapRef = useRef<MapView>(null);
  const focusedSelectionKey = useRef<string | null>(null);
  const destinationId = destination?.id;

  const initialRegion = {
    latitude: location?.coords.latitude ?? 0,
    longitude: location?.coords.longitude ?? 0,
    latitudeDelta: 0.05, // Wider view on initial load
    longitudeDelta: 0.05,
  };

  const normalizedQuery = query.trim().toLowerCase();
  const userCoords: Coords | null = location
    ? { latitude: location.coords.latitude, longitude: location.coords.longitude }
    : null;
  const isNearby = (pin: Pin) =>
    userCoords != null &&
    distanceMeters(userCoords, { latitude: pin.latitude, longitude: pin.longitude }) <=
      PIN_VISIBILITY_RADIUS_METERS;

  // Re-filter against the latest position so lots always display within 1 km.
  const visibleParkingLots = userCoords
    ? parkingLots.filter(
        (lot) =>
          distanceMeters(userCoords, {
            latitude: lot.latitude,
            longitude: lot.longitude,
          }) <= PARKING_RADIUS_METERS
      )
    : [];

  // Show a pin when it is within ~1 km of the user, when it matches the
  // current search, or when it is the pin the user just selected.
  const visiblePins = normalizedQuery
    ? pins.filter(
        (pin) =>
          pin.name.toLowerCase().includes(normalizedQuery) ||
          (pin.address ?? '').toLowerCase().includes(normalizedQuery) ||
          pin.id === selectedPin?.id
      )
    : pins.filter((pin) => isNearby(pin) || pin.id === selectedPin?.id);

  const fetchParkingForViewport = useCallback(async () => {
    const currentLocation = locationRef.current;
    const region = viewportRef.current;
    if (!currentLocation || !region) return;

    const center: Coords = {
      latitude: currentLocation.coords.latitude,
      longitude: currentLocation.coords.longitude,
    };

    // Only ask for the part of the screen that can show a parking marker.
    const bounds = intersectBounds(
      regionBounds(region),
      radiusBounds(center, PARKING_RADIUS_METERS)
    );

    if (!bounds) {
      // The visible area is entirely outside the 1 km parking radius.
      parkingRequestId.current += 1;
      lastParkingLookup.current = center;
      setParkingLots([]);
      return;
    }

    lastParkingLookup.current = center;
    const requestId = ++parkingRequestId.current;

    try {
      const lots = await listNearbyParking(
        center.latitude,
        center.longitude,
        PARKING_RADIUS_METERS,
        bounds
      );

      if (!mountedRef.current || requestId !== parkingRequestId.current) return;

      setParkingLots(
        lots.filter(
          (lot) =>
            distanceMeters(center, {
              latitude: lot.latitude,
              longitude: lot.longitude,
            }) <= PARKING_RADIUS_METERS
        )
      );
    } catch (err) {
      console.warn('Could not load nearby parking lots', err);
      // Allow a later movement to retry.
      if (requestId === parkingRequestId.current) {
        lastParkingLookup.current = null;
      }
    }
  }, []);

  const scheduleParkingFetch = useCallback(() => {
    if (parkingTimer.current) clearTimeout(parkingTimer.current);
    parkingTimer.current = setTimeout(() => {
      parkingTimer.current = null;
      void fetchParkingForViewport();
    }, PARKING_FETCH_DEBOUNCE_MS);
  }, [fetchParkingForViewport]);

  const handleRegionChangeComplete = (region: Region) => {
    viewportRef.current = region;
    const previous = lastReportedViewport.current;
    lastReportedViewport.current = region;
    // Compass rotation reports a region too; ignore it when the box is the same.
    if (previous && sameRegion(previous, region)) return;
    scheduleParkingFetch();
  };

  const refreshPins = async () => {
    try {
      await onPinsChanged?.();
    } catch (err) {
      console.warn('Could not refresh saved pins', err);
      setError('Could not refresh saved pins. Is the server running?');
    }
  };

  const checkArrival = (coords: Coords) => {
    const entranceLat = destination?.entranceLat;
    const entranceLng = destination?.entranceLng;

    if (entranceLat == null || entranceLng == null) {
      setArrivalStatus('');
      return;
    }

    const dist = distanceMeters(coords, { latitude: entranceLat, longitude: entranceLng });

    setArrivalStatus((prev) => {
      if (dist <= ARRIVAL_RADIUS_METERS) return 'Arrived at Destination!';
      // Clear the banner once the user has moved away again.
      if (prev && dist > ARRIVAL_EXIT_RADIUS_METERS) return '';
      return prev;
    });
  };

  const focusOnCoords = (coords: Coords) => {
    mapRef.current?.animateToRegion(
      {
        ...coords,
        latitudeDelta: 0.002,
        longitudeDelta: 0.002,
      },
      700
    );
  };

  const recenterOnUser = () => {
    const coordinates = locationRef.current?.coords ?? location?.coords;
    if (!coordinates) return;

    // Keep the current zoom level; only move the camera back to the user.
    mapRef.current?.animateCamera(
      {
        center: {
          latitude: coordinates.latitude,
          longitude: coordinates.longitude,
        },
      },
      { duration: 600 }
    );
  };

  const selectionKey = destination?.id
    ? `destination:${destination.id}`
    : selectedPin
      ? `pin:${selectedPin.id}`
      : null;

  // When a destination or saved pin is selected, pan and zoom the map to it.
  useEffect(() => {
    if (!selectionKey) {
      focusedSelectionKey.current = null;
      return;
    }
    if (!mapRef.current) return;
    if (focusedSelectionKey.current === selectionKey) return;

    if (destination && destination.entranceLat != null && destination.entranceLng != null) {
      focusedSelectionKey.current = selectionKey;
      focusOnCoords({ latitude: destination.entranceLat, longitude: destination.entranceLng });
      return;
    }

    if (selectedPin) {
      focusedSelectionKey.current = selectionKey;
      focusOnCoords({ latitude: selectedPin.latitude, longitude: selectedPin.longitude });
    }
  }, [selectionKey, destination, selectedPin, location]);


  // Enhanced location tracking
  useEffect(() => {
    let subscription: Location.LocationSubscription | undefined;
    let cancelled = false;

    setArrivalStatus('');
    setLocationError(null);
    setPermissionDenied(false);

    (async () => {
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (cancelled) return;

        if (status !== 'granted') {
          setPermissionDenied(true);
          return;
        }

        subscription = await Location.watchPositionAsync(
          { accuracy: Location.Accuracy.High, distanceInterval: 5 },
          (loc) => {
            locationRef.current = loc;

            // Seed the viewport so the first fix can load parking even if the
            // map has not reported its region yet.
            if (!viewportRef.current) {
              viewportRef.current = {
                latitude: loc.coords.latitude,
                longitude: loc.coords.longitude,
                latitudeDelta: 0.05,
                longitudeDelta: 0.05,
              };
            }

            setLocation(loc);
            checkArrival(loc.coords);

            const center = {
              latitude: loc.coords.latitude,
              longitude: loc.coords.longitude,
            };
            const previous = lastParkingLookup.current;

            if (
              !previous ||
              distanceMeters(previous, center) >= PARKING_REFETCH_DISTANCE_METERS
            ) {
              scheduleParkingFetch();
            }
          }
        );

        if (cancelled) subscription.remove();
      } catch (err) {
        console.warn('Location tracking unavailable', err);
        if (!cancelled) {
          setLocationError('Could not access your location. Please try again.');
        }
      }
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [destinationId, destination, scheduleParkingFetch]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Invalidate any in-flight request and drop a pending debounced fetch.
      parkingRequestId.current += 1;
      if (parkingTimer.current) {
        clearTimeout(parkingTimer.current);
        parkingTimer.current = null;
      }
    };
  }, []);

  // Follow the device compass while the compass mode is enabled.
  useEffect(() => {
    if (!compassEnabled) return;

    let cancelled = false;
    let subscription: Location.LocationSubscription | undefined;

    setHeadingError(null);

    const applyHeading = (rawHeading: number) => {
      if (!Number.isFinite(rawHeading) || rawHeading < 0) return;

      const heading = normalizeHeading(rawHeading);
      const now = Date.now();
      const previous = lastAppliedHeading.current;
      const changedEnough =
        previous == null || headingDelta(heading, previous) >= HEADING_MIN_CHANGE_DEGREES;

      if (!changedEnough || now - lastHeadingUpdateAt.current < HEADING_UPDATE_INTERVAL_MS) {
        return;
      }

      lastAppliedHeading.current = heading;
      lastHeadingUpdateAt.current = now;
      setDeviceHeading(heading);
      mapRef.current?.animateCamera({ heading }, { duration: HEADING_ANIMATION_MS });
    };

    (async () => {
      try {
        subscription = await Location.watchHeadingAsync(
          ({ trueHeading, magHeading }) => {
            applyHeading(trueHeading >= 0 ? trueHeading : magHeading);
          },
          (reason) => {
            console.warn('Compass heading unavailable', reason);
            if (!cancelled) setHeadingError('Compass is unavailable on this device.');
          }
        );

        if (cancelled) subscription.remove();
      } catch (err) {
        console.warn('Compass unavailable', err);
        if (!cancelled) setHeadingError('Compass is unavailable on this device.');
      }
    })();

    return () => {
      cancelled = true;
      subscription?.remove();
    };
  }, [compassEnabled]);

  const toggleCompass = () => {
    if (compassEnabled) {
      setCompassEnabled(false);
      setDeviceHeading(null);
      setHeadingError(null);
      lastAppliedHeading.current = null;
      lastHeadingUpdateAt.current = 0;
      mapRef.current?.animateCamera({ heading: 0 }, { duration: HEADING_ANIMATION_MS });
      return;
    }

    setHeadingError(null);
    setCompassEnabled(true);
  };

  const geocode = async (coords: Coords) => {
    try {
      const [place] = await Location.reverseGeocodeAsync(coords);
      return formatAddress(place);
    } catch (err) {
      console.warn('Reverse geocoding failed', err);
      return '';
    }
  };

  const startDraft = async (coords: Coords) => {
    setIsPinMode(false);
    setError(null);
    focusOnCoords(coords);
    setDraft({
      latitude: coords.latitude,
      longitude: coords.longitude,
      name: '',
      notes: '',
      address: '',
    });
    setGeocoding(true);
    const address = await geocode(coords);
    setDraft((prev) =>
      prev &&
      prev.id == null &&
      prev.latitude === coords.latitude &&
      prev.longitude === coords.longitude
        ? { ...prev, address }
        : prev
    );
    setGeocoding(false);
  };

  const handleMapPress = (event: MapPressEvent) => {
    if (Date.now() - lastMarkerPressAt.current < MARKER_PRESS_GUARD_MS) {
      lastMarkerPressAt.current = 0;
      return;
    }
    if (!isPinMode) return;
    if (event.nativeEvent.action === 'marker-press') return;
    startDraft(event.nativeEvent.coordinate);
  };

  const pinAtCurrentLocation = () => {
    if (!location) return;
    startDraft({ latitude: location.coords.latitude, longitude: location.coords.longitude });
  };

  const openSavedPin = (pin: Pin) => {
    lastMarkerPressAt.current = Date.now();
    setError(null);
    focusOnCoords({ latitude: pin.latitude, longitude: pin.longitude });
    setDraft({
      id: pin.id,
      latitude: pin.latitude,
      longitude: pin.longitude,
      name: pin.name,
      notes: pin.notes ?? '',
      address: pin.address ?? '',
      createdAt: pin.createdAt,
      updatedAt: pin.updatedAt,
    });
  };

  const saveDraft = async () => {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const input = {
        name: draft.name.trim() || 'Untitled pin',
        notes: draft.notes.trim(),
        address: draft.address.trim(),
        latitude: draft.latitude,
        longitude: draft.longitude,
      };
      const saved = draft.id ? await updatePin(draft.id, input) : await createPin(input);
      setDraft({
        id: saved.id,
        latitude: saved.latitude,
        longitude: saved.longitude,
        name: saved.name,
        notes: saved.notes ?? '',
        address: saved.address ?? '',
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
      });
      await refreshPins();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save pin');
    } finally {
      setSaving(false);
    }
  };

  const removeDraft = async () => {
    if (!draft?.id) return;
    setSaving(true);
    setError(null);
    try {
      await deletePin(draft.id);
      setDraft(null);
      await refreshPins();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete pin');
    } finally {
      setSaving(false);
    }
  };

  const closeDraft = () => {
    if (!saving) setDraft(null);
  };

  const inspectDraft = () => {
    if (!draft?.id) return;
    const pin: Pin = {
      id: draft.id,
      name: draft.name.trim() || 'Untitled pin',
      notes: draft.notes.trim() || null,
      address: draft.address.trim() || null,
      latitude: draft.latitude,
      longitude: draft.longitude,
      createdAt: draft.createdAt ?? '',
      updatedAt: draft.updatedAt ?? '',
    };
    setDraft(null);
    onInspectPin?.(pin);
  };

  if (!location) {
    return (
      <View style={styles.container}>
        {permissionDenied ? (
          <Text style={styles.errorText}>
            Location permission is required to show the map.
          </Text>
        ) : locationError ? (
          <Text style={styles.errorText}>{locationError}</Text>
        ) : (
          <ActivityIndicator style={styles.map} />
        )}
      </View>
    );
  }

  const distance =
    draft && location
      ? distanceMeters(
          { latitude: location.coords.latitude, longitude: location.coords.longitude },
          { latitude: draft.latitude, longitude: draft.longitude }
        )
      : null;
  const createdLabel = formatTimestamp(draft?.createdAt);
  const updatedLabel = formatTimestamp(draft?.updatedAt);

  return (
    <View style={styles.container}>
      {arrivalStatus ? <Text style={styles.arrivalText}>{arrivalStatus}</Text> : null}
      {error && !draft ? <Text style={styles.errorBanner}>{error}</Text> : null}

      <MapView
        ref={mapRef}
        style={styles.map}
        mapType={mapType}
        onPress={handleMapPress}
        onRegionChangeComplete={handleRegionChangeComplete}
        onMapReady={scheduleParkingFetch}
        initialRegion={initialRegion}
        zoomEnabled
        scrollEnabled
      >
        <Marker
          coordinate={location.coords}
          title="Your Position"
          anchor={{ x: 0.5, y: 0.5 }}
          tracksViewChanges={false}
        >
          <View style={styles.userDotOuter}>
            <View style={styles.userDotInner} />
          </View>
        </Marker>

        {destination && destination.entranceLat != null && destination.entranceLng != null ? (
          <Marker
            coordinate={{ latitude: destination.entranceLat, longitude: destination.entranceLng }}
            title={destination.name ?? 'Destination'}
            pinColor="orange"
          />
        ) : null}

        {visibleParkingLots.map((lot) => (
          <Marker
            key={`parking:${lot.id}`}
            coordinate={{ latitude: lot.latitude, longitude: lot.longitude }}
            title={lot.name}
            description={`Parking • ${formatDistance(lot.distanceMeters)} away`}
          >
            <View style={styles.parkingTag}>
              <Text style={styles.parkingTagText}>P</Text>
            </View>
          </Marker>
        ))}

        {visiblePins.map((pin) => (
          <Marker
            key={pin.id}
            coordinate={{ latitude: pin.latitude, longitude: pin.longitude }}
            title={pin.name}
            description={pin.address ?? `${pin.latitude.toFixed(5)}, ${pin.longitude.toFixed(5)}`}
            pinColor="green"
            onPress={() => openSavedPin(pin)}
          />
        ))}

        {draft && !draft.id && (
          <Marker
            coordinate={{ latitude: draft.latitude, longitude: draft.longitude }}
            title={draft.name || 'New pin'}
            description={draft.address || `${draft.latitude.toFixed(5)}, ${draft.longitude.toFixed(5)}`}
            pinColor="red"
          />
        )}
      </MapView>

      {!inspectionActive ? (
        <View style={styles.mapTypeToggle}>
          <Pressable
            onPress={() => setMapType('satellite')}
            style={[styles.toggleButton, mapType === 'satellite' && styles.toggleButtonActive]}
          >
            <Text style={[styles.toggleText, mapType === 'satellite' && styles.toggleTextActive]}>
              Satellite
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setMapType('terrain')}
            style={[styles.toggleButton, mapType === 'terrain' && styles.toggleButtonActive]}
          >
            <Text style={[styles.toggleText, mapType === 'terrain' && styles.toggleTextActive]}>
              Terrain
            </Text>
          </Pressable>
          <Pressable
            onPress={toggleCompass}
            accessibilityRole="button"
            accessibilityLabel="Toggle compass mode"
            accessibilityState={{ selected: compassEnabled }}
            style={[styles.toggleButton, compassEnabled && styles.toggleButtonActive]}
          >
            <Text style={[styles.toggleText, compassEnabled && styles.toggleTextActive]}>
              {compassEnabled && deviceHeading != null
                ? `Compass ${Math.round(deviceHeading)}°`
                : 'Compass'}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {headingError ? <Text style={styles.headingError}>{headingError}</Text> : null}

      <View style={styles.bottomControls}>
        <Pressable
          onPress={() => setIsPinMode((prev) => !prev)}
          style={[styles.controlButton, isPinMode && styles.controlButtonActive]}
        >
          <Text style={[styles.controlText, isPinMode && styles.controlTextActive]}>
            {isPinMode ? 'Tap map to pin' : 'Drop a pin'}
          </Text>
        </Pressable>
        <Pressable onPress={pinAtCurrentLocation} style={styles.controlButton}>
          <Text style={styles.controlText}>Pin my location</Text>
        </Pressable>
      </View>

      <Pressable
        onPress={recenterOnUser}
        accessibilityRole="button"
        accessibilityLabel="Recenter map on my location"
        style={styles.recenterButton}
      >
        <Text style={styles.recenterText}>Recenter</Text>
      </Pressable>

      <Modal visible={!!draft} transparent animationType="slide" onRequestClose={closeDraft}>
        <KeyboardAvoidingView
          style={styles.modalRoot}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Pressable style={styles.backdrop} onPress={closeDraft} />
          <View style={styles.sheet}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <View style={styles.sheetHeader}>
                <Text style={styles.sheetTitle}>{draft?.id ? 'Edit pin' : 'New pin'}</Text>
                <Text style={styles.sheetSubtitle}>
                  {draft?.id ? 'Saved to database' : 'Not saved yet'}
                </Text>
              </View>

              {error ? <Text style={styles.formError}>{error}</Text> : null}

              <Text style={styles.label}>Name</Text>
              <TextInput
                style={styles.input}
                placeholder="e.g. Front entrance"
                value={draft?.name ?? ''}
                onChangeText={(text) =>
                  setDraft((prev) => (prev ? { ...prev, name: text } : prev))
                }
              />

              <Text style={styles.label}>Address</Text>
              <TextInput
                style={styles.input}
                placeholder={geocoding ? 'Looking up address…' : 'Address'}
                value={draft?.address ?? ''}
                onChangeText={(text) =>
                  setDraft((prev) => (prev ? { ...prev, address: text } : prev))
                }
              />

              <Text style={styles.label}>Notes</Text>
              <TextInput
                style={[styles.input, styles.notesInput]}
                placeholder="Add extra details about this pin"
                value={draft?.notes ?? ''}
                multiline
                onChangeText={(text) =>
                  setDraft((prev) => (prev ? { ...prev, notes: text } : prev))
                }
              />

              <View style={styles.infoBox}>
                <Text style={styles.infoLine}>
                  Coordinates: {draft?.latitude.toFixed(6)}, {draft?.longitude.toFixed(6)}
                </Text>
                {distance != null ? (
                  <Text style={styles.infoLine}>Distance from you: {formatDistance(distance)}</Text>
                ) : null}
                {createdLabel ? (
                  <Text style={styles.infoLine}>Created: {createdLabel}</Text>
                ) : null}
                {updatedLabel ? (
                  <Text style={styles.infoLine}>Updated: {updatedLabel}</Text>
                ) : null}
                {draft?.id ? <Text style={styles.infoLine}>ID: {draft.id}</Text> : null}
              </View>

              {draft?.id ? (
                <Pressable
                  onPress={inspectDraft}
                  disabled={saving}
                  style={[styles.inspectButton, saving && styles.buttonDisabled]}
                >
                  <Text style={styles.inspectButtonText}>Inspect location</Text>
                </Pressable>
              ) : null}

              <Pressable
                onPress={saveDraft}
                disabled={saving || geocoding}
                style={[styles.saveButton, (saving || geocoding) && styles.buttonDisabled]}
              >
                <Text style={styles.saveButtonText}>
                  {saving ? 'Saving…' : draft?.id ? 'Save changes' : 'Save pin'}
                </Text>
              </Pressable>

              <View style={styles.secondaryRow}>
                <Pressable onPress={closeDraft} style={styles.secondaryButton} disabled={saving}>
                  <Text style={styles.secondaryText}>Cancel</Text>
                </Pressable>
                {draft?.id ? (
                  <Pressable
                    onPress={removeDraft}
                    style={[styles.secondaryButton, styles.deleteButton]}
                    disabled={saving}
                  >
                    <Text style={styles.deleteText}>Delete</Text>
                  </Pressable>
                ) : null}
              </View>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  map: { width: '100%', height: '100%' },
  parkingTag: {
    width: 28,
    height: 28,
    borderRadius: 6,
    backgroundColor: '#1565c0',
    borderWidth: 2,
    borderColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowOffset: { width: 0, height: 1 },
    shadowRadius: 2,
  },
  parkingTagText: { color: '#fff', fontSize: 16, fontWeight: '800', lineHeight: 18 },
  userDotOuter: {
    width: 15,
    height: 15,
    borderRadius: 11,
    backgroundColor: 'rgb(0, 95, 196)',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#fff',
  },
  userDotInner: {
    width: 15,
    height: 15,
    borderRadius: 6,
    backgroundColor: '#007AFF',
    borderWidth: 2,
    borderColor: '#fff',
  },
  arrivalText: { position: 'absolute', top: 64, zIndex: 100, backgroundColor: 'green', color: 'white', padding: 10, alignSelf: 'center', fontWeight: 'bold' },
  errorText: { margin: 20, fontSize: 16, color: '#b00020', textAlign: 'center' },
  errorBanner: { position: 'absolute', top: 64, left: 12, right: 12, zIndex: 100, backgroundColor: '#fdecea', color: '#b00020', padding: 10, borderRadius: 8 },
  headingError: { position: 'absolute', top: 52, right: 12, zIndex: 100, backgroundColor: '#fdecea', color: '#b00020', paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, maxWidth: '70%' },
  mapTypeToggle: { position: 'absolute', top: 12, right: 12, flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 8, padding: 3, zIndex: 100, elevation: 4 },
  toggleButton: { paddingVertical: 6, paddingHorizontal: 12, borderRadius: 6 },
  toggleButtonActive: { backgroundColor: '#155724' },
  toggleText: { fontSize: 13, fontWeight: '600', color: '#155724' },
  toggleTextActive: { color: '#fff' },
  bottomControls: { position: 'absolute', bottom: 30, left: 12, right: 12, flexDirection: 'row', gap: 10, zIndex: 100 },
  controlButton: { flex: 1, backgroundColor: 'rgba(255,255,255,0.92)', borderRadius: 8, paddingVertical: 12, alignItems: 'center', elevation: 4 },
  controlButtonActive: { backgroundColor: '#155724' },
  controlText: { fontSize: 14, fontWeight: '600', color: '#155724' },
  controlTextActive: { color: '#fff' },
  recenterButton: {
    position: 'absolute',
    right: 12,
    bottom: 88,
    backgroundColor: 'rgba(255,255,255,0.92)',
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 16,
    elevation: 4,
    zIndex: 100,
  },
  recenterText: { fontSize: 14, fontWeight: '600', color: '#155724' },
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 18, maxHeight: '85%' },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 },
  sheetTitle: { fontSize: 20, fontWeight: '700', color: '#111' },
  sheetSubtitle: { fontSize: 12, color: '#777' },
  formError: { backgroundColor: '#fdecea', color: '#b00020', padding: 8, borderRadius: 6, marginBottom: 8 },
  label: { fontSize: 12, fontWeight: '700', color: '#888', textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 12, marginBottom: 4 },
  input: { borderWidth: 1, borderColor: '#ccc', borderRadius: 8, paddingHorizontal: 10, paddingVertical: 10, fontSize: 15, backgroundColor: '#fff' },
  notesInput: { minHeight: 72, textAlignVertical: 'top' },
  infoBox: { marginTop: 14, backgroundColor: '#f5f7f5', borderRadius: 8, padding: 12 },
  infoLine: { fontSize: 13, color: '#444', marginBottom: 4 },
  saveButton: { marginTop: 16, backgroundColor: '#155724', borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
  inspectButton: { marginTop: 16, backgroundColor: '#0d47a1', borderRadius: 10, paddingVertical: 14, alignItems: 'center' },
  inspectButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  buttonDisabled: { opacity: 0.6 },
  saveButtonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  secondaryRow: { flexDirection: 'row', gap: 10, marginTop: 10 },
  secondaryButton: { flex: 1, borderRadius: 10, paddingVertical: 12, alignItems: 'center', backgroundColor: '#eee' },
  secondaryText: { color: '#333', fontSize: 15, fontWeight: '600' },
  deleteButton: { backgroundColor: '#fdecea' },
  deleteText: { color: '#b00020', fontSize: 15, fontWeight: '700' },
});
