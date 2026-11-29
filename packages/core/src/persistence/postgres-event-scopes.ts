import { Prisma } from '@prisma/client';

import { normalizeScopeIdentity } from '../groups/observed-groups.js';
import { nextEventScopeStatus, type EventRetirementReason } from '../scopes/event-scope.js';
import type { RegistryClient } from './postgres-group-registry.js';

export interface EventScopeRequest {
  readonly eventId: string;
  /** The event title is not part of the ingestion scope identity and is not stored there. */
  readonly displayName: string;
  readonly endTime: string | null;
  readonly discoverySource?: string;
}

export interface EventScopeRequestOutcome {
  readonly created: readonly string[];
  readonly reopened: readonly string[];
}

function requestValues(requests: readonly EventScopeRequest[], observedAt: Date): Prisma.Sql {
  return Prisma.join(
    requests.map(
      (request) =>
        Prisma.sql`(
          ${request.eventId}::text,
          ${normalizeScopeIdentity(request.eventId)}::text,
          ${request.endTime === null ? null : new Date(request.endTime)}::timestamptz,
          ${request.discoverySource ?? 'event_payload'}::text,
          ${observedAt}::timestamptz
        )`,
    ),
  );
}

/**
 * Requests one event ingestion per qualifying event. New rows start `pending`, so the
 * cycle that discovered them adds no work; an existing row only refreshes what a
 * reschedule can change, and a retired row comes back to `pending` because the event
 * qualifies again — never as a duplicate row.
 */
export async function requestEventScopes(
  transaction: RegistryClient,
  requests: readonly EventScopeRequest[],
  observedAt: Date,
): Promise<EventScopeRequestOutcome> {
  if (requests.length === 0) return { created: [], reopened: [] };
  const values = requestValues(requests, observedAt);

  const created = await transaction.$queryRaw<{ event_scope_id: string }[]>(Prisma.sql`
    INSERT INTO "event_scope" ("event_scope_id", "event_ends_at", "first_observed_at", "last_observed_at")
    SELECT "scope_id", "ends_at", "observed_at", "observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "ends_at", "discovery_source", "observed_at")
    ON CONFLICT DO NOTHING
    RETURNING "event_scope_id"
  `);

  await transaction.$executeRaw(Prisma.sql`
    INSERT INTO "scope_schedule" (
      "schedule_id", "subject_kind", "event_scope_id", "discovery_source", "retrieval_status",
      "first_observed_at", "last_observed_at"
    )
    SELECT 'event:' || event_scope."event_scope_id", 'event', event_scope."event_scope_id",
           incoming."discovery_source", 'pending', incoming."observed_at", incoming."observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "ends_at", "discovery_source", "observed_at")
    JOIN "event_scope" AS event_scope
      ON lower(btrim(event_scope."event_scope_id")) = incoming."scope_key"
    ON CONFLICT ("event_scope_id") DO NOTHING
  `);

  const reopened = await transaction.$queryRaw<{ event_scope_id: string }[]>(Prisma.sql`
    UPDATE "scope_schedule" AS schedule
    SET "retrieval_status" = 'pending', "stopped_at" = NULL, "stopped_reason" = NULL,
        "last_observed_at" = incoming."observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "ends_at", "discovery_source", "observed_at")
    JOIN "event_scope" AS event_scope
      ON lower(btrim(event_scope."event_scope_id")) = incoming."scope_key"
    WHERE schedule."event_scope_id" = event_scope."event_scope_id"
      AND schedule."retrieval_status" = 'retired'
    RETURNING schedule."event_scope_id"
  `);

  await transaction.$executeRaw(Prisma.sql`
    UPDATE "event_scope" AS event_scope
    SET "event_ends_at" = COALESCE(incoming."ends_at", event_scope."event_ends_at"),
        "last_observed_at" = incoming."observed_at"
    FROM (VALUES ${values}) AS incoming("scope_id", "scope_key", "ends_at", "discovery_source", "observed_at")
    WHERE lower(btrim(event_scope."event_scope_id")) = incoming."scope_key"
  `);

  return {
    created: created.map((row) => row.event_scope_id),
    reopened: reopened.map((row) => row.event_scope_id),
  };
}

/**
 * Retires the event ingests of the events one observation just attributed to a group,
 * because the group listings observe them from now on. The input is the stated groups of
 * that observation, never the union of earlier ones: an observation that states no group
 * must leave a scope scheduled.
 */
