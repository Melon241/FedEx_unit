import { Pool } from 'pg';

let pool: Pool | null = null;
let schemaInitialized = false;
let schemaInitPromise: Promise<void> | null = null;
let dbDisabled = false;
let warnedInvalidUrl = false;
let postgisEnabled = false;

const hasTemplateBrackets = (value: string): boolean => {
  const lower = value.trim().toLowerCase();
  return (
    lower.includes('your-') ||
    lower.includes('your_') ||
    lower.includes('<') ||
    lower.includes('>') ||
    lower.includes('[') ||
    lower.includes(']')
  );
};

const isPlaceholderHost = (value: string): boolean => {
  const lower = value.trim().toLowerCase();
  if (!lower) return true;
  if (lower === 'host' || lower === 'your_host' || lower === 'your-host' || lower === 'hostname') {
    return true;
  }
  return hasTemplateBrackets(lower);
};

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const getDatabaseUrl = (): string | null => {
  if (dbDisabled) return null;
  const value = process.env.DATABASE_URL?.trim();
  if (!value) return null;

  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      if (!warnedInvalidUrl) {
        warnedInvalidUrl = true;
        console.warn(JSON.stringify({ event: 'database_url_invalid_protocol' }));
      }
      return null;
    }
    if (
      isPlaceholderHost(parsed.hostname) ||
      (parsed.password !== '' && hasTemplateBrackets(safeDecode(parsed.password)))
    ) {
      if (!warnedInvalidUrl) {
        warnedInvalidUrl = true;
        console.warn(JSON.stringify({ event: 'database_url_placeholder_ignored' }));
      }
      return null;
    }
    return value;
  } catch {
    if (!warnedInvalidUrl) {
      warnedInvalidUrl = true;
      console.warn(JSON.stringify({ event: 'database_url_unparseable_ignored' }));
    }
    return null;
  }
};

export const isDatabaseConfigured = (): boolean => getDatabaseUrl() !== null;

export const isPostgisEnabled = (): boolean => postgisEnabled;

export const disableDatabaseFallback = async (reason: string): Promise<void> => {
  dbDisabled = true;
  postgisEnabled = false;
  schemaInitialized = false;
  schemaInitPromise = null;
  console.warn(JSON.stringify({ event: 'database_fallback_to_memory', reason }));
  if (pool) {
    const existing = pool;
    pool = null;
    await existing.end().catch(() => undefined);
  }
};

const resolveSslConfig = (connectionString: string) => {
  const lower = connectionString.toLowerCase();
  if (
    lower.includes('sslmode=disable') ||
    lower.includes('@localhost') ||
    lower.includes('@127.0.0.1')
  ) {
    return undefined;
  }
  const strict = process.env.PGSSL_REJECT_UNAUTHORIZED === 'true';
  return { rejectUnauthorized: strict };
};

