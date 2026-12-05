import { randomUUID } from 'crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const UPLOAD_EXPIRES_IN_SECONDS = 300;

type R2Config = {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export type UploadedObjectInspection = {
  exists: boolean;
  contentLength?: number;
  contentType?: string;
  headerBytes?: Uint8Array;
};

let client: S3Client | undefined;

const readConfig = (): R2Config | null => {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;

  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;

  return {
    endpoint: process.env.R2_ENDPOINT || `https://${accountId}.r2.cloudflarestorage.com`,
    bucket,
    accessKeyId,
    secretAccessKey,
  };
};

export const isR2Configured = (): boolean => readConfig() !== null;

export const isR2PhotoServingConfigured = (): boolean =>
  isR2Configured() && Boolean(process.env.R2_PUBLIC_BASE_URL?.trim());

const getClient = (): S3Client => {
  const config = readConfig();
  if (!config) throw new Error('Cloudflare R2 is not configured');

  if (!client) {
    client = new S3Client({
      region: 'auto',
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  return client;
};

export const buildPhotoKey = (pinId: string, stepKey: string, extension: string): string =>
  `pins/${pinId}/${stepKey}-${randomUUID()}.${extension}`;

export const getPublicPhotoUrl = (key: string): string => {
  const base = process.env.R2_PUBLIC_BASE_URL?.replace(/\/+$/, '');
  if (!base) throw new Error('R2_PUBLIC_BASE_URL is not configured');
  return `${base}/${key}`;
};

export const createPresignedUploadUrl = async (
  key: string,
  contentType: string,
  contentLength: number
): Promise<string> => {
  const config = readConfig();
  if (!config) throw new Error('Cloudflare R2 is not configured');

  return getSignedUrl(
    getClient(),
    new PutObjectCommand({
      Bucket: config.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: contentLength,
    }),
    { expiresIn: UPLOAD_EXPIRES_IN_SECONDS }
  );
};

export const objectExists = async (key: string): Promise<boolean> => {
  const config = readConfig();
  if (!config) throw new Error('Cloudflare R2 is not configured');

  try {
    await getClient().send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
    return true;
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404) return false;
    throw error;
  }
};

export const inspectUploadedObject = async (key: string): Promise<UploadedObjectInspection> => {
  const config = readConfig();
  if (!config) throw new Error('Cloudflare R2 is not configured');

  try {
    const head = await getClient().send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
    const rangeRes = await getClient().send(
      new GetObjectCommand({ Bucket: config.bucket, Key: key, Range: 'bytes=0-15' })
    );
    const headerBytes = rangeRes.Body ? await rangeRes.Body.transformToByteArray() : new Uint8Array(0);
    return {
      exists: true,
      contentLength: typeof head.ContentLength === 'number' ? head.ContentLength : undefined,
      contentType: head.ContentType,
      headerBytes,
    };
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    const name = (error as { name?: string }).name;
    if (status === 404 || name === 'NotFound' || name === 'NoSuchKey') {
      return { exists: false };
    }
    throw error;
  }
};

export const deleteObject = async (key: string): Promise<void> => {
  const config = readConfig();
  if (!config) throw new Error('Cloudflare R2 is not configured');

  await getClient().send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
};

export const closeR2 = (): void => {
  client?.destroy();
  client = undefined;
};

export const UPLOAD_EXPIRES_IN = UPLOAD_EXPIRES_IN_SECONDS;
