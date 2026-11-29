import { Prisma } from '@prisma/client';

import type { PublishedEvent } from '../models/event.interface.js';
import type { RegistryClient } from './postgres-group-registry.js';

/**
 * Writes the event row and its place. Identity is the source identifier, so
 * re-ingesting the same event updates the same row and keeps its sequence. The place
 * belongs to the event through `location_record.event_id`.
 */
export async function upsertEventRecord(
  transaction: RegistryClient,
  event: PublishedEvent,
): Promise<void> {
  const values = {
    summary: event.name,
    description: event.description ?? null,
    startTime: new Date(event.startTime),
    endTime: new Date(event.endTime),
    contentHash: event.contentHash,
    sequence: event.sequence,
    status: event.status ?? 'ACTIVE',
    ...geographyColumns(event),
  };

  await transaction.eventRecord.upsert({
    where: { sourceEventId: event.sourceEventId },
    create: {
      sourceEventId: event.sourceEventId,
      timezone: 'Europe/Paris',
      ...values,
    },
    update: values,
  });
  await upsertEventLocation(transaction, event);
}

/**
 * Stores the event place under a stable, event-scoped key, or removes it when the source
 * states no location. Coordinates are part of the same row, so a place without a point
 * still carries its textual address.
 */
async function upsertEventLocation(
  transaction: RegistryClient,
  event: PublishedEvent,
): Promise<void> {
  const locationId = `event:${event.sourceEventId}`;
  const location = event.location;
  if (location === null) {
    await transaction.locationRecord.deleteMany({ where: { locationId } });
    return;
  }

  const coordinates = location.coordinates;
  const [longitude, latitude] =
    coordinates === undefined || coordinates === null ? [null, null] : coordinates.coordinates;

  const data = {
    eventId: event.sourceEventId,
    name: location.name ?? null,
    address1: location.address1 ?? null,
    address2: location.address2 ?? null,
    zip: location.zip ?? null,
    city: location.city ?? null,
    fullAddress: location.address ?? null,
    shortAddress: location.shortAddress ?? location.shortLocation ?? null,
    latitude,
    longitude,
  };

  await transaction.locationRecord.upsert({
    where: { locationId },
    create: { locationId, ...data },
    update: data,
  });
}

function geographyColumns(event: PublishedEvent) {
  const geography = event.geography;
  if (geography === undefined) return {};

  return {
    referenceVersion: geography.referenceVersion ?? null,
    geographicStatus: geography.geographicStatus,
    countryCode: geography.countryCode ?? null,
    departmentCode: geography.departmentCode ?? null,
    departmentSource: geography.departmentSource ?? null,
    rawDepartmentCode: geography.rawDepartmentCode ?? null,
    rawCommuneName: geography.rawCommuneName ?? null,
    communeId: geography.communeId ?? null,
    geographicDiagnostics: toJsonValue(geography.diagnostics),
    ...(event.eventType === undefined ? {} : { eventType: event.eventType }),
  };
}

// Prisma's JSON input types require an index signature that domain records do not have;
// the assertion is a narrow persistence-boundary conversion of already-validated data.
function toJsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
