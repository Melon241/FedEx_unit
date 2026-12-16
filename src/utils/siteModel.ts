import siteJson from '../data/burbank-site.json';
import type { Site } from './siteRoute';
import type { Complex } from './complexes';
import { loadPhoto, savePhoto } from './guideCache';

/** The Burbank complex layout and its Blender-built model (scripts/burbank). */
export const BURBANK_SITE = siteJson as unknown as Site;
export const BURBANK_MODEL_URL = '/models/burbank.glb';

/**
 * Gets the 3D model, keeping a copy on the phone so the guide works without signal.
 * Tries the network first so a rebuilt model reaches drivers.
 */
export const loadSiteModel = async (url: string): Promise<ArrayBuffer> => {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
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

/** Complexes the search box knows: "burbank 57" finds building 57 · 58 in Burbank. */
export const COMPLEXES: Complex[] = [
  { id: 'burbank', name: 'Burbank', aliases: ['burbank', '18307'], site: BURBANK_SITE },
];
