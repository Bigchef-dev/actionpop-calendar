-- 0011 — split the overloaded ingestion scope, invert place ownership and complete
-- the French administrative reference. One transaction: any failed guard aborts it.

-- ============================================================================
-- 1. Three explicit concepts replacing the polymorphic ingestion_scope
-- ============================================================================

CREATE TABLE "action_group" (
    "group_id" TEXT NOT NULL,
    "display_name" TEXT,
    "map_status" TEXT NOT NULL DEFAULT 'unlisted',
    "scope_type" TEXT,
    "source_subtype" INTEGER,
    "certified" BOOLEAN,
    "source_link" TEXT,
    "source_filter" TEXT,
    "country_code" TEXT,
    "department_code" TEXT,
    "commune_id" TEXT,
    "commune_name" TEXT,
    "department_name" TEXT,
    "reference_version" TEXT,
    "geographic_status" TEXT,
    "geographic_diagnostics" JSONB,
    "enriched_at" TIMESTAMP(3),
    "first_observed_at" TIMESTAMP(3),
    "last_observed_at" TIMESTAMP(3),
    CONSTRAINT "action_group_pkey" PRIMARY KEY ("group_id")
);

CREATE TABLE "event_scope" (
    "event_scope_id" TEXT NOT NULL,
    "event_ends_at" TIMESTAMP(3),
    "first_observed_at" TIMESTAMP(3),
    "last_observed_at" TIMESTAMP(3),
    CONSTRAINT "event_scope_pkey" PRIMARY KEY ("event_scope_id")
);

