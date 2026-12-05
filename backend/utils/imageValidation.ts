export type AllowedImageContentType = 'image/jpeg' | 'image/png' | 'image/webp';

export const ALLOWED_IMAGE_TYPES = new Set<AllowedImageContentType>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const detectImageFormat = (bytes: Uint8Array): AllowedImageContentType | null => {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return 'image/webp';
  }

  return null;
};

export const validateImageMagicBytes = (
  bytes: Uint8Array,
  expectedContentType: string
): { ok: true; detectedType: AllowedImageContentType } | { ok: false; detectedType: AllowedImageContentType | null; reason: string } => {
  const detectedType = detectImageFormat(bytes);
  if (!detectedType) {
    return { ok: false, detectedType: null, reason: 'Unrecognized or unsupported image magic bytes' };
  }
  if (detectedType !== expectedContentType) {
    return {
      ok: false,
      detectedType,
      reason: `Image bytes (${detectedType}) do not match declared contentType (${expectedContentType})`,
    };
  }
  return { ok: true, detectedType };
};
