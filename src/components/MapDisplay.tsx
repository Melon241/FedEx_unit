import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';

maplibregl.setWorkerUrl(maplibreWorkerUrl);
import { apiFetch } from '../api/client';
import { createPin, deletePin, updatePin, type Pin } from '../api/pins';
import { createDeleteRequest } from '../api/requests';
import { listNearbyParking, type ParkingLot } from '../api/parking';
import { reverseGeocode } from '../api/geocode';
import type { HouseRecord, ZipAreaDef, ZipBounds } from '../api/houses';
import { useLocation } from '../hooks/useLocation';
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

type MapDisplayProps = {
  role: 'admin' | 'driver';
  destination?: Destination | null;
  selectedPin?: Pin | null;
  query?: string;
  pins: Pin[];
  zipAreas?: ZipAreaDef[];
  selectedAreaId?: string | null;
  houses?: HouseRecord[];
  onSelectHouse?: (house: HouseRecord) => void;
  onPinsChanged?: () => Promise<void> | void;
  onInspectPin?: (pin: Pin) => void;
  inspectionActive?: boolean;
  onViewportChange?: (bounds: ZipBounds) => void;
  onRequestAdd?: (input: {
    name: string;
    address?: string;
    notes?: string;
    latitude: number;
    longitude: number;
  }) => Promise<void>;
};

const OPENFREEMAP_VECTOR_STYLE = 'https://tiles.openfreemap.org/styles/bright';
const ARRIVAL_RADIUS_METERS = 20;
const ARRIVAL_EXIT_RADIUS_METERS = 40;
const PARKING_RADIUS_METERS = 1000;
const PARKING_REFETCH_DISTANCE_METERS = 200;
const PARKING_FETCH_DEBOUNCE_MS = 450;
const MARKER_PRESS_GUARD_MS = 400;
const DEFAULT_ZOOM = 14;
const PIN_DROP_ZOOM = 17;
const MAX_VECTOR_ZOOM = 22;

const formatTimestamp = (value?: string) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
};

const createCircleMarkerElement = (label: string, className: string, title?: string) => {
  const el = document.createElement('div');
  el.className = `map-pin ${className}`;
  el.textContent = label;
  if (title) el.title = title;
  return el;
};

const createParkingMarkerElement = (title: string) => {
  const el = document.createElement('div');
  el.className = 'parking-tag';
  el.textContent = 'P';
  el.title = title;
  return el;
};

const createUserMarkerElement = () => {
  const el = document.createElement('div');
  el.className = 'user-dot-wrap';
  const pulse = document.createElement('div');
  pulse.className = 'user-dot-pulse';
  const dot = document.createElement('div');
  dot.className = 'user-dot';
  el.appendChild(pulse);
  el.appendChild(dot);
  return el;
};