CREATE TABLE "scope_schedule" (
    "schedule_id" TEXT NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "group_id" TEXT,
    "event_scope_id" TEXT,
    "map_key" TEXT,
    "discovery_source" TEXT NOT NULL DEFAULT 'directory',
    "retrieval_status" TEXT NOT NULL DEFAULT 'pending',
    "stopped_at" TIMESTAMP(3),
    "stopped_reason" TEXT,
    "first_observed_at" TIMESTAMP(3),
    "last_observed_at" TIMESTAMP(3),
    CONSTRAINT "scope_schedule_pkey" PRIMARY KEY ("schedule_id"),
    CONSTRAINT "scope_schedule_subject_kind_check" CHECK (
        ("subject_kind" = 'group' AND "group_id" IS NOT NULL AND "event_scope_id" IS NULL AND "map_key" IS NULL)
        OR ("subject_kind" = 'event' AND "event_scope_id" IS NOT NULL AND "group_id" IS NULL AND "map_key" IS NULL)
        OR ("subject_kind" = 'map' AND "map_key" IS NOT NULL AND "group_id" IS NULL AND "event_scope_id" IS NULL)
    )
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ingestion_scope" WHERE "scope_kind" NOT IN ('group', 'event', 'map')) THEN
        RAISE EXCEPTION 'undeclared_scope_kind: ingestion_scope contains a kind outside group/event/map';
    END IF;
END $$;

INSERT INTO "action_group" (
    "group_id", "display_name", "map_status", "scope_type", "source_subtype", "certified",
    "source_link", "source_filter", "country_code", "department_code", "commune_id",
    "commune_name", "department_name", "reference_version", "geographic_status",
    "geographic_diagnostics", "enriched_at", "first_observed_at", "last_observed_at"
)
SELECT
    "scope_id", "display_name", "map_status", "scope_type", "source_subtype", "certified",
    "source_link", "source_filter", "country_code", "department_code", "commune_id",
    "commune_name", "department_name", "reference_version", "geographic_status",
    "geographic_diagnostics", "enriched_at", "first_observed_at", "last_observed_at"
FROM "ingestion_scope"
WHERE "scope_kind" = 'group';

INSERT INTO "event_scope" ("event_scope_id", "event_ends_at", "first_observed_at", "last_observed_at")
SELECT "scope_id", "event_ends_at", "first_observed_at", "last_observed_at"
FROM "ingestion_scope"
WHERE "scope_kind" = 'event';

-- Schedule ids are derived from the subject, never from a stored key.
INSERT INTO "scope_schedule" (
    "schedule_id", "subject_kind", "group_id", "event_scope_id", "map_key",
    "discovery_source", "retrieval_status", "stopped_at", "stopped_reason",
    "first_observed_at", "last_observed_at"
)
SELECT 'group:' || "scope_id", 'group', "scope_id", NULL, NULL,
       "discovery_source", "retrieval_status", "stopped_at", "stopped_reason",
       "first_observed_at", "last_observed_at"
FROM "ingestion_scope" WHERE "scope_kind" = 'group'
UNION ALL
SELECT 'event:' || "scope_id", 'event', NULL, "scope_id", NULL,
       "discovery_source", "retrieval_status", "stopped_at", "stopped_reason",
       "first_observed_at", "last_observed_at"
FROM "ingestion_scope" WHERE "scope_kind" = 'event'
UNION ALL
SELECT 'map:map-discovery', 'map', NULL, NULL, 'map-discovery',
       "discovery_source", "retrieval_status", "stopped_at", "stopped_reason",
       "first_observed_at", "last_observed_at"
FROM "ingestion_scope" WHERE "scope_kind" = 'map'
ON CONFLICT ("schedule_id") DO NOTHING;

CREATE UNIQUE INDEX "action_group_normalized_group_id_key" ON "action_group" (lower(btrim("group_id")));
CREATE UNIQUE INDEX "event_scope_normalized_event_scope_id_key" ON "event_scope" (lower(btrim("event_scope_id")));
CREATE UNIQUE INDEX "scope_schedule_group_id_key" ON "scope_schedule" ("group_id");
CREATE UNIQUE INDEX "scope_schedule_event_scope_id_key" ON "scope_schedule" ("event_scope_id");
CREATE UNIQUE INDEX "scope_schedule_map_key_key" ON "scope_schedule" ("map_key");
CREATE INDEX "scope_schedule_retrieval_status_idx" ON "scope_schedule" ("retrieval_status");
CREATE INDEX "scope_schedule_subject_kind_retrieval_status_idx" ON "scope_schedule" ("subject_kind", "retrieval_status");

ALTER TABLE "scope_schedule"
    ADD CONSTRAINT "scope_schedule_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "action_group"("group_id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "scope_schedule_event_scope_id_fkey" FOREIGN KEY ("event_scope_id") REFERENCES "event_scope"("event_scope_id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "action_group_map_status_idx" ON "action_group" ("map_status");
CREATE INDEX "action_group_first_observed_at_idx" ON "action_group" ("first_observed_at");
CREATE INDEX "action_group_map_status_commune_id_idx" ON "action_group" ("map_status", "commune_id");
CREATE INDEX "action_group_map_status_department_code_idx" ON "action_group" ("map_status", "department_code");
CREATE INDEX "action_group_map_status_country_code_idx" ON "action_group" ("map_status", "country_code");
CREATE INDEX "event_scope_event_ends_at_idx" ON "event_scope" ("event_ends_at");

-- ============================================================================
-- 2. Event links reference a real group and a real schedule
-- ============================================================================

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "event_group_link" AS link
        LEFT JOIN "action_group" AS g ON g."group_id" = link."scope_id"
        WHERE g."group_id" IS NULL
    ) THEN
        RAISE EXCEPTION 'cross_kind_group_link: event_group_link.scope_id points at a non-group scope';
    END IF;
END $$;

ALTER TABLE "event_group_link" ADD COLUMN "group_id" TEXT;
ALTER TABLE "event_group_link" ADD COLUMN "observed_via_schedule_id" TEXT;
UPDATE "event_group_link" SET "group_id" = "scope_id";
UPDATE "event_group_link" AS link
SET "observed_via_schedule_id" = CASE scope."scope_kind"
    WHEN 'event' THEN 'event:' || scope."scope_id"
    ELSE 'group:' || scope."scope_id"
END
FROM "ingestion_scope" AS scope
WHERE scope."scope_id" = link."observed_via_scope_id";

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "event_group_link" WHERE "observed_via_schedule_id" IS NULL) THEN
        RAISE EXCEPTION 'invalid_observed_via: event_group_link.observed_via_scope_id points at an unknown scope';
    END IF;
