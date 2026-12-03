-- CreateTable
CREATE TABLE "DriverAccount" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriverAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DriverAccount_normalizedName_key" ON "DriverAccount"("normalizedName");

-- CreateIndex
CREATE INDEX "DriverAccount_updatedAt_idx" ON "DriverAccount"("updatedAt");

-- AlterTable
ALTER TABLE "DriverSession" ADD COLUMN "driverAccountId" TEXT,
ADD COLUMN "expiresAt" TIMESTAMP(3);

-- Backfill DriverAccount from existing DriverSession rows
INSERT INTO "DriverAccount" ("id", "name", "normalizedName", "createdAt", "updatedAt")
SELECT
    MIN("id"),
    MIN(TRIM(REGEXP_REPLACE("name", '\s+', ' ', 'g'))),
    LOWER(TRIM(REGEXP_REPLACE("name", '\s+', ' ', 'g'))),
    MIN("createdAt"),
    MAX("updatedAt")
FROM "DriverSession"
WHERE TRIM(REGEXP_REPLACE("name", '\s+', ' ', 'g')) <> ''
GROUP BY LOWER(TRIM(REGEXP_REPLACE("name", '\s+', ' ', 'g')))
ON CONFLICT ("normalizedName") DO NOTHING;

UPDATE "DriverSession" ds
SET "driverAccountId" = da."id"
FROM "DriverAccount" da
WHERE da."normalizedName" = LOWER(TRIM(REGEXP_REPLACE(ds."name", '\s+', ' ', 'g')))
  AND ds."driverAccountId" IS NULL;

-- CreateIndex
CREATE INDEX "DriverSession_driverAccountId_idx" ON "DriverSession"("driverAccountId");

-- CreateIndex
CREATE INDEX "DriverSession_expiresAt_idx" ON "DriverSession"("expiresAt");

-- AddForeignKey
ALTER TABLE "DriverSession" ADD CONSTRAINT "DriverSession_driverAccountId_fkey" FOREIGN KEY ("driverAccountId") REFERENCES "DriverAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "Pin_createdAt_idx" ON "Pin"("createdAt");

-- AlterTable
ALTER TABLE "LocationRequest" ADD COLUMN "driverAccountId" TEXT;

-- CreateIndex
CREATE INDEX "LocationRequest_status_createdAt_idx" ON "LocationRequest"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "LocationRequest" ADD CONSTRAINT "LocationRequest_driverAccountId_fkey" FOREIGN KEY ("driverAccountId") REFERENCES "DriverAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "ZipArea" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "centerLat" DOUBLE PRECISION NOT NULL,
    "centerLng" DOUBLE PRECISION NOT NULL,
    "south" DOUBLE PRECISION NOT NULL,
    "west" DOUBLE PRECISION NOT NULL,
    "north" DOUBLE PRECISION NOT NULL,
    "east" DOUBLE PRECISION NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "housesSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ZipArea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HouseAddress" (
    "id" TEXT NOT NULL,
    "zipId" TEXT NOT NULL,
    "housenumber" TEXT NOT NULL,
    "street" TEXT NOT NULL,
    "city" TEXT NOT NULL DEFAULT 'Woodland Hills',
    "address" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'seed',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HouseAddress_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HouseAddress_zipId_idx" ON "HouseAddress"("zipId");

-- CreateIndex
CREATE INDEX "HouseAddress_zipId_housenumber_idx" ON "HouseAddress"("zipId", "housenumber");

-- AddForeignKey
ALTER TABLE "HouseAddress" ADD CONSTRAINT "HouseAddress_zipId_fkey" FOREIGN KEY ("zipId") REFERENCES "ZipArea"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "GeocodeCache" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GeocodeCache_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE INDEX "GeocodeCache_expiresAt_idx" ON "GeocodeCache"("expiresAt");
