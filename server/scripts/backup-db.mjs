#!/usr/bin/env node
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const execFileAsync = promisify(execFile);

const loadEnvFile = (filePath) => {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
};

loadEnvFile(path.resolve(process.cwd(), '.env'));
loadEnvFile(path.resolve(process.cwd(), '..', '.env'));

const TABLES = [
  'Admin',
  'DriverAccount',
  'DriverSession',
  'Pin',
  'LocationRequest',
  'PinStep',
  'StepPhoto',
  'ZipArea',
  'HouseAddress',
  'GeocodeCache',
];

const hasPgDump = () => {
  try {
    execFileSync('pg_dump', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

const readRetentionDays = () => {
  const parsed = Number(process.env.BACKUP_RETENTION_DAYS ?? '30');
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 30;
};

const pruneLocalBackups = (dir, retentionDays) => {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let removed = 0;
  for (const entry of fs.readdirSync(dir)) {
    if (!entry.startsWith('db-')) continue;
    const fullPath = path.join(dir, entry);
    const stat = fs.statSync(fullPath);
    if (stat.isFile() && stat.mtimeMs < cutoff) {
      fs.unlinkSync(fullPath);
      removed += 1;
    }
  }
  return removed;
};

const dumpWithPg = async (databaseUrl) => {
  const { default: pg } = await import('pg');
  const { Pool } = pg;
  let useSsl = false;
  try {
    const parsed = new URL(databaseUrl);
    const host = parsed.hostname.toLowerCase();
    useSsl =
      parsed.searchParams.get('sslmode') !== 'disable' &&
      host !== 'localhost' &&
      host !== '127.0.0.1' &&
      host !== '::1';
  } catch {
    useSsl = false;
  }

  const rejectUnauthorized =
    (process.env.PGSSL_REJECT_UNAUTHORIZED ?? 'false').toLowerCase() === 'true';

  const pool = new Pool({
    connectionString: databaseUrl,
    ...(useSsl ? { ssl: { rejectUnauthorized } } : {}),
  });

  try {
    const tables = {};
    for (const table of TABLES) {
      const result = await pool.query(`SELECT * FROM "${table}"`);
      tables[table] = result.rows;
    }
    return tables;
  } finally {
    await pool.end();
  }
};

const dumpWithPrisma = async () => {
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  try {
    const [
      Admin,
      DriverAccount,
      DriverSession,
      Pin,
      LocationRequest,
      PinStep,
      StepPhoto,
      ZipArea,
      HouseAddress,
      GeocodeCache,
    ] = await Promise.all([
      prisma.admin.findMany(),
      prisma.driverAccount.findMany(),
      prisma.driverSession.findMany(),
      prisma.pin.findMany(),
      prisma.locationRequest.findMany(),
      prisma.pinStep.findMany(),
      prisma.stepPhoto.findMany(),
      prisma.zipArea.findMany(),
      prisma.houseAddress.findMany(),
      prisma.geocodeCache.findMany(),
    ]);

    return {
      Admin,
      DriverAccount,
      DriverSession,
      Pin,
      LocationRequest,
      PinStep,
      StepPhoto,
      ZipArea,
      HouseAddress,
      GeocodeCache,
    };
  } finally {
    await prisma.$disconnect();
  }
};

const dumpLogicalSnapshot = async (databaseUrl) => {
  try {
    return await dumpWithPg(databaseUrl);
  } catch {
    return await dumpWithPrisma();
  }
};

const uploadAndPruneR2 = async (fileName, body, contentType, retentionDays) => {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.R2_BUCKET?.trim();

  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    return { r2Uploaded: false, r2Pruned: 0, objectKey: null };
  }

  const {
    DeleteObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
  } = await import('@aws-sdk/client-s3');

  const prefix = (process.env.R2_BACKUP_PREFIX?.trim() || 'backups').replace(/\/+$/, '');
  const endpoint = process.env.R2_ENDPOINT?.trim() || `https://${accountId}.r2.cloudflarestorage.com`;
  const objectKey = `${prefix}/${fileName}`;

  const client = new S3Client({
    region: 'auto',
    endpoint,
    credentials: { accessKeyId, secretAccessKey },
  });

  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: body,
        ContentType: contentType,
      })
    );

    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const listed = await client.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: `${prefix}/`,
      })
    );

    let r2Pruned = 0;
    for (const item of listed.Contents ?? []) {
      if (!item.Key || !item.LastModified) continue;
      if (item.LastModified.getTime() < cutoff) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: item.Key }));
        r2Pruned += 1;
      }
    }

    return { r2Uploaded: true, r2Pruned, objectKey };
  } finally {
    client.destroy();
  }
};

const buildPgEnv = (databaseUrl) => {
  try {
    const parsed = new URL(databaseUrl);
    const sslmode = parsed.searchParams.get('sslmode');
    return {
      ...process.env,
      PGHOST: parsed.hostname,
      PGPORT: parsed.port || '5432',
      PGUSER: decodeURIComponent(parsed.username),
      PGPASSWORD: decodeURIComponent(parsed.password),
      PGDATABASE: parsed.pathname.replace(/^\//, ''),
      ...(sslmode ? { PGSSLMODE: sslmode } : { PGSSLMODE: 'require' }),
    };
  } catch {
    return null;
  }
};

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error('DATABASE_URL is required to run a database backup.');
    process.exit(1);
  }

  const forceJson = process.argv.includes('--json');
  const retentionDays = readRetentionDays();
  const backupDir = path.resolve(process.cwd(), process.env.BACKUP_DIR || 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let fileName;
  let outPath;
  let format;
  let contentType;

  if (!forceJson && hasPgDump()) {
    format = 'pg_dump_custom';
    contentType = 'application/octet-stream';
    fileName = `db-${stamp}.dump`;
    outPath = path.join(backupDir, fileName);

    const pgEnv = buildPgEnv(databaseUrl);
    if (pgEnv) {
      await execFileAsync(
        'pg_dump',
        ['--format=custom', '--no-owner', '--no-acl', `--file=${outPath}`],
        { env: pgEnv }
      );
    } else {
      await execFileAsync('pg_dump', [
        '--format=custom',
        '--no-owner',
        '--no-acl',
        `--file=${outPath}`,
        databaseUrl,
      ]);
    }
  } else {
    format = 'json_gzip';
    contentType = 'application/gzip';
    fileName = `db-${stamp}.json.gz`;
    outPath = path.join(backupDir, fileName);

    const tables = await dumpLogicalSnapshot(databaseUrl);
    const payload = JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      tables,
    });
    const gz = zlib.gzipSync(Buffer.from(payload, 'utf8'), { level: 9 });
    fs.writeFileSync(outPath, gz);
  }

  const body = fs.readFileSync(outPath);
  const localPruned = pruneLocalBackups(backupDir, retentionDays);
  const r2Result = await uploadAndPruneR2(fileName, body, contentType, retentionDays);

  console.log(
    JSON.stringify({
      event: 'db_backup_complete',
      format,
      fileName,
      bytes: body.byteLength,
      retentionDays,
      localPruned,
      ...r2Result,
    })
  );
}

main().catch((err) => {
  const rawMessage = err instanceof Error ? err.message : 'Unknown error';
  const safeMessage = rawMessage.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_URL]');
  console.error(
    JSON.stringify({
      event: 'db_backup_failed',
      message: safeMessage,
    })
  );
  process.exit(1);
});
