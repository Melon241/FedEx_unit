const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export type BoundingBox = {
  south: number;
  west: number;
  north: number;
  east: number;
};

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

export const parseBboxParam = (
  value: unknown
): { ok: true; value: BoundingBox | undefined } | { ok: false } => {
  if (value === undefined || value === null || value === '') {
    return { ok: true, value: undefined };
  }
  if (typeof value !== 'string') return { ok: false };

  const parts = value.split(',').map((part) => parseDecimal(part));
  if (parts.length !== 4 || parts.some((n) => n === null)) {
    return { ok: false };
  }

  const [south, west, north, east] = parts as number[];
  if (
    south < -90 ||
    north > 90 ||
    west < -180 ||
    east > 180 ||
    south >= north ||
    west >= east
  ) {
    return { ok: false };
  }

  return { ok: true, value: { south, west, north, east } };
};

export const parsePaginationParams = (
  query: Record<string, unknown>,
  defaults: { defaultLimit: number; maxLimit: number }
):
  | { ok: true; limit: number; offset: number; cursor?: string }
  | { ok: false; error: string } => {
  let limit = defaults.defaultLimit;
  if (query.limit !== undefined && query.limit !== null && query.limit !== '') {
    const parsed = parseDecimal(query.limit);
    if (
      parsed === null ||
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > defaults.maxLimit
    ) {
      return {
        ok: false,
        error: `limit must be an integer between 1 and ${defaults.maxLimit}`,
      };
    }
    limit = parsed;
  }

  let offset = 0;
  if (query.offset !== undefined && query.offset !== null && query.offset !== '') {
    const parsed = parseDecimal(query.offset);
    if (parsed === null || !Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000) {
      return { ok: false, error: 'offset must be a non-negative integer' };
    }
    offset = parsed;
  }

  const cursorResult = readBoundedString(query.cursor, 200);
  if (!cursorResult.ok) {
    return { ok: false, error: 'Invalid cursor parameter' };
  }

  return {
    ok: true,
    limit,
    offset,
    ...(cursorResult.value ? { cursor: cursorResult.value } : {}),
  };
};