export async function retireEventScopesForStatedGroups(
  transaction: RegistryClient,
  eventIds: readonly string[],
  at: Date,
): Promise<number> {
  return retireEventScopesOfEvents(transaction, [...new Set(eventIds)], 'event_group_stated', at);
}

/** Bounds one retirement pass; a backlog retires over several cycles instead of a scan. */
const RETIREMENT_BATCH = 500;

/**
 * Retires the event ingests whose event has ended, before anything is promoted. The
 * candidate rows come from the index, but the pure rule decides each one, so the
 * dispatcher, the publication and the job outcome share a single definition of "ended".
 */
export async function retireEndedEventScopes(client: RegistryClient, now: Date): Promise<number> {
  const candidates = await client.$queryRaw<
    { event_scope_id: string; event_ends_at: Date | null }[]
  >(
    Prisma.sql`
      SELECT event_scope."event_scope_id", event_scope."event_ends_at"
      FROM "event_scope" AS event_scope
      JOIN "scope_schedule" AS schedule
        ON schedule."event_scope_id" = event_scope."event_scope_id"
      WHERE schedule."retrieval_status" IN ('pending', 'active')
        AND event_scope."event_ends_at" <= ${now}::timestamptz
      ORDER BY event_scope."event_ends_at" ASC
      LIMIT ${RETIREMENT_BATCH}
    `,
  );
  const ended = candidates
    .filter(
      (row) =>
        nextEventScopeStatus(
          {
            retrievalStatus: 'active',
            eventEndsAt: row.event_ends_at,
            statesGroup: false,
            unknownAnswer: false,
          },
          now,
        ).type === 'retire',
    )
    .map((row) => row.event_scope_id);
  return retireEventScopesOfEvents(client, ended, 'event_ended', now);
}

/** Retires one event ingestion the source answered as unknown; nothing else changes. */
export async function retireUnknownEventScope(
  client: RegistryClient,
  scopeId: string,
  at: Date,
): Promise<boolean> {
  return (await retireEventScopesOfEvents(client, [scopeId], 'event_unknown', at)) > 0;
}

/**
 * Records what a detail reading learned about its own scope, whatever state that scope is
 * in: the end time and the observation moment always advance, which is what lets a
 * shortened event stop being retrieved. A scope whose event has already ended retires
 * instead of being read again.
 */
export async function recordEventScopeObservation(
  client: RegistryClient,
  eventId: string,
  endTime: string,
  observedAt: Date,
): Promise<number> {
  const endsAt = new Date(endTime);
  await client.$executeRaw(Prisma.sql`
    UPDATE "event_scope"
    SET "event_ends_at" = ${endsAt}::timestamptz, "last_observed_at" = ${observedAt}::timestamptz
    WHERE lower(btrim("event_scope_id")) = ${normalizeScopeIdentity(eventId)}::text
  `);
  await client.$executeRaw(Prisma.sql`
    UPDATE "scope_schedule" AS schedule
    SET "last_observed_at" = ${observedAt}::timestamptz
    FROM "event_scope" AS event_scope
    WHERE schedule."event_scope_id" = event_scope."event_scope_id"
      AND lower(btrim(event_scope."event_scope_id")) = ${normalizeScopeIdentity(eventId)}::text
  `);

  // The stored status is irrelevant to this branch: a pending and an active scope retire
  // for the same reason once the event has ended.
  const decision = nextEventScopeStatus(
    { retrievalStatus: 'active', eventEndsAt: endsAt, statesGroup: false, unknownAnswer: false },
    observedAt,
  );
  if (decision.type !== 'retire' || decision.reason !== 'event_ended') return 0;
  return retireEventScopesOfEvents(client, [eventId], decision.reason, observedAt);
}

/** One bounded `UPDATE … RETURNING` over event scopes of the given events. */
async function retireEventScopesOfEvents(
  client: RegistryClient,
  eventIds: readonly string[],
  reason: EventRetirementReason,
  at: Date,
): Promise<number> {
  if (eventIds.length === 0) return 0;
  const retired = await client.$queryRaw<{ event_scope_id: string }[]>(Prisma.sql`
    UPDATE "scope_schedule" AS schedule
    SET "retrieval_status" = 'retired',
        "stopped_reason" = ${reason}::text,
        "stopped_at" = ${at}::timestamptz
    FROM "event_scope" AS event_scope
    WHERE schedule."event_scope_id" = event_scope."event_scope_id"
      AND schedule."retrieval_status" IN ('pending', 'active')
      AND event_scope."event_scope_id" IN (${Prisma.join([...new Set(eventIds)])})
    RETURNING event_scope."event_scope_id"
  `);
  return retired.length;
}