END $$;

ALTER TABLE "event_group_link" DROP CONSTRAINT "event_group_link_pkey";
ALTER TABLE "event_group_link" DROP COLUMN "scope_id";
ALTER TABLE "event_group_link" DROP COLUMN "observed_via_scope_id";
ALTER TABLE "event_group_link" ADD CONSTRAINT "event_group_link_pkey" PRIMARY KEY ("event_id", "group_id", "observed_via_schedule_id");
ALTER TABLE "event_group_link"
    ADD CONSTRAINT "event_group_link_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "action_group"("group_id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "event_group_link_observed_via_schedule_id_fkey" FOREIGN KEY ("observed_via_schedule_id") REFERENCES "scope_schedule"("schedule_id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "event_group_link_group_id_idx" ON "event_group_link" ("group_id");

-- ============================================================================
-- 3. Observations, ledger, subscriptions and snapshots reference schedules/groups
-- ============================================================================

ALTER TABLE "event_observation" ADD COLUMN "via_schedule_id" TEXT;
UPDATE "event_observation" AS observation
SET "via_schedule_id" = CASE scope."scope_kind"
    WHEN 'event' THEN 'event:' || scope."scope_id"
    ELSE 'group:' || scope."scope_id"
END
FROM "ingestion_scope" AS scope
WHERE scope."scope_id" = observation."via_scope_id";

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "event_observation" WHERE "via_schedule_id" IS NULL) THEN
        RAISE EXCEPTION 'invalid_observed_via: event_observation.via_scope_id points at an unknown scope';
    END IF;
END $$;

ALTER TABLE "event_observation" DROP CONSTRAINT "event_observation_pkey";
ALTER TABLE "event_observation" DROP COLUMN "via_scope_id";
ALTER TABLE "event_observation" ADD CONSTRAINT "event_observation_pkey" PRIMARY KEY ("event_id", "via_schedule_id");
ALTER TABLE "event_observation"
    ADD CONSTRAINT "event_observation_via_schedule_id_fkey" FOREIGN KEY ("via_schedule_id") REFERENCES "scope_schedule"("schedule_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ingestion_ledger" ADD COLUMN "schedule_id" TEXT;
UPDATE "ingestion_ledger" AS ledger
SET "schedule_id" = CASE scope."scope_kind"
    WHEN 'event' THEN 'event:' || scope."scope_id"
    WHEN 'map' THEN 'map:map-discovery'
    ELSE 'group:' || scope."scope_id"
END
FROM "ingestion_scope" AS scope
WHERE scope."scope_id" = ledger."scope_id";

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM "ingestion_ledger" WHERE "schedule_id" IS NULL) THEN
        RAISE EXCEPTION 'invalid_observed_via: ingestion_ledger.scope_id points at an unknown scope';
    END IF;
END $$;

DROP INDEX IF EXISTS "ingestion_ledger_scope_id_period_token_key";
ALTER TABLE "ingestion_ledger" DROP COLUMN "scope_id";
ALTER TABLE "ingestion_ledger" ADD CONSTRAINT "ingestion_ledger_schedule_id_period_token_key" UNIQUE ("schedule_id", "period_token");
ALTER TABLE "ingestion_ledger"
    ADD CONSTRAINT "ingestion_ledger_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "scope_schedule"("schedule_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "subscription" ADD COLUMN "group_id" TEXT;
UPDATE "subscription" AS subscription SET "group_id" = subscription."scope_id";
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "subscription" AS subscription
        LEFT JOIN "action_group" AS g ON g."group_id" = subscription."group_id"
        WHERE g."group_id" IS NULL
    ) THEN
        RAISE EXCEPTION 'cross_kind_group_link: subscription.scope_id points at a non-group scope';
    END IF;
