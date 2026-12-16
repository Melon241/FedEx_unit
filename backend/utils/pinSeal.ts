import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/**
 * Driver PINs are kept twice: a bcrypt hash to check sign-ins, and this sealed copy so an admin
 * can look the PIN up again. The copy is encrypted with a key derived from JWT_SECRET, so a
 * database dump alone does not reveal PINs. Changing JWT_SECRET hides them until reissued.
 */
const EPHEMERAL_SECRET = randomBytes(32).toString('hex');

const key = () =>
  createHash('sha256')
    .update(`driver-pin-seal:${process.env.JWT_SECRET?.trim() || EPHEMERAL_SECRET}`)
    .digest();

export const sealPin = (pin: string): string => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(pin, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv, tag, data].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
};

/** The PIN, or null when there is none or it cannot be opened with the current key. */
export const openPin = (sealed: string | null | undefined): string | null => {
  if (!sealed) return null;
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
};
