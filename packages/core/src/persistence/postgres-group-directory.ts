import { Prisma } from '@prisma/client';

import { normalizeScopeIdentity } from '../groups/observed-groups.js';
import { nextGroupStatus } from '../groups/group-status.js';

export interface DirectoryEntry {
  readonly id: string;
  readonly name: string;
  readonly isActive: boolean;
  /** ISO 3166-1 alpha-2 code stated by the catalogue, never deduced from coordinates. */
  readonly country?: string;
}

export type DirectoryClient = Prisma.TransactionClient;

/**
 * Applies a complete map directory to the group registry. The caller validates the
 * whole response first: an incomplete directory must change nothing.
 *
 * Published identity goes to `action_group`, scheduling state to `scope_schedule`.
 */
export async function synchronizeGroupDirectory(
  client: DirectoryClient,
  entries: readonly DirectoryEntry[],
  stoppedAt: Date = new Date(),
): Promise<void> {
  if (entries.length > 0) {
    const values = Prisma.join(
      entries.map((entry) => {
        const status = nextGroupStatus(
          { mapStatus: 'unlisted', retrievalStatus: 'pending' },
          {
            type: 'directory',
            isActive: entry.isActive,
          },
        );
        const stopped = status.retrievalStatus === 'stopped_inactive';
        return Prisma.sql`(
          ${entry.id}::text,
          ${normalizeScopeIdentity(entry.id)}::text,
          ${entry.name}::text,
          ${status.mapStatus}::text,
          ${status.retrievalStatus}::text,
          ${stopped ? stoppedAt : null}::timestamptz,
          ${stopped ? 'map_inactive' : null}::text,
          ${entry.country ?? null}::text
        )`;
      }),
    );

    await client.$executeRaw(Prisma.sql`
      INSERT INTO "action_group" ("group_id", "display_name", "map_status", "country_code")
      SELECT "scope_id", "display_name", "map_status", "country_code"
      FROM (VALUES ${values}) AS incoming(
        "scope_id", "scope_key", "display_name", "map_status", "retrieval_status",
        "stopped_at", "stopped_reason", "country_code"
      )
      ON CONFLICT DO NOTHING
    `);

    // Certification is not written here: the group detail resource is its only source of truth,
    // and the catalogue field does not reflect it.
    await client.$executeRaw(Prisma.sql`
      UPDATE "action_group" AS group_row
      SET "display_name" = incoming."display_name",
          "country_code" = incoming."country_code",
          "map_status" = incoming."map_status"
      FROM (VALUES ${values}) AS incoming(
        "scope_id", "scope_key", "display_name", "map_status", "retrieval_status",
        "stopped_at", "stopped_reason", "country_code"
      )
      WHERE lower(btrim(group_row."group_id")) = incoming."scope_key"
    `);

    await client.$executeRaw(Prisma.sql`
      INSERT INTO "scope_schedule" (
        "schedule_id", "subject_kind", "group_id", "discovery_source", "retrieval_status",
        "stopped_at", "stopped_reason"
      )
      SELECT 'group:' || group_row."group_id", 'group', group_row."group_id", 'directory',
             incoming."retrieval_status", incoming."stopped_at", incoming."stopped_reason"
      FROM (VALUES ${values}) AS incoming(
        "scope_id", "scope_key", "display_name", "map_status", "retrieval_status",
        "stopped_at", "stopped_reason", "country_code"
      )
      JOIN "action_group" AS group_row ON lower(btrim(group_row."group_id")) = incoming."scope_key"
      ON CONFLICT ("group_id") DO UPDATE SET
        "retrieval_status" = EXCLUDED."retrieval_status",
        "stopped_at" = CASE
          WHEN EXCLUDED."retrieval_status" = 'active' THEN NULL
          ELSE COALESCE("scope_schedule"."stopped_at", EXCLUDED."stopped_at")
        END,
        "stopped_reason" = CASE
          WHEN EXCLUDED."retrieval_status" = 'active' THEN NULL
          ELSE EXCLUDED."stopped_reason"
        END
    `);
  }

  const keys = entries.map((entry) => normalizeScopeIdentity(entry.id));
  const absentClause =
    keys.length === 0
      ? Prisma.empty
      : Prisma.sql`AND lower(btrim("group_id")) NOT IN (${Prisma.join(keys)})`;

  await client.$executeRaw(Prisma.sql`
    UPDATE "action_group" SET "map_status" = 'removed'
    WHERE "map_status" IN ('listed', 'inactive')
    ${absentClause}
  `);
}