END $$;
DROP INDEX IF EXISTS "subscription_scope_id_idx";
ALTER TABLE "subscription" DROP COLUMN "scope_id";
ALTER TABLE "subscription" ADD CONSTRAINT "subscription_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "action_group"("group_id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "subscription_group_id_idx" ON "subscription" ("group_id");

ALTER TABLE "calendar_snapshot" ADD COLUMN "group_id" TEXT;
UPDATE "calendar_snapshot" AS snapshot SET "group_id" = snapshot."scope_id";
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "calendar_snapshot" AS snapshot
        LEFT JOIN "action_group" AS g ON g."group_id" = snapshot."group_id"
        WHERE g."group_id" IS NULL
    ) THEN
        RAISE EXCEPTION 'cross_kind_group_link: calendar_snapshot.scope_id points at a non-group scope';
    END IF;
END $$;
DROP INDEX IF EXISTS "calendar_snapshot_scope_id_status_revision_idx";
ALTER TABLE "calendar_snapshot" DROP COLUMN "scope_id";
ALTER TABLE "calendar_snapshot" ADD CONSTRAINT "calendar_snapshot_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "action_group"("group_id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "calendar_snapshot_group_id_status_revision_idx" ON "calendar_snapshot" ("group_id", "status", "revision");

-- ============================================================================
-- 4. Inverted place ownership and merged coordinates
-- ============================================================================

ALTER TABLE "location_record" ADD COLUMN "group_id" TEXT;
ALTER TABLE "location_record" ADD COLUMN "event_id" TEXT;
ALTER TABLE "location_record" ADD COLUMN "latitude" DECIMAL(10,7);
ALTER TABLE "location_record" ADD COLUMN "longitude" DECIMAL(10,7);

UPDATE "location_record" AS place
SET "group_id" = scope."scope_id"
FROM "ingestion_scope" AS scope
WHERE scope."location_id" = place."location_id" AND scope."scope_kind" = 'group';

UPDATE "location_record" AS place
SET "event_id" = event."source_event_id"
FROM "event_record" AS event
WHERE event."location_id" = place."location_id";

UPDATE "location_record" AS place
SET "latitude" = point."latitude", "longitude" = point."longitude"
FROM "geo_point" AS point
WHERE point."location_id" = place."location_id";

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "location_record" AS place
        LEFT JOIN "event_record" AS event ON event."location_id" = place."location_id"
        LEFT JOIN "ingestion_scope" AS scope ON scope."location_id" = place."location_id" AND scope."scope_kind" = 'group'
        WHERE event."source_event_id" IS NOT NULL AND scope."scope_id" IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'shared_place: one location_record is referenced by an event and a group';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "location_record"
        WHERE "group_id" IS NULL AND "event_id" IS NULL
    ) THEN
        RAISE EXCEPTION 'orphan_place: one location_record has no owner';
    END IF;
    IF EXISTS (
        SELECT 1 FROM "location_record"
        WHERE ("latitude" IS NULL) <> ("longitude" IS NULL)
           OR "latitude" < -90 OR "latitude" > 90
           OR "longitude" < -180 OR "longitude" > 180
    ) THEN
        RAISE EXCEPTION 'invalid_coordinates: a place has an incomplete or out-of-range coordinate pair';
    END IF;
END $$;

DROP TABLE "geo_point";

ALTER TABLE "location_record" DROP COLUMN "owner_type";
ALTER TABLE "ingestion_scope" DROP COLUMN "location_id";
ALTER TABLE "event_record" DROP COLUMN "location_id";

