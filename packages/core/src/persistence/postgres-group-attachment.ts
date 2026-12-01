import { Prisma } from '@prisma/client';

import type { GroupAttachment } from '../groups/group-attachment.js';
import type { RegistryClient } from './postgres-group-registry.js';

/**
 * Selects the groups that need spatial work and writes the result back.
 *
 * Selection is incremental on purpose: the 15-minute cycle must not recompute 35k polygons for a
 * catalogue that barely moved. Only a group that has no attachment, whose attachment belongs to
 * another reference version, or whose coordinates changed since its last attempt is returned.
 */
const BATCH_SIZE = 500;

export interface EnrichmentCandidate {
  readonly scopeId: string;
}

export interface AttachmentWrite {
  readonly scopeId: string;
  readonly attachment: GroupAttachment & {
    readonly communeName?: string;
    readonly departmentName?: string;
  };
  /** Certification stated by the detail resource; absent when it states none. */
  readonly certified?: boolean;
}

/**
 * Groups worth reading upstream again: never attached, attached against another reference
 * version, or last read long enough ago that their stated address may have moved.
 *
 * The map directory is not a complete list of action groups: it omits active groups that are
 * only discoverable through the event payloads they state. Those groups are `unlisted` yet
 * retrieved, so they are enriched like a listed group. A removed group is no longer advertised
 * and is left out.
 *
 * A group whose certification was never learned is read once more: the detail is the only source
 * that states it, and a group already attached but unknown would otherwise keep `certified NULL`
 * forever. Once read, the value is stored and the group only returns through the staleness rule.
 */
export async function selectAttachmentCandidates(
  client: RegistryClient,
  version: string,
  staleBefore: Date,
): Promise<readonly EnrichmentCandidate[]> {
  const rows = await client.$queryRaw<{ group_id: string }[]>(Prisma.sql`
    SELECT group_row."group_id"
    FROM "action_group" AS group_row
    JOIN "scope_schedule" AS schedule ON schedule."group_id" = group_row."group_id"
    WHERE group_row."map_status" IN ('listed', 'unlisted')
      AND schedule."retrieval_status" = 'active'
      AND (
        group_row."geographic_status" IS NULL
        OR group_row."reference_version" IS DISTINCT FROM ${version}::text
        OR group_row."enriched_at" IS NULL
        OR group_row."enriched_at" < ${staleBefore}::timestamptz
        OR group_row."certified" IS NULL
      )
    ORDER BY group_row."group_id" ASC
  `);

  return rows.map((row) => ({ scopeId: row.group_id }));
}

export async function persistAttachments(
  client: RegistryClient,
  writes: readonly AttachmentWrite[],
): Promise<void> {
  for (const batch of chunks(writes, BATCH_SIZE)) {
    const values = Prisma.join(
      batch.map(
        (write) => Prisma.sql`(
          ${write.scopeId}::text,
          ${write.attachment.countryCode ?? null}::text,
          ${write.attachment.communeId ?? null}::text,
          ${write.attachment.communeName ?? null}::text,
          ${write.attachment.departmentCode ?? null}::text,
          ${write.attachment.departmentName ?? null}::text,
          ${write.attachment.referenceVersion}::text,
          ${write.attachment.status}::text,
          ${JSON.stringify(write.attachment.diagnostics)}::jsonb,
          ${new Date()}::timestamptz,
          ${write.certified ?? null}::boolean
        )`,
      ),
    );

    await client.$executeRaw(Prisma.sql`
      UPDATE "action_group" AS group_row SET
        "country_code" = incoming."country_code",
        "commune_id" = incoming."commune_id",
        "commune_name" = incoming."commune_name",
        "department_code" = incoming."department_code",
        "department_name" = incoming."department_name",
        "reference_version" = incoming."reference_version",
        "geographic_status" = incoming."geographic_status",
        "geographic_diagnostics" = incoming."geographic_diagnostics",
        "enriched_at" = incoming."enriched_at",
        "certified" = COALESCE(incoming."certified", group_row."certified")
      FROM (VALUES ${values}) AS incoming(
        "scope_id", "country_code", "commune_id", "commune_name", "department_code",
        "department_name", "reference_version", "geographic_status",
        "geographic_diagnostics", "enriched_at", "certified"
      )
      WHERE group_row."group_id" = incoming."scope_id"
    `);
  }
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}
