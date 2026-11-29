import { Prisma } from '@prisma/client';

import type { ActionPopulaireLocation } from '../adapters/action-populaire-schemas.js';

/**
 * Keeps one place per group. The place belongs to the group through
 * `location_record.group_id`; coordinates are columns of the same row, never a second
 * identity.
 */
const BATCH_SIZE = 500;

export interface GroupLocationInput {
  readonly scopeId: string;
  readonly address?: {
    readonly zip?: string;
    readonly city?: string;
    readonly coordinates?: { readonly longitude: number; readonly latitude: number };
  };
}

export function groupAddressOf(
  location: ActionPopulaireLocation | null | undefined,
): GroupLocationInput['address'] | undefined {
  if (location === null || location === undefined) return undefined;
  const point = location.coordinates?.coordinates;
  const address = {
    ...(location.zip === undefined || location.zip === null ? {} : { zip: location.zip }),
    ...(location.city === undefined ? {} : { city: location.city }),
    ...(point === undefined || point === null
      ? {}
      : { coordinates: { longitude: point[0], latitude: point[1] } }),
  };
  return Object.keys(address).length === 0 ? undefined : address;
}

export async function writeGroupLocations(
  client: Prisma.TransactionClient,
  locations: readonly GroupLocationInput[],
): Promise<void> {
  for (const batch of chunks(locations, BATCH_SIZE)) await writeBatch(client, batch);
}

async function writeBatch(
  client: Prisma.TransactionClient,
  batch: readonly GroupLocationInput[],
): Promise<void> {
  const values = Prisma.join(
    batch.map(
      (entry) => Prisma.sql`(
        ${entry.scopeId}::text,
        ${entry.address?.zip ?? null}::text,
        ${entry.address?.city ?? null}::text,
        ${entry.address?.coordinates?.longitude ?? null}::numeric,
        ${entry.address?.coordinates?.latitude ?? null}::numeric
      )`,
    ),
  );

  await client.$executeRaw(Prisma.sql`
    INSERT INTO "location_record" (
      "location_id", "group_id", "zip", "city", "longitude", "latitude"
    )
    SELECT 'group:' || group_row."group_id", group_row."group_id", incoming."zip", incoming."city",
           incoming."longitude", incoming."latitude"
    FROM (VALUES ${values}) AS incoming("scope_id", "zip", "city", "longitude", "latitude")
    JOIN "action_group" AS group_row ON group_row."group_id" = incoming."scope_id"
    ON CONFLICT ("location_id") DO UPDATE SET
      "group_id" = EXCLUDED."group_id",
      "zip" = EXCLUDED."zip",
      "city" = EXCLUDED."city",
      "latitude" = EXCLUDED."latitude",
      "longitude" = EXCLUDED."longitude"
  `);
}

export async function clearGroupLocations(
  client: Prisma.TransactionClient,
  scopeIds: readonly string[],
): Promise<void> {
  if (scopeIds.length === 0) return;
  await client.locationRecord.deleteMany({ where: { groupId: { in: [...scopeIds] } } });
  // A group that no longer states an address must lose the attachment that address justified.
  await client.actionGroup.updateMany({
    where: { groupId: { in: [...scopeIds] } },
    data: { enrichedAt: null, geographicStatus: null },
  });
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}
