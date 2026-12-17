/**
 * Units stacked in one pin name, such as "47 · 48" or "117 · 217 · 317", each with its floor.
 * The lower number is floor 1, the next floor 2, and so on, whatever order the name lists them in.
 * Returns an empty list for names that are not just unit numbers ("Suite 140", "Rec Room").
 */
export const unitFloors = (name: string): { unit: number; floor: number }[] => {
  if (!/\d/.test(name) || /[a-z]/i.test(name.replace(/\b(units?|apt|apartment)\b/gi, ''))) return [];
  const units = [...new Set((name.match(/\d+/g) ?? []).map(Number))].sort((a, b) => a - b);
  return units.map((unit, i) => ({ unit, floor: i + 1 }));
};
