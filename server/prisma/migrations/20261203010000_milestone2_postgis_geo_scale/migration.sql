-- Milestone 2: Geographic scalability, configurable ZIP areas, coordinate indexes, and PostGIS spatial indexing

-- 1. Upgrade ZipArea into a configurable location/ZIP data model
ALTER TABLE "ZipArea"
  ADD COLUMN IF NOT EXISTS "zipCode" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "city" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "state" TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "country" TEXT NOT NULL DEFAULT 'US',
  ADD COLUMN IF NOT EXISTS "sortOrder" INTEGER NOT NULL DEFAULT 0;

UPDATE "ZipArea"
SET "zipCode" = "id"
WHERE "zipCode" = '';

UPDATE "ZipArea"
SET
  "city" = CASE WHEN "city" = '' THEN 'Woodland Hills' ELSE "city" END,
  "state" = CASE WHEN "state" = '' THEN 'CA' ELSE "state" END
WHERE "id" IN ('91364', '91365', '91367', '91371');

ALTER TABLE "HouseAddress"
  ALTER COLUMN "city" SET DEFAULT '';

-- 2. B-tree indexes for paginated coordinate fallback & ZIP ordering
CREATE INDEX IF NOT EXISTS "Pin_lat_lng_idx" ON "Pin"("latitude", "longitude");
CREATE INDEX IF NOT EXISTS "HouseAddress_lat_lng_idx" ON "HouseAddress"("latitude", "longitude");
CREATE INDEX IF NOT EXISTS "ZipArea_active_sortOrder_idx" ON "ZipArea"("active", "sortOrder");
CREATE INDEX IF NOT EXISTS "ZipArea_zipCode_idx" ON "ZipArea"("zipCode");

-- 3. PostGIS extension, spatial geometry columns, GIST indexes, and sync triggers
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