export const getPool = (): Pool => {
  const url = getDatabaseUrl();
  if (!url) {
    throw new Error('DATABASE_URL is not configured');
  }
  if (!pool) {
    pool = new Pool({
      connectionString: url,
      ssl: resolveSslConfig(url),
      max: Number(process.env.PG_POOL_MAX ?? 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on('error', (err) => {
      console.warn(JSON.stringify({ event: 'pg_pool_error', message: err.message }));
    });
  }
  return pool;
};

export const ensureDatabaseSchema = async (): Promise<void> => {
  if (!isDatabaseConfigured()) return;
  if (schemaInitialized) return;
  if (schemaInitPromise) return schemaInitPromise;

  schemaInitPromise = (async () => {
    const db = getPool();
    await db.query(`
      CREATE TABLE IF NOT EXISTS "Admin" (
        "id" TEXT NOT NULL,
        "email" TEXT NOT NULL,
        "passwordHash" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Admin_pkey" PRIMARY KEY ("id")
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "Admin_email_key" ON "Admin"("email");

      CREATE TABLE IF NOT EXISTS "DriverAccount" (
        "id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "normalizedName" TEXT NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "DriverAccount_pkey" PRIMARY KEY ("id")
      );
      ALTER TABLE "DriverAccount" ADD COLUMN IF NOT EXISTS "pinHash" TEXT;
      ALTER TABLE "DriverAccount" ADD COLUMN IF NOT EXISTS "pinSealed" TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS "DriverAccount_normalizedName_key" ON "DriverAccount"("normalizedName");
      CREATE INDEX IF NOT EXISTS "DriverAccount_updatedAt_idx" ON "DriverAccount"("updatedAt");

      CREATE TABLE IF NOT EXISTS "DriverSession" (
        "id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "token" TEXT NOT NULL,
        "driverAccountId" TEXT,
        "expiresAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "DriverSession_pkey" PRIMARY KEY ("id")
      );
      ALTER TABLE "DriverSession" ADD COLUMN IF NOT EXISTS "driverAccountId" TEXT;
      ALTER TABLE "DriverSession" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);
      CREATE UNIQUE INDEX IF NOT EXISTS "DriverSession_token_key" ON "DriverSession"("token");
      CREATE INDEX IF NOT EXISTS "DriverSession_driverAccountId_idx" ON "DriverSession"("driverAccountId");
      CREATE INDEX IF NOT EXISTS "DriverSession_expiresAt_idx" ON "DriverSession"("expiresAt");

      CREATE TABLE IF NOT EXISTS "Pin" (
        "id" TEXT NOT NULL,
        "name" TEXT NOT NULL,
        "notes" TEXT,
        "address" TEXT,
        "latitude" DOUBLE PRECISION NOT NULL,
        "longitude" DOUBLE PRECISION NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Pin_pkey" PRIMARY KEY ("id")
      );
      ALTER TABLE "Pin" ADD COLUMN IF NOT EXISTS "building" TEXT;
      ALTER TABLE "Pin" ADD COLUMN IF NOT EXISTS "floor" TEXT;
      CREATE INDEX IF NOT EXISTS "Pin_createdAt_idx" ON "Pin"("createdAt");
      CREATE INDEX IF NOT EXISTS "Pin_lat_lng_idx" ON "Pin"("latitude", "longitude");

      CREATE TABLE IF NOT EXISTS "LocationRequest" (
        "id" TEXT NOT NULL,
        "type" TEXT NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "pinId" TEXT,
        "name" TEXT,
        "address" TEXT,
        "notes" TEXT,
        "latitude" DOUBLE PRECISION,
        "longitude" DOUBLE PRECISION,
        "requestedBy" TEXT NOT NULL,
        "driverAccountId" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "LocationRequest_pkey" PRIMARY KEY ("id")
      );
      ALTER TABLE "LocationRequest" ADD COLUMN IF NOT EXISTS "driverAccountId" TEXT;
      CREATE INDEX IF NOT EXISTS "LocationRequest_status_createdAt_idx" ON "LocationRequest"("status", "createdAt");

      CREATE TABLE IF NOT EXISTS "PinStep" (
        "id" TEXT NOT NULL,
        "pinId" TEXT NOT NULL,
        "stepKey" TEXT NOT NULL,
        "title" TEXT,
        "custom" BOOLEAN NOT NULL DEFAULT false,
        "position" INTEGER NOT NULL DEFAULT 0,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PinStep_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "PinStep_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "PinStep_pinId_stepKey_key" ON "PinStep"("pinId", "stepKey");
      CREATE INDEX IF NOT EXISTS "PinStep_pinId_position_idx" ON "PinStep"("pinId", "position");

      CREATE TABLE IF NOT EXISTS "StepPhoto" (
        "id" TEXT NOT NULL,
        "pinId" TEXT NOT NULL,
        "stepKey" TEXT NOT NULL,
        "objectKey" TEXT NOT NULL,
        "url" TEXT NOT NULL,
        "contentType" TEXT NOT NULL,
        "size" INTEGER NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "StepPhoto_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "StepPhoto_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "StepPhoto_objectKey_key" ON "StepPhoto"("objectKey");
      CREATE UNIQUE INDEX IF NOT EXISTS "StepPhoto_pinId_stepKey_key" ON "StepPhoto"("pinId", "stepKey");
      CREATE INDEX IF NOT EXISTS "StepPhoto_pinId_idx" ON "StepPhoto"("pinId");

      CREATE TABLE IF NOT EXISTS "StepProposal" (
        "id" TEXT NOT NULL,
        "pinId" TEXT NOT NULL,
        "stepKey" TEXT NOT NULL,
        "isNewStep" BOOLEAN NOT NULL DEFAULT false,
        "title" TEXT,
        "photoKey" TEXT,
        "photoContentType" TEXT,
        "photoSize" INTEGER,
        "driverAccountId" TEXT,
        "status" TEXT NOT NULL DEFAULT 'pending',
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "StepProposal_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "StepProposal_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS "StepProposal_status_createdAt_idx" ON "StepProposal"("status", "createdAt");
      CREATE INDEX IF NOT EXISTS "StepProposal_pinId_stepKey_idx" ON "StepProposal"("pinId", "stepKey");
      CREATE UNIQUE INDEX IF NOT EXISTS "StepProposal_photoKey_key" ON "StepProposal"("photoKey") WHERE "photoKey" IS NOT NULL;

      CREATE TABLE IF NOT EXISTS "GuideRun" (
        "id" TEXT NOT NULL,
        "driverAccountId" TEXT NOT NULL,
        "pinId" TEXT,
        "pinName" TEXT NOT NULL,
        "startedAt" TIMESTAMP(3) NOT NULL,
        "endedAt" TIMESTAMP(3) NOT NULL,
        "endReason" TEXT NOT NULL,
        "fixes" JSONB NOT NULL DEFAULT '[]',
        "events" JSONB NOT NULL DEFAULT '[]',
        "device" TEXT,
        "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "GuideRun_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "GuideRun_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "Pin"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS "GuideRun_driver_startedAt_idx" ON "GuideRun"("driverAccountId", "startedAt");
      CREATE INDEX IF NOT EXISTS "GuideRun_pinId_idx" ON "GuideRun"("pinId");

      CREATE TABLE IF NOT EXISTS "GuideRunMotion" (
        "runId" TEXT NOT NULL,
        "data" BYTEA NOT NULL,
        "sampleCount" INTEGER NOT NULL,
        "headingApi" TEXT,
        "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "GuideRunMotion_pkey" PRIMARY KEY ("runId"),
        CONSTRAINT "GuideRunMotion_runId_fkey" FOREIGN KEY ("runId") REFERENCES "GuideRun"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE TABLE IF NOT EXISTS "BuildingPlan" (
        "id" TEXT NOT NULL,
        "building" TEXT NOT NULL,
        "buildingKey" TEXT NOT NULL,
        "contentType" TEXT NOT NULL,
        "data" BYTEA NOT NULL,
        "width" INTEGER NOT NULL,
        "height" INTEGER NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "BuildingPlan_pkey" PRIMARY KEY ("id")
      );
      CREATE UNIQUE INDEX IF NOT EXISTS "BuildingPlan_buildingKey_key" ON "BuildingPlan"("buildingKey");

      CREATE TABLE IF NOT EXISTS "PinPlanMark" (
        "pinId" TEXT NOT NULL,
        "x" DOUBLE PRECISION NOT NULL,
        "y" DOUBLE PRECISION NOT NULL,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "PinPlanMark_pkey" PRIMARY KEY ("pinId"),
        CONSTRAINT "PinPlanMark_pinId_fkey" FOREIGN KEY ("pinId") REFERENCES "Pin"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );

      CREATE TABLE IF NOT EXISTS "ZipArea" (
        "id" TEXT NOT NULL,
        "zipCode" TEXT NOT NULL DEFAULT '',
        "name" TEXT NOT NULL,
        "city" TEXT NOT NULL DEFAULT '',
        "state" TEXT NOT NULL DEFAULT '',
        "country" TEXT NOT NULL DEFAULT 'US',
        "centerLat" DOUBLE PRECISION NOT NULL,
        "centerLng" DOUBLE PRECISION NOT NULL,
        "south" DOUBLE PRECISION NOT NULL,
        "west" DOUBLE PRECISION NOT NULL,
        "north" DOUBLE PRECISION NOT NULL,
        "east" DOUBLE PRECISION NOT NULL,
        "active" BOOLEAN NOT NULL DEFAULT true,
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "housesSyncedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "ZipArea_pkey" PRIMARY KEY ("id")
      );
      ALTER TABLE "ZipArea" ADD COLUMN IF NOT EXISTS "zipCode" TEXT NOT NULL DEFAULT '';
      ALTER TABLE "ZipArea" ADD COLUMN IF NOT EXISTS "city" TEXT NOT NULL DEFAULT '';
      ALTER TABLE "ZipArea" ADD COLUMN IF NOT EXISTS "state" TEXT NOT NULL DEFAULT '';
      ALTER TABLE "ZipArea" ADD COLUMN IF NOT EXISTS "country" TEXT NOT NULL DEFAULT 'US';
      ALTER TABLE "ZipArea" ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS "ZipArea_active_sortOrder_idx" ON "ZipArea"("active", "sortOrder");
      CREATE INDEX IF NOT EXISTS "ZipArea_zipCode_idx" ON "ZipArea"("zipCode");

      CREATE TABLE IF NOT EXISTS "HouseAddress" (
        "id" TEXT NOT NULL,
        "zipId" TEXT NOT NULL,
        "housenumber" TEXT NOT NULL,
        "street" TEXT NOT NULL,
        "city" TEXT NOT NULL DEFAULT '',
        "address" TEXT NOT NULL,
        "latitude" DOUBLE PRECISION NOT NULL,
        "longitude" DOUBLE PRECISION NOT NULL,
        "source" TEXT NOT NULL DEFAULT 'seed',
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "HouseAddress_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "HouseAddress_zipId_fkey" FOREIGN KEY ("zipId") REFERENCES "ZipArea"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS "HouseAddress_zipId_idx" ON "HouseAddress"("zipId");
      CREATE INDEX IF NOT EXISTS "HouseAddress_zipId_housenumber_idx" ON "HouseAddress"("zipId", "housenumber");
      CREATE INDEX IF NOT EXISTS "HouseAddress_lat_lng_idx" ON "HouseAddress"("latitude", "longitude");

      CREATE TABLE IF NOT EXISTS "GeocodeCache" (
        "key" TEXT NOT NULL,
        "value" JSONB NOT NULL,
        "expiresAt" TIMESTAMP(3) NOT NULL,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "GeocodeCache_pkey" PRIMARY KEY ("key")
      );
      CREATE INDEX IF NOT EXISTS "GeocodeCache_expiresAt_idx" ON "GeocodeCache"("expiresAt");
    `);

    try {
      await db.query(`
        DO $$
        BEGIN
          CREATE EXTENSION IF NOT EXISTS postgis;
        EXCEPTION
          WHEN OTHERS THEN
            NULL;
        END
        $$;

        DO $$
        BEGIN
          IF to_regtype('geometry') IS NOT NULL THEN
            ALTER TABLE "Pin" ADD COLUMN IF NOT EXISTS "geom" geometry(Point, 4326);
            ALTER TABLE "HouseAddress" ADD COLUMN IF NOT EXISTS "geom" geometry(Point, 4326);
            ALTER TABLE "ZipArea" ADD COLUMN IF NOT EXISTS "geom" geometry(Polygon, 4326);

            UPDATE "Pin"
            SET "geom" = ST_SetSRID(ST_MakePoint("longitude", "latitude"), 4326)
            WHERE "geom" IS NULL;

            UPDATE "HouseAddress"
            SET "geom" = ST_SetSRID(ST_MakePoint("longitude", "latitude"), 4326)
            WHERE "geom" IS NULL;

            UPDATE "ZipArea"
            SET "geom" = ST_MakeEnvelope("west", "south", "east", "north", 4326)
            WHERE "geom" IS NULL;

            CREATE INDEX IF NOT EXISTS "Pin_geom_gix" ON "Pin" USING GIST ("geom");
            CREATE INDEX IF NOT EXISTS "HouseAddress_geom_gix" ON "HouseAddress" USING GIST ("geom");
            CREATE INDEX IF NOT EXISTS "ZipArea_geom_gix" ON "ZipArea" USING GIST ("geom");

            CREATE OR REPLACE FUNCTION "sync_point_geom"()
            RETURNS trigger AS $fn$
            BEGIN
              NEW."geom" := ST_SetSRID(ST_MakePoint(NEW."longitude", NEW."latitude"), 4326);
              RETURN NEW;
            END;
            $fn$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS "pin_sync_geom_tg" ON "Pin";
            CREATE TRIGGER "pin_sync_geom_tg"
              BEFORE INSERT OR UPDATE OF "latitude", "longitude" ON "Pin"
              FOR EACH ROW EXECUTE FUNCTION "sync_point_geom"();

            DROP TRIGGER IF EXISTS "house_address_sync_geom_tg" ON "HouseAddress";
            CREATE TRIGGER "house_address_sync_geom_tg"
              BEFORE INSERT OR UPDATE OF "latitude", "longitude" ON "HouseAddress"
              FOR EACH ROW EXECUTE FUNCTION "sync_point_geom"();

            CREATE OR REPLACE FUNCTION "sync_zip_area_geom"()
            RETURNS trigger AS $fn$
            BEGIN
              NEW."geom" := ST_MakeEnvelope(NEW."west", NEW."south", NEW."east", NEW."north", 4326);
              RETURN NEW;
            END;
            $fn$ LANGUAGE plpgsql;

            DROP TRIGGER IF EXISTS "zip_area_sync_geom_tg" ON "ZipArea";
            CREATE TRIGGER "zip_area_sync_geom_tg"
              BEFORE INSERT OR UPDATE OF "south", "west", "north", "east" ON "ZipArea"
              FOR EACH ROW EXECUTE FUNCTION "sync_zip_area_geom"();
          END IF;
        END
        $$;
      `);
      const pgisCheck = await db.query<{ available: boolean }>(
        `SELECT to_regtype('geometry') IS NOT NULL AS available`
      );
      postgisEnabled = Boolean(pgisCheck.rows[0]?.available);
    } catch {
      postgisEnabled = false;
    }

    schemaInitialized = true;
  })().finally(() => {
    schemaInitPromise = null;
  });

  return schemaInitPromise;
};

export const checkDatabaseHealth = async (): Promise<boolean> => {
  if (!isDatabaseConfigured()) return false;
  try {
    await getPool().query('SELECT 1');
    return true;
  } catch {
    return false;
  }
};

export const closeDatabase = async (): Promise<void> => {
  if (!pool) return;
  await pool.end();
  pool = null;
  schemaInitialized = false;
};
