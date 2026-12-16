/**
 * Search by complex, then by building or unit number inside it:
 *   "burbank"            -> the Burbank complex; pick it, then
 *   "57"                 -> building 57 · 58 in it
 *   "burbank 57" and "complex: burbank 57" offer the complex with 57 ready to look up.
 * A number on its own is not searched until a complex is picked.
 * A pin belongs to a complex when its name matches one of the complex's buildings and it is
 * within 1 km of it (the same rule the 3D guide uses).
 */
import { matchPinTarget, pinInSite, type Site } from './siteRoute.ts';

export type Complex = {
  id: string;
  name: string;
  /** Words that pick this complex in the search box, lower case */
  aliases: string[];
  site: Site;
};

type PinLike = { id: string; name: string; latitude: number; longitude: number };

export type ComplexHit<P extends PinLike> = {
  pin: P;
  /** Unit typed by the driver, when it is one of this building's units */
  unit: number | null;
  /** Floor of that unit (lower number is floor 1) */
  floor: number | null;
};

export const pinInComplex = (complex: Complex, pin: PinLike) => pinInSite(complex.site, pin);

const PREFIX = /^\s*complex\s*:\s*/i;

/**
 * Splits a search into a complex and the rest. A complex is picked by its name or an alias, typed
 * in full or as a start of at least 3 letters. Returns null for a plain search.
 */
export const parseComplexQuery = (
  complexes: Complex[],
  query: string
): { complex: Complex; rest: string } | null => {
  const hadPrefix = PREFIX.test(query);
  const text = query.replace(PREFIX, '').trim().toLowerCase();
  if (!text) return null;
  const [first, ...more] = text.split(/\s+/);
  const word = first.replace(/[^a-z0-9]/g, '');
  if (word.length < 3 && !hadPrefix) return null;
  const complex = complexes.find((c) =>
    [c.name.toLowerCase(), ...c.aliases].some((a) => a === word || (word.length >= 3 && a.startsWith(word)))
  );
  return complex ? { complex, rest: more.join(' ') } : null;
};

const numbersIn = (s: string) => (s.match(/\d+/g) ?? []).map(Number);

/**
 * A search that is only a number ("57", "#57"). Numbers are searched only inside a chosen
 * complex, so outside one such a search finds nothing and asks for the complex first.
 */
export const isNumberOnly = (query: string) => /\d/.test(query) && /^[\s#\d·.,-]+$/.test(query);

/** Lowest unit number first, so the list reads 1 · 2, 3 · 4, …; buildings without units last. */
const orderIn = (complex: Complex, name: string) => {
  const target = matchPinTarget(complex.site, name);
  return target?.units[0] ?? Number.MAX_SAFE_INTEGER;
};

/**
 * Pins of the complex that match the rest of the search. A number matches a building when it is
 * one of its units exactly ("57" finds 57 · 58, not 157); if none match exactly, units starting
 * with it are shown ("11" finds 117 · 217 · 317). Words match building names (e.g. "rec").
 */
export const searchComplex = <P extends PinLike>(complex: Complex, pins: P[], rest: string): ComplexHit<P>[] => {
  const seen = new Set<string>();
  const inside = pins
    .filter((p) => {
      if (seen.has(p.id) || !pinInComplex(complex, p)) return false;
      seen.add(p.id);
      return true;
    })
    .sort((a, b) => orderIn(complex, a.name) - orderIn(complex, b.name));

  const query = rest.trim().toLowerCase();
  if (!query) return inside.map((pin) => ({ pin, unit: null, floor: null }));

  const wanted = numbersIn(query);
  if (wanted.length > 0) {
    const n = wanted[0];
    const hit = (pin: P, unit: number): ComplexHit<P> => {
      const units = matchPinTarget(complex.site, pin.name)?.units ?? numbersIn(pin.name);
      const floor = units.indexOf(unit) + 1;
      return { pin, unit, floor: floor > 0 ? floor : null };
    };
    const exact = inside.filter((p) => numbersIn(p.name).includes(n)).map((p) => hit(p, n));
    if (exact.length > 0) return exact;
    const prefix = String(n);
    return inside
      .map((p) => {
        const unit = numbersIn(p.name).find((u) => String(u).startsWith(prefix));
        return unit === undefined ? null : hit(p, unit);
      })
      .filter((h): h is ComplexHit<P> => h !== null);
  }

  const words = query.replace(/[^a-z ]/g, '').trim();
  return inside
    .filter((p) => p.name.toLowerCase().includes(words))
    .map((pin) => ({ pin, unit: null, floor: null }));
};
