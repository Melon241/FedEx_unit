import { useEffect, useRef } from 'react';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { RunFix } from '../api/runs';

maplibregl.setWorkerUrl(maplibreWorkerUrl);

const STYLE = 'https://tiles.openfreemap.org/styles/bright';

/** A run's GPS trail on the map: green dot at the start, red dot at the end, the room in yellow. */
export function RunTrailMap({
  fixes,
  room,
}: {
  fixes: RunFix[];
  room?: { lat: number; lng: number } | null;
}) {
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!box.current) return;
    const points = fixes.map((f) => [f.lng, f.lat] as [number, number]);
    const first = points[0] ?? (room ? ([room.lng, room.lat] as [number, number]) : [0, 0]);
    const map = new maplibregl.Map({
      container: box.current,
      style: STYLE,
      center: first,
      zoom: 17,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const dot = (color: string) => {
      const el = document.createElement('div');
      el.className = 'trail-dot';
      el.style.background = color;
      return el;
    };

    map.on('load', () => {
      if (points.length > 1) {
        map.addSource('trail', {
          type: 'geojson',
          data: { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: points } },
        });
        map.addLayer({
          id: 'trail-line',
          type: 'line',
          source: 'trail',
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#0b4ea2', 'line-width': 5 },
        });
      }
      const bounds = new maplibregl.LngLatBounds();
      points.forEach((p) => bounds.extend(p));
      if (points.length > 0) {
        new maplibregl.Marker({ element: dot('#00573a') }).setLngLat(points[0]).addTo(map);
        if (points.length > 1) {
          new maplibregl.Marker({ element: dot('#b3151b') }).setLngLat(points[points.length - 1]).addTo(map);
        }
      }
      if (room) {
        new maplibregl.Marker({ element: dot('#ffc800') }).setLngLat([room.lng, room.lat]).addTo(map);
        bounds.extend([room.lng, room.lat]);
      }
      if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 40, maxZoom: 19, duration: 0 });
    });
    return () => map.remove();
  }, [fixes, room]);

  return <div ref={box} className="trail-map" role="img" aria-label="Map of the driver's route" />;
}
