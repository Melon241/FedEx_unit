/**
 * Search by complex, then by building or unit number inside it:
 *   "burbank"            -> the Burbank complex; pick it, then
 *   "57"                 -> building 57 · 58 in it
 *   "burbank 57" and "complex: burbank 57" offer the complex with 57 ready to look up.
 * A number on its own is not searched until a complex is picked.
 * A pin belongs to a complex when its name matches one of the complex's buildings and it is
 * within 1 km of it (the same rule the 3D guide uses).
 *
 * In Avalon every building has its own street number and the same unit numbers, so:
 *   "20528 312" or "avalon 20528 312" -> unit 312 in 20528 (Building 11)
 *   "312" inside it                   -> every building that has a 312, to pick the street number
 * Its units come from the community plan (`planPins`), so no pins have to be made by hand.
 */
import {
  buildingIn,
  coordsFromLayout,
  floorOfUnit,
  matchPinTarget,
  pinInSite,
  unitNumbersIn,
  type Site,
} from './siteRoute.ts';

export type Complex = {
  id: string;
  name: string;
  /** Words that pick this complex in the search box, lower case */
  aliases: string[];
  site: Site;
  /** The complex's 3D model, built in Blender */
  modelUrl: string;
};

type PinLike = {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  address?: string | null;
  building?: string | null;
};

export type ComplexHit<P extends PinLike> = {
  pin: P;
  /** Unit typed by the driver, when it is one of this building's units */
  unit: number | null;
  /** Floor of that unit (lower number is floor 1) */
  floor: number | null;
};

const PLAN_PREFIX = 'plan:';
/** Pins made from the community plan. They are not on the server: no photo steps, no edits. */
export const isPlanPin = (id: string) => id.startsWith(PLAN_PREFIX);

/** One pin per building and per stack of units, for a complex whose buildings have street numbers. */
export const planPins = (complex: Complex) => {
  const { site } = complex;
  const street = (address: string) => `${address} ${site.address ?? ''}`.trim();
  const pin = (id: string, name: string, b: { id: string; address: string }, at: [number, number]) => ({
    id: `${PLAN_PREFIX}${complex.id}:${id}`,
    name,
    notes: null,
    address: street(b.address),
    building: `Building ${b.id}`,
    floor: null,
    ...coordsFromLayout(site, at),
    createdAt: '',
    updatedAt: '',
  });
  const middle = ([a, b, c, d]: readonly number[]): [number, number] => [(a + c) / 2, (b + d) / 2];
  return (site.buildings ?? []).flatMap((b) => [
    pin(`b${b.id}`, `Building ${b.id} · ${b.address}`, b, middle(b.rect)),
    ...site.stacks
      .filter((s) => s.building === b.id)
      .map((s) => pin(s.id, `${b.address} · ${s.label}`, b, middle(s.rect))),
  ]);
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
  // A street number of one of its buildings picks the complex too, and stays in the search
  const byAddress = complexes.find((c) => c.site.buildings?.some((b) => b.address === word));
  if (byAddress) return { complex: byAddress, rest: text };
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

/** Search in a complex whose buildings have street numbers. `pins` holds plan pins and saved pins. */
const searchBuildings = <P extends PinLike>(complex: Complex, pins: P[], rest: string): ComplexHit<P>[] => {
  const { site } = complex;
  // A pin saved by the admin (it may have photo steps) stands in for the plan's pin of that place
  const places = new Map<string, P>();
  for (const pin of pins) {
    if (!isPlanPin(pin.id) && !pinInComplex(complex, pin)) continue;
    const id = matchPinTarget(site, pin)?.id;
    if (!id) continue;
    const known = places.get(id);
    if (!known || (isPlanPin(known.id) && !isPlanPin(pin.id))) places.set(id, pin);
  }
  const buildings = site.buildings ?? [];
  const building = buildingIn(site, rest) ?? buildings.find((b) => b.id === rest.trim().replace(/^#/, '')) ?? null;
  const unit = unitNumbersIn(site, rest)[0] ?? null;
  const whole = (b: { id: string }): ComplexHit<P>[] => {
    const pin = places.get(`b${b.id}`);
    return pin ? [{ pin, unit: null, floor: null }] : [];
  };
  if (unit === null) {
    const typed = rest.match(/\d+/g) ?? [];
    if (building) {
      const units = site.stacks
        .filter((s) => s.building === building.id)
        .flatMap((s) => (places.has(s.id) ? [{ pin: places.get(s.id)!, unit: null, floor: null }] : []));
      return [...whole(building), ...units];
    }
    // Part of a street number so far ("2052"), or nothing yet: the buildings to pick from
    return buildings.filter((b) => typed.every((n) => b.address.startsWith(n))).flatMap(whole);
  }
  return site.stacks
    .filter((s) => s.units.includes(unit) && (!building || s.building === building.id))
    .flatMap((s) => {
      const pin = places.get(s.id);
      const target = pin ? matchPinTarget(site, pin) : null;
      return pin && target ? [{ pin, unit, floor: floorOfUnit(target, unit) }] : [];
    });
};

/**
 * Pins of the complex that match the rest of the search. A number matches a building when it is
 * one of its units exactly ("57" finds 57 · 58, not 157); if none match exactly, units starting
 * with it are shown ("11" finds 117 · 217 · 317). Words match building names (e.g. "rec").
 */
export const searchComplex = <P extends PinLike>(complex: Complex, pins: P[], rest: string): ComplexHit<P>[] => {
  if (complex.site.buildings) return searchBuildings(complex, pins, rest);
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