export const MapDisplay = ({
  role,
  destination = null,
  selectedPin = null,
  query = '',
  pins,
  zipAreas = [],
  selectedAreaId = null,
  houses = [],
  onSelectHouse,
  onPinsChanged,
  onInspectPin,
  inspectionActive = false,
  onViewportChange,
  onRequestAdd,
}: MapDisplayProps) => {
  const { location, errorMsg: locationNotice } = useLocation();
  const [arrivalStatus, setArrivalStatus] = useState<string>('');
  const [compassEnabled, setCompassEnabled] = useState(false);
  const [trackingEnabled, setTrackingEnabled] = useState(false);
  const [isPinMode, setIsPinMode] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [geocoding, setGeocoding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [parkingLots, setParkingLots] = useState<ParkingLot[]>([]);
  const [styleReady, setStyleReady] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const isPinModeRef = useRef(isPinMode);
  const locationRef = useRef(location);
  const onSelectHouseRef = useRef(onSelectHouse);
  const onViewportChangeRef = useRef(onViewportChange);
  const lastMarkerPressAt = useRef(0);
  const lastParkingLookup = useRef<Coords | null>(null);
  const parkingRequestId = useRef(0);
  const parkingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewportTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusedSelectionKey = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    isPinModeRef.current = isPinMode;
  }, [isPinMode]);

  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  useEffect(() => {
    onSelectHouseRef.current = onSelectHouse;
  }, [onSelectHouse]);

  useEffect(() => {
    onViewportChangeRef.current = onViewportChange;
  }, [onViewportChange]);

  const userLat = location?.coords.latitude ?? null;
  const userLng = location?.coords.longitude ?? null;
  const userCoords: Coords | null = useMemo(
    () => (userLat != null && userLng != null ? { latitude: userLat, longitude: userLng } : null),
    [userLat, userLng]
  );

  const normalizedQuery = query.trim().toLowerCase();

  const visibleParkingLots = useMemo(
    () =>
      userCoords
        ? parkingLots.filter(
            (lot) =>
              distanceMeters(userCoords, {
                latitude: lot.latitude,
                longitude: lot.longitude,
              }) <= PARKING_RADIUS_METERS
          )
        : [],
    [parkingLots, userCoords]
  );

  const visiblePins = useMemo(() => {
    if (normalizedQuery) {
      return pins.filter(
        (pin) =>
          pin.name.toLowerCase().includes(normalizedQuery) ||
          (pin.address ?? '').toLowerCase().includes(normalizedQuery) ||
          (pin.notes ?? '').toLowerCase().includes(normalizedQuery) ||
          pin.id === selectedPin?.id
      );
    }
    return pins;
  }, [normalizedQuery, pins, selectedPin?.id]);

  const fetchParkingForViewport = useCallback(async () => {
    const map = mapRef.current;
    const currentLocation = locationRef.current;
    if (!map || !currentLocation) return;

    const center: Coords = {
      latitude: currentLocation.coords.latitude,
      longitude: currentLocation.coords.longitude,
    };

    const mapBounds = map.getBounds();
    const bounds = {
      south: Math.max(mapBounds.getSouth(), center.latitude - 0.02),
      west: Math.max(mapBounds.getWest(), center.longitude - 0.02),
      north: Math.min(mapBounds.getNorth(), center.latitude + 0.02),
      east: Math.min(mapBounds.getEast(), center.longitude + 0.02),
    };

    if (bounds.south >= bounds.north || bounds.west >= bounds.east) {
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
            distanceMeters(center, { latitude: lot.latitude, longitude: lot.longitude }) <=
            PARKING_RADIUS_METERS
        )
      );
    } catch {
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

  const scheduleViewportNotify = useCallback(() => {
    if (viewportTimer.current) clearTimeout(viewportTimer.current);
    viewportTimer.current = setTimeout(() => {
      viewportTimer.current = null;
      const map = mapRef.current;
      if (!map || !onViewportChangeRef.current) return;
      const b = map.getBounds();
      onViewportChangeRef.current({
        south: b.getSouth(),
        west: b.getWest(),
        north: b.getNorth(),
        east: b.getEast(),
      });
    }, 250);
  }, []);

  const focusOnCoords = useCallback((coords: Coords, zoom = PIN_DROP_ZOOM) => {
    setTrackingEnabled(false);
    setIsPinMode(false);
    mapRef.current?.flyTo({
      center: [coords.longitude, coords.latitude],
      zoom,
      duration: 700,
    });
  }, []);

  const startDraft = useCallback(
    async (coords: Coords) => {
      setIsPinMode(false);
      setError(null);
      setNotice(null);
      focusOnCoords(coords);
      setDraft({
        latitude: coords.latitude,
        longitude: coords.longitude,
        name: '',
        notes: '',
        address: '',
      });
      setGeocoding(true);
      const address = await reverseGeocode(coords.latitude, coords.longitude);
      setDraft((prev) =>
        prev &&
        prev.id == null &&
        prev.latitude === coords.latitude &&
        prev.longitude === coords.longitude
          ? { ...prev, address }
          : prev
      );
      setGeocoding(false);
    },
    [focusOnCoords]
  );

  const focusOnCoordsRef = useRef(focusOnCoords);
  const scheduleParkingFetchRef = useRef(scheduleParkingFetch);
  const scheduleViewportNotifyRef = useRef(scheduleViewportNotify);
  const startDraftRef = useRef(startDraft);

  useEffect(() => {
    focusOnCoordsRef.current = focusOnCoords;
    scheduleParkingFetchRef.current = scheduleParkingFetch;
    scheduleViewportNotifyRef.current = scheduleViewportNotify;
    startDraftRef.current = startDraft;
  }, [focusOnCoords, scheduleParkingFetch, scheduleViewportNotify, startDraft]);

  // Destroy MapLibre instance only when MapDisplay unmounts (never on GPS ticks)
  useEffect(() => {
    return () => {
      setStyleReady(false);
      for (const m of markersRef.current) m.remove();
      markersRef.current = [];
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, []);

  // Initialize MapLibre GL map once when container & initial coordinates are ready
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current || !userCoords) return;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: mapContainerRef.current,
        style: OPENFREEMAP_VECTOR_STYLE,
        center: [userCoords.longitude, userCoords.latitude],
        zoom: DEFAULT_ZOOM,
        minZoom: 2,
        maxZoom: MAX_VECTOR_ZOOM,
        pitch: 0,
        maxPitch: 0,
        pitchWithRotate: false,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not initialize vector map: ${err.message}`
          : 'Could not initialize vector map.'
      );
      return;
    }

    map.addControl(
      new maplibregl.NavigationControl({ showCompass: true, showZoom: true, visualizePitch: false }),
      'top-left'
    );
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');

    let reportedStyleLoad = false;
    let lastTileErrorAt = 0;

    const reportTileStatus = (ok: boolean, detail?: string) => {
      void apiFetch('/api/geo/tile-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ok, detail }),
      }).catch(() => undefined);
    };

    map.on('error', (event) => {
      const now = Date.now();
      if (now - lastTileErrorAt < 60_000) return;
      const errMsg =
        event?.error instanceof Error
          ? event.error.message
          : typeof event?.error === 'string'
            ? event.error
            : 'Map tile/style error';
      if (
        errMsg.toLowerCase().includes('openfreemap') ||
        errMsg.toLowerCase().includes('tile') ||
        errMsg.toLowerCase().includes('style') ||
        errMsg.toLowerCase().includes('fetch')
      ) {
        lastTileErrorAt = now;
        reportTileStatus(false, errMsg.slice(0, 200));
      }
    });

    map.on('style.load', () => {
      if (!reportedStyleLoad) {
        reportedStyleLoad = true;
        reportTileStatus(true);
      }
      const style = map.getStyle();
      for (const layer of style?.layers ?? []) {
        if (layer.type === 'fill-extrusion') {
          map.setLayoutProperty(layer.id, 'visibility', 'none');
        }
      }

      // Display native OSM 2D vector house numbers inside OpenFreeMap's openmaptiles source
      if (map.getSource('openmaptiles') && !map.getLayer('openfreemap-housenumbers')) {
        map.addLayer({
          id: 'openfreemap-housenumbers',
          type: 'symbol',
          source: 'openmaptiles',
          'source-layer': 'housenumber',
          minzoom: 14,
          layout: {
            'text-field': ['get', 'housenumber'],
            'text-font': ['Noto Sans Regular'],
            'text-size': 11,
            'text-allow-overlap': false,
            'text-padding': 2,
          },
          paint: {
            'text-color': '#374151',
            'text-halo-color': '#ffffff',
            'text-halo-width': 1.5,
          },
        });
      }

      if (!map.getSource('zip-zones-source')) {
        map.addSource('zip-zones-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'zip-zones-fill',
          type: 'fill',
          source: 'zip-zones-source',
          paint: {
            'fill-color': ['case', ['boolean', ['get', 'active'], false], '#155724', '#64748b'],
            'fill-opacity': ['case', ['boolean', ['get', 'active'], false], 0.08, 0.02],
          },
        });
        map.addLayer({
          id: 'zip-zones-outline',
          type: 'line',
          source: 'zip-zones-source',
          paint: {
            'line-color': ['case', ['boolean', ['get', 'active'], false], '#155724', '#64748b'],
            'line-width': ['case', ['boolean', ['get', 'active'], false], 2.5, 1.5],
            'line-dasharray': [3, 2],
          },
        });
      }

      if (!map.getSource('zip-zones-labels-source')) {
        map.addSource('zip-zones-labels-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'zip-zones-labels',
          type: 'symbol',
          source: 'zip-zones-labels-source',
          layout: {
            'text-field': ['get', 'name'],
            'text-font': ['Noto Sans Bold'],
            'text-size': 13,
            'text-allow-overlap': true,
          },
          paint: {
            'text-color': ['case', ['boolean', ['get', 'active'], false], '#155724', '#475569'],
            'text-halo-color': '#ffffff',
            'text-halo-width': 2,
          },
        });
      }

      if (!map.getSource('zip-houses-source')) {
        map.addSource('zip-houses-source', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
        map.addLayer({
          id: 'zip-houses-circles',
          type: 'circle',
          source: 'zip-houses-source',
          paint: {
            'circle-radius': ['case', ['boolean', ['get', 'selected'], false], 8, 5],
            'circle-color': ['case', ['boolean', ['get', 'selected'], false], '#ef6c00', '#155724'],
            'circle-stroke-color': '#ffffff',
            'circle-stroke-width': ['case', ['boolean', ['get', 'selected'], false], 2.5, 1.5],
          },
        });
        map.addLayer({
          id: 'zip-houses-labels',
          type: 'symbol',
          source: 'zip-houses-source',
          layout: {
            'text-field': ['get', 'housenumber'],
            'text-font': ['Noto Sans Bold'],
            'text-size': ['case', ['boolean', ['get', 'selected'], false], 13, 11],
            'text-offset': [0, 1.15],
            'text-anchor': 'top',
            'text-allow-overlap': false,
          },
          paint: {
            'text-color': ['case', ['boolean', ['get', 'selected'], false], '#c2410c', '#155724'],
            'text-halo-color': '#ffffff',
            'text-halo-width': 2,
          },
        });
      }

      const handleHouseClick = (e: maplibregl.MapLayerMouseEvent) => {
        const feature = e.features?.[0];
        if (!feature || !feature.properties) return;
        lastMarkerPressAt.current = Date.now();
        const props = feature.properties as Record<string, unknown>;
        const house: HouseRecord = {
          id: String(props.id ?? ''),
          housenumber: String(props.housenumber ?? ''),
          street: String(props.street ?? ''),
          zip: String(props.zip ?? ''),
          address: String(props.address ?? ''),
          latitude: Number(props.latitude),
          longitude: Number(props.longitude),
        };
        if (!Number.isFinite(house.latitude) || !Number.isFinite(house.longitude)) return;
        focusOnCoordsRef.current({ latitude: house.latitude, longitude: house.longitude });
        onSelectHouseRef.current?.(house);
      };

      const handleHouseEnter = () => {
        map.getCanvas().style.cursor = 'pointer';
      };
      const handleHouseLeave = () => {
        map.getCanvas().style.cursor = '';
      };

      for (const layerId of ['zip-houses-circles', 'zip-houses-labels']) {
        map.on('click', layerId, handleHouseClick);
        map.on('mouseenter', layerId, handleHouseEnter);
        map.on('mouseleave', layerId, handleHouseLeave);
      }

      setStyleReady(true);
    });

    map.on('click', (e: maplibregl.MapMouseEvent) => {
      if (Date.now() - lastMarkerPressAt.current < MARKER_PRESS_GUARD_MS) {
        lastMarkerPressAt.current = 0;
        return;
      }
      if (!isPinModeRef.current) return;
      void startDraftRef.current({ latitude: e.lngLat.lat, longitude: e.lngLat.lng });
    });

    map.on('dragstart', () => {
      setTrackingEnabled(false);
    });

    map.on('moveend', () => {
      scheduleParkingFetchRef.current();
      scheduleViewportNotifyRef.current();
    });

    map.on('load', () => {
      scheduleParkingFetchRef.current();
      scheduleViewportNotifyRef.current();
    });

    mapRef.current = map;
  }, [userCoords]);

  // Update configurable ZIP zone boundaries & queryable house numbers on GeoJSON sources
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady) return;

    const zonesSource = map.getSource('zip-zones-source') as maplibregl.GeoJSONSource | undefined;
    if (zonesSource) {
      zonesSource.setData({
        type: 'FeatureCollection',
        features: zipAreas.map((area) => {
          const { south, west, north, east } = area.bounds;
          return {
            type: 'Feature',
            properties: {
              id: area.id,
              name: area.name,
              active: area.id === selectedAreaId,
            },
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [west, south],
                  [east, south],
                  [east, north],
                  [west, north],
                  [west, south],
                ],
              ],
            },
          };
        }),
      });
    }

    const labelsSource = map.getSource('zip-zones-labels-source') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (labelsSource) {
      labelsSource.setData({
        type: 'FeatureCollection',
        features: zipAreas.map((area) => ({
          type: 'Feature',
          properties: {
            id: area.id,
            name: area.name,
            active: area.id === selectedAreaId,
          },
          geometry: {
            type: 'Point',
            coordinates: [area.center.longitude, area.center.latitude],
          },
        })),
      });
    }

    const housesSource = map.getSource('zip-houses-source') as maplibregl.GeoJSONSource | undefined;
    if (housesSource) {
      housesSource.setData({
        type: 'FeatureCollection',
        features: houses.map((h) => ({
          type: 'Feature',
          properties: {
            id: h.id,
            housenumber: h.housenumber,
            street: h.street,
            zip: h.zip,
            address: h.address,
            latitude: h.latitude,
            longitude: h.longitude,
            selected: destination?.id === h.id,
          },
          geometry: {
            type: 'Point',
            coordinates: [h.longitude, h.latitude],
          },
        })),
      });
    }
  }, [destination?.id, houses, selectedAreaId, styleReady, zipAreas]);

  const prevCompassEnabledRef = useRef(false);

  // Apply 2D compass heading changes only while Compass is enabled or just turned off
  useEffect(() => {
    const map = mapRef.current;
    const wasEnabled = prevCompassEnabledRef.current;
    prevCompassEnabledRef.current = compassEnabled;
    if (!map || (!compassEnabled && !wasEnabled)) return;
    map.easeTo({
      pitch: 0,
      bearing: compassEnabled && location?.coords.heading != null ? location.coords.heading : 0,
      duration: 450,
    });
  }, [compassEnabled, location?.coords.heading]);

  // Arrival checking and auto-follow user
  useEffect(() => {
    if (!userCoords) return;

    if (destination?.entranceLat != null && destination?.entranceLng != null) {
      const dist = distanceMeters(userCoords, {
        latitude: destination.entranceLat,
        longitude: destination.entranceLng,
      });
      setArrivalStatus((prev) => {
        if (dist <= ARRIVAL_RADIUS_METERS) return 'Arrived at Destination!';
        if (prev && dist > ARRIVAL_EXIT_RADIUS_METERS) return '';
        return prev;
      });
    } else {
      setArrivalStatus('');
    }

    const previous = lastParkingLookup.current;
    if (!previous || distanceMeters(previous, userCoords) >= PARKING_REFETCH_DISTANCE_METERS) {
      scheduleParkingFetch();
    }

    if (trackingEnabled && !inspectionActive && mapRef.current) {
      mapRef.current.panTo([userCoords.longitude, userCoords.latitude]);
    }
  }, [destination, inspectionActive, scheduleParkingFetch, trackingEnabled, userCoords]);

  // Focus map when destination or selected pin changes
  const selectionKey = destination?.id
    ? `destination:${destination.id}`
    : selectedPin
      ? `pin:${selectedPin.id}`
      : null;

  useEffect(() => {
    if (!selectionKey) {
      focusedSelectionKey.current = null;
      return;
    }
    if (!mapRef.current || focusedSelectionKey.current === selectionKey) return;

    if (destination && destination.entranceLat != null && destination.entranceLng != null) {
      focusedSelectionKey.current = selectionKey;
      focusOnCoords(
        { latitude: destination.entranceLat, longitude: destination.entranceLng },
        destination.id.startsWith('zip-') ? DEFAULT_ZOOM : PIN_DROP_ZOOM
      );
      return;
    }

    if (selectedPin) {
      focusedSelectionKey.current = selectionKey;
      focusOnCoords({ latitude: selectedPin.latitude, longitude: selectedPin.longitude });
    }
  }, [destination, focusOnCoords, selectedPin, selectionKey]);

  // Render MapLibre GL DOM markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const marker of markersRef.current) marker.remove();
    markersRef.current = [];

    if (userCoords) {
      const userMarker = new maplibregl.Marker({
        element: createUserMarkerElement(),
        anchor: 'center',
      })
        .setLngLat([userCoords.longitude, userCoords.latitude])
        .addTo(map);
      markersRef.current.push(userMarker);
    }

    if (destination && destination.entranceLat != null && destination.entranceLng != null) {
      const destEl = createCircleMarkerElement('D', 'destination-pin', destination.name);
      const destMarker = new maplibregl.Marker({ element: destEl, anchor: 'bottom' })
        .setLngLat([destination.entranceLng, destination.entranceLat])
        .addTo(map);
      if (destination.name) {
        destMarker.setPopup(new maplibregl.Popup({ offset: 24 }).setText(destination.name));
      }
      markersRef.current.push(destMarker);
    }

    for (const lot of visibleParkingLots) {
      const title = `${lot.name} (${formatDistance(lot.distanceMeters)})`;
      const parkingEl = createParkingMarkerElement(title);
      const parkingMarker = new maplibregl.Marker({ element: parkingEl, anchor: 'center' })
        .setLngLat([lot.longitude, lot.latitude])
        .setPopup(new maplibregl.Popup({ offset: 14 }).setText(title))
        .addTo(map);
      markersRef.current.push(parkingMarker);
    }

    for (const pin of visiblePins) {
      const pinEl = createCircleMarkerElement('P', 'saved-pin', pin.name);
      pinEl.addEventListener('click', (e) => {
        e.stopPropagation();
        lastMarkerPressAt.current = Date.now();
        setError(null);
        setNotice(null);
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
      });
      const pinMarker = new maplibregl.Marker({ element: pinEl, anchor: 'bottom' })
        .setLngLat([pin.longitude, pin.latitude])
        .addTo(map);
      markersRef.current.push(pinMarker);
    }

    if (draft && !draft.id) {
      const draftEl = createCircleMarkerElement('P', 'draft-pin', 'New pin');
      const draftMarker = new maplibregl.Marker({ element: draftEl, anchor: 'bottom' })
        .setLngLat([draft.longitude, draft.latitude])
        .addTo(map);
      markersRef.current.push(draftMarker);
    }
  }, [destination, draft, focusOnCoords, userCoords, visibleParkingLots, visiblePins]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      parkingRequestId.current += 1;
      if (parkingTimer.current) {
        clearTimeout(parkingTimer.current);
        parkingTimer.current = null;
      }
      if (viewportTimer.current) {
        clearTimeout(viewportTimer.current);
        viewportTimer.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => {
      setNotice(null);
    }, 3000);
    return () => clearTimeout(timer);
  }, [notice]);

  const recenterOnUser = () => {
    setIsPinMode(false);
    if (userCoords && mapRef.current) {
      mapRef.current.flyTo({
        center: [userCoords.longitude, userCoords.latitude],
        zoom: DEFAULT_ZOOM,
        duration: 500,
      });
    }
  };

  const pinAtCurrentLocation = () => {
    if (!userCoords) return;
    void startDraft(userCoords);
  };

  const refreshPins = async () => {
    try {
      await onPinsChanged?.();
    } catch {
      setError('Could not refresh saved pins. Is the server running?');
    }
  };

  const pinNameInputRef = useRef<HTMLInputElement | null>(null);

  const saveDraft = async () => {
    if (!draft) return;
    const trimmedName = draft.name.trim();
    if (!trimmedName) {
      setError('Pin name is required.');
      pinNameInputRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const input = {
        name: trimmedName,
        notes: draft.notes.trim() || undefined,
        address: draft.address.trim() || undefined,
        latitude: draft.latitude,
        longitude: draft.longitude,
      };
      if (role === 'driver') {
        if (draft.id) {
          setError('Drivers can request deletion from pin details.');
        } else {
          await onRequestAdd?.(input);
          setDraft(null);
          setIsPinMode(false);
          setNotice('Your add-location request was sent to admin.');
        }
        return;
      }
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
      setNotice(draft.id ? 'Pin changes saved.' : 'Pin saved to database.');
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
    setNotice(null);
    try {
      if (role === 'driver') {
        await createDeleteRequest(draft.id);
        setDraft(null);
        setNotice('Your delete-location request was sent to admin.');
      } else {
        await deletePin(draft.id);
        setDraft(null);
        await refreshPins();
        setNotice('Pin deleted.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete pin');
    } finally {
      setSaving(false);
    }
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

  if (!userCoords) {
    return (
      <div className="map-container center-muted">
        <div>Locating position…</div>
      </div>
    );
  }

  const distance =
    draft && userCoords
      ? distanceMeters(userCoords, { latitude: draft.latitude, longitude: draft.longitude })
      : null;
  const createdLabel = formatTimestamp(draft?.createdAt);
  const updatedLabel = formatTimestamp(draft?.updatedAt);

  return (
    <div className={`map-container ${isPinMode ? 'pin-mode-cursor' : ''}`}>
      {arrivalStatus ? <div className="arrival-banner">{arrivalStatus}</div> : null}
      {error && !draft ? <div className="map-error-banner">{error}</div> : null}
      {notice && !draft ? <div className="map-notice-banner">{notice}</div> : null}
      {locationNotice && !notice && !arrivalStatus ? (
        <div className="map-location-hint">{locationNotice}</div>
      ) : null}

      <div ref={mapContainerRef} className="maplibre-host" />

      {isPinMode && !draft ? (
        <div className="pin-mode-hint">Click anywhere on the map to place a pin</div>
      ) : null}

      {!inspectionActive ? (
        <div className="map-mode-toggle">
          <button
            type="button"
            onClick={() => setTrackingEnabled((prev) => !prev)}
            className={`toggle-btn ${trackingEnabled ? 'toggle-btn-active' : ''}`}
          >
            Follow
          </button>
          <button
            type="button"
            onClick={() => {
              setCompassEnabled((prev) => !prev);
              setIsPinMode(false);
            }}
            className={`toggle-btn ${compassEnabled ? 'toggle-btn-active' : ''}`}
          >
            Compass
          </button>
        </div>
      ) : null}

      <button type="button" onClick={recenterOnUser} className="recenter-btn">
        Recenter
      </button>

      <div className="bottom-controls">
        <button
          type="button"
          onClick={() => {
            setIsPinMode((prev) => {
              const next = !prev;
              if (next && mapRef.current) {
                mapRef.current.zoomTo(Math.max(mapRef.current.getZoom(), 16), { duration: 400 });
              }
              return next;
            });
            setTrackingEnabled(false);
          }}
          className={`control-btn ${isPinMode ? 'control-btn-active' : ''}`}
        >
          {isPinMode ? 'Tap map (Cancel)' : 'Drop a pin'}
        </button>
        <button type="button" onClick={pinAtCurrentLocation} className="control-btn">
          Pin my location
        </button>
      </div>

      {draft ? (
        <div className="modal-root" role="dialog" aria-modal="true">
          <div
            className="modal-backdrop"
            onClick={() => {
              if (!saving) {
                setDraft(null);
                setError(null);
              }
            }}
          />
          <div className="modal-sheet">
            <div className="sheet-header">
              <div className="sheet-title">{draft.id ? 'Edit pin' : 'New pin'}</div>
              <div className="sheet-subtitle">
                {draft.id ? 'Saved to database' : 'Not saved yet'}
              </div>
            </div>

            {error ? <div className="form-error">{error}</div> : null}
            {notice && !error ? <div className="info-notice">{notice}</div> : null}

            <label className="sheet-label" htmlFor="pin-name">
              Name *
            </label>
            <input
              ref={pinNameInputRef}
              id="pin-name"
              className="sheet-input"
              required
              aria-required="true"
              placeholder="Required (e.g. Front entrance)"
              value={draft.name}
              onChange={(e) => {
                const value = e.target.value;
                if (error && value.trim()) setError(null);
                setDraft((prev) => (prev ? { ...prev, name: value } : prev));
              }}
            />

            <label className="sheet-label" htmlFor="pin-address">
              Address
            </label>
            <input
              id="pin-address"
              className="sheet-input"
              placeholder={geocoding ? 'Looking up address…' : 'Address'}
              value={draft.address}
              onChange={(e) =>
                setDraft((prev) => (prev ? { ...prev, address: e.target.value } : prev))
              }
            />

            <label className="sheet-label" htmlFor="pin-notes">
              Notes
            </label>
            <textarea
              id="pin-notes"
              className="sheet-input sheet-textarea"
              placeholder="Add extra details about this pin"
              value={draft.notes}
              onChange={(e) =>
                setDraft((prev) => (prev ? { ...prev, notes: e.target.value } : prev))
              }
            />

            <div className="info-box">
              <div className="info-line">
                Coordinates: {draft.latitude.toFixed(6)}, {draft.longitude.toFixed(6)}
              </div>
              {distance != null ? (
                <div className="info-line">Distance from you: {formatDistance(distance)}</div>
              ) : null}
              {createdLabel ? <div className="info-line">Created: {createdLabel}</div> : null}
              {updatedLabel ? <div className="info-line">Updated: {updatedLabel}</div> : null}
              {draft.id ? <div className="info-line">ID: {draft.id}</div> : null}
            </div>

            {draft.id ? (
              <button type="button" onClick={inspectDraft} className="inspect-btn">
                Steps &amp; Photos
              </button>
            ) : null}

            {!(role === 'driver' && draft.id) ? (
              <button
                type="button"
                onClick={() => void saveDraft()}
                disabled={saving}
                className="save-btn"
              >
                {saving
                  ? 'Saving…'
                  : role === 'driver'
                    ? 'Request add location'
                    : draft.id
                      ? 'Save changes'
                      : 'Save pin'}
              </button>
            ) : null}

            <div className="secondary-row">
              <button
                type="button"
                onClick={() => {
                  if (!saving) {
                    setDraft(null);
                    setError(null);
                  }
                }}
                className="sheet-secondary-btn"
                disabled={saving}
              >
                Cancel
              </button>
              {draft.id ? (
                <button
                  type="button"
                  onClick={() => void removeDraft()}
                  className="sheet-secondary-btn sheet-delete-btn"
                  disabled={saving}
                >
                  {role === 'driver' ? 'Request delete' : 'Delete'}
                </button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
};
