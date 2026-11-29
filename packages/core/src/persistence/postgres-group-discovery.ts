import { Prisma } from '@prisma/client';

import { normalizeScopeIdentity, type ObservedGroup } from '../groups/observed-groups.js';
import type { RegistryClient } from './postgres-group-registry.js';

export interface GroupRegistrationOutcome {
  readonly discovered: readonly string[];
  readonly reEnabled: readonly string[];
}

function observedValues(groups: readonly ObservedGroup[], observedAt: Date): Prisma.Sql {
  return Prisma.join(
    groups.map(
      (group) =>
        Prisma.sql`(${group.id}::text, ${normalizeScopeIdentity(group.id)}::text, ${group.name ?? null}::text, ${observedAt}::timestamptz)`,
    ),
  );
}

/**
 * Registers the groups one observation states. New rows start `pending`, so the cycle
 * that discovered them does not retrieve them; a group stopped for an unknown-group
 * answer is re-enabled by the evidence, and an explicitly inactive group stays stopped.
 *
 * Group identity lives in `action_group`; only the scheduling state lives in
 * `scope_schedule`, whose id is derived from the group id.
 */
export async function registerObservedGroups(
  client: RegistryClient,
  groups: readonly ObservedGroup[],
  observedAt: Date,
): Promise<GroupRegistrationOutcome> {
  if (groups.length === 0) return { discovered: [], reEnabled: [] };
  const values = observedValues(groups, observedAt);

  const discovered = await client.$queryRaw<{ group_id: string }[]>(Prisma.sql`
    INSERT INTO "action_group" (
      "group_id", "display_name", "map_status", "first_observed_at", "last_observed_at"
    )
    SELECT "scope_id", "display_name", 'unlisted', "observed_at", "observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "display_name", "observed_at")
    ON CONFLICT DO NOTHING
    RETURNING "group_id"
  `);

  await client.$executeRaw(Prisma.sql`
    INSERT INTO "scope_schedule" (
      "schedule_id", "subject_kind", "group_id", "discovery_source", "retrieval_status",
      "first_observed_at", "last_observed_at"
    )
    SELECT 'group:' || incoming."scope_id", 'group', group_row."group_id", 'event_payload', 'pending',
           incoming."observed_at", incoming."observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "display_name", "observed_at")
    JOIN "action_group" AS group_row
      ON lower(btrim(group_row."group_id")) = incoming."scope_key"
    ON CONFLICT ("group_id") DO NOTHING
  `);

  const reEnabled = await client.$queryRaw<{ group_id: string }[]>(Prisma.sql`
    UPDATE "scope_schedule" AS schedule
    SET "retrieval_status" = 'active', "stopped_at" = NULL, "stopped_reason" = NULL
    WHERE schedule."subject_kind" = 'group'
      AND schedule."retrieval_status" = 'stopped_unknown'
      AND schedule."group_id" IN (
        SELECT group_row."group_id"
        FROM "action_group" AS group_row
        JOIN (VALUES ${values}) AS incoming("scope_id", "scope_key", "display_name", "observed_at")
          ON lower(btrim(group_row."group_id")) = incoming."scope_key"
      )
    RETURNING schedule."group_id"
  `);

  await client.$executeRaw(Prisma.sql`
    UPDATE "action_group" AS group_row
    SET "display_name" = COALESCE(incoming."display_name", group_row."display_name"),
        "last_observed_at" = incoming."observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "display_name", "observed_at")
    WHERE lower(btrim(group_row."group_id")) = incoming."scope_key"
  `);

  await client.$executeRaw(Prisma.sql`
    UPDATE "scope_schedule" AS schedule
    SET "last_observed_at" = incoming."observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "display_name", "observed_at")
    JOIN "action_group" AS group_row
      ON lower(btrim(group_row."group_id")) = incoming."scope_key"
    WHERE schedule."group_id" = group_row."group_id"
  `);

  return {
    discovered: discovered.map((row) => row.group_id),
    reEnabled: reEnabled.map((row) => row.group_id),
  };
}