ALTER TABLE "location_record"
    ADD CONSTRAINT "location_record_group_id_key" UNIQUE ("group_id"),
    ADD CONSTRAINT "location_record_event_id_key" UNIQUE ("event_id"),
    ADD CONSTRAINT "location_record_one_owner_check" CHECK (
        ("group_id" IS NOT NULL AND "event_id" IS NULL)
        OR ("event_id" IS NOT NULL AND "group_id" IS NULL)
    ),
    ADD CONSTRAINT "location_record_coordinates_pair_check" CHECK (("latitude" IS NULL) = ("longitude" IS NULL)),
    ADD CONSTRAINT "location_record_coordinates_bounds_check" CHECK (
        ("latitude" IS NULL OR ("latitude" >= -90 AND "latitude" <= 90))
        AND ("longitude" IS NULL OR ("longitude" >= -180 AND "longitude" <= 180))
    ),
    ADD CONSTRAINT "location_record_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "action_group"("group_id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "location_record_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "event_record"("source_event_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- 5. Administrative reference: postal codes N:M, department, constituency
-- ============================================================================

CREATE TABLE "postal_code_reference" (
    "version_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    CONSTRAINT "postal_code_reference_pkey" PRIMARY KEY ("version_id", "code")
);

CREATE TABLE "commune_postal_code" (
    "version_id" TEXT NOT NULL,
    "commune_id" TEXT NOT NULL,
    "postal_code" TEXT NOT NULL,
    CONSTRAINT "commune_postal_code_pkey" PRIMARY KEY ("version_id", "commune_id", "postal_code")
);

INSERT INTO "postal_code_reference" ("version_id", "code")
SELECT DISTINCT "version_id", unnest("postal_codes")
FROM "commune_reference"
ON CONFLICT DO NOTHING;

INSERT INTO "commune_postal_code" ("version_id", "commune_id", "postal_code")
SELECT "version_id", "insee_code", unnest("postal_codes")
FROM "commune_reference"
ON CONFLICT DO NOTHING;

DROP INDEX IF EXISTS "commune_reference_postal_codes_idx";
ALTER TABLE "commune_reference" DROP COLUMN "postal_codes";

CREATE TABLE "constituency_reference" (
    "version_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "department_code" TEXT NOT NULL,
    CONSTRAINT "constituency_reference_pkey" PRIMARY KEY ("version_id", "code")
);

CREATE TABLE "event_constituency_link" (
    "event_id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "constituency_code" TEXT NOT NULL,
    CONSTRAINT "event_constituency_link_pkey" PRIMARY KEY ("event_id", "version_id")
);

ALTER TABLE "postal_code_reference"
    ADD CONSTRAINT "postal_code_reference_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "geographic_reference_version"("version") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "commune_postal_code"
    ADD CONSTRAINT "commune_postal_code_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "geographic_reference_version"("version") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "commune_postal_code_commune_id_fkey" FOREIGN KEY ("version_id", "commune_id") REFERENCES "commune_reference"("version_id", "insee_code") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "commune_postal_code_postal_code_fkey" FOREIGN KEY ("version_id", "postal_code") REFERENCES "postal_code_reference"("version_id", "code") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "commune_postal_code_version_id_commune_id_idx" ON "commune_postal_code" ("version_id", "commune_id");
CREATE INDEX "commune_postal_code_version_id_postal_code_idx" ON "commune_postal_code" ("version_id", "postal_code");

ALTER TABLE "epci_membership"
    ADD CONSTRAINT "epci_membership_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "geographic_reference_version"("version") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "constituency_reference"
    ADD CONSTRAINT "constituency_reference_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "geographic_reference_version"("version") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "constituency_reference_department_code_fkey" FOREIGN KEY ("version_id", "department_code") REFERENCES "department_reference"("version_id", "code") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "event_constituency_link"
    ADD CONSTRAINT "event_constituency_link_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "event_record"("source_event_id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "event_constituency_link_constituency_code_fkey" FOREIGN KEY ("version_id", "constituency_code") REFERENCES "constituency_reference"("version_id", "code") ON DELETE CASCADE ON UPDATE CASCADE;

-- ============================================================================
-- 6. Drop the legacy polymorphic table
-- ============================================================================

DROP TABLE "ingestion_scope";
