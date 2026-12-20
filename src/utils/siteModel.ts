import avalonJson from '../data/avalon-site.json';
import burbankJson from '../data/burbank-site.json';
import { buildGrid, matchPinTarget, pinInSite, type Grid, type PinText, type Site } from './siteRoute';
import { planPins, type Complex } from './complexes';
import type { Pin } from '../api/pins';
import type { Coords } from './geo';
import { loadPhoto, savePhoto } from './guideCache';

/**
 * Complexes with a layout and a Blender-built 3D model (scripts/burbank, scripts/avalon). The search
 * box knows them too: "burbank 57" finds building 57 · 58, "20528 312" finds unit 312 in 20528.
 */
export const COMPLEXES: Complex[] = [
  {
    id: 'burbank',
    name: 'Burbank',
    aliases: ['burbank', '18307'],
    site: burbankJson as unknown as Site,
    modelUrl: '/models/burbank.glb',
  },
  {
    id: 'avalon',
    name: 'Avalon',
    aliases: ['avalon'],
    site: avalonJson as unknown as Site,
    modelUrl: '/models/avalon.glb',
  },
];

/** The mapped complex a pin is in, and what it points at there; null for any other pin. */
export const complexOfPin = (pin: PinText & Coords) => {
  for (const complex of COMPLEXES) {
    const target = pinInSite(complex.site, pin) ? matchPinTarget(complex.site, pin) : null;
    if (target) return { complex, target };
  }
  return null;
};

const grids = new Map<string, Grid>();
/** The route grid of a complex, built once. */
export const gridOf = (complex: Complex): Grid => {
  let grid = grids.get(complex.id);
  if (!grid) grids.set(complex.id, (grid = buildGrid(complex.site)));
  return grid;
};

const plans = new Map<string, Pin[]>();
/** Places known from the community plan, so drivers can search them without any saved pins. */
export const planPinsOf = (complex: Complex): Pin[] => {
  let pins = plans.get(complex.id);
  if (!pins) plans.set(complex.id, (pins = planPins(complex)));
  return pins;
};

/**
 * Gets the 3D model, keeping a copy on the phone so the guide works without signal.
 * Tries the network first so a rebuilt model reaches drivers.
 */
export const loadSiteModel = async (url: string): Promise<ArrayBuffer> => {
  const download = async (cache: RequestCache) => {
    const res = await fetch(url, { cache });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.blob();
  };
  try {
    // The browser's cache can fail while it swaps an old model for a rebuilt one: then go round it
    const blob = await download('default').catch(() => download('no-store'));
    await savePhoto(url, blob);
    return await blob.arrayBuffer();
  } catch (e) {
    const cached = await loadPhoto(url);
    if (cached) return await cached.arrayBuffer();
    throw e instanceof Error ? e : new Error('Could not load the 3D model');
  }
};

/** Starts downloading the 3D viewer code now, so it is on the phone before signal drops. */
export const preloadSite3DView = () => import('../components/Site3DView');
