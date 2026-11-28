const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export const parseDecimal = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (!DECIMAL_PATTERN.test(trimmed)) return null;

  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

export type BoundedString =
  | { ok: true; value: string | null }
  | { ok: false; value: null };

export const readBoundedString = (value: unknown, maxLength: number): BoundedString => {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, value: null };

  const trimmed = value.trim();
  if (trimmed.length > maxLength) return { ok: false, value: null };

  return { ok: true, value: trimmed || null };
};
