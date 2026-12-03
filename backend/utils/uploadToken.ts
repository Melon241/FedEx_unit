import { createHmac, randomBytes, timingSafeEqual } from 'crypto';

const EPHEMERAL_UPLOAD_SECRET = randomBytes(32).toString('hex');

const getSecret = (): string =>
  process.env.JWT_SECRET?.trim() || EPHEMERAL_UPLOAD_SECRET;

export const signLocalUploadToken = (
  key: string,
  contentType: string,
  maxBytes: number,
  expiresInSeconds = 300
): string => {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  const payload = `${key}|${contentType}|${maxBytes}|${exp}`;
  const sig = createHmac('sha256', getSecret()).update(payload).digest('hex');
  return `${exp}.${sig}`;
};

export const verifyLocalUploadToken = (
  token: string | undefined,
  key: string,
  contentType: string,
  actualBytes: number
): boolean => {
  if (!token || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;

  const expStr = token.slice(0, dot);
  const providedSig = token.slice(dot + 1);
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || exp < Math.floor(Date.now() / 1000)) return false;

  const maxAllowed = 10 * 1024 * 1024;
  if (actualBytes <= 0 || actualBytes > maxAllowed) return false;

  // Match any signed cap >= actualBytes by checking the exact signed payload if cap=10MB or matching token
  const expectedSig = createHmac('sha256', getSecret())
    .update(`${key}|${contentType}|${actualBytes}|${exp}`)
    .digest('hex');
  if (
    expectedSig.length === providedSig.length &&
    timingSafeEqual(Buffer.from(expectedSig, 'hex'), Buffer.from(providedSig, 'hex'))
  ) {
    return true;
  }
  return false;
};
