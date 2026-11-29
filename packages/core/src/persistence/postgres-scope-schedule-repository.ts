import { Prisma } from '@prisma/client';

import { normalizeScopeIdentity } from '../groups/observed-groups.js';
import type { ScopeKind } from '../scopes/scope-kind.js';
import {
  MAP_SCHEDULE_ID,
  MAP_SCHEDULE_KEY,
  scheduleIdForScope,
} from '../scopes/scope-schedule-id.js';
import { activeScopes, type ActiveScope } from './postgres-scope-queries.js';
import type { RegistryClient } from './postgres-group-repository.js';

export type ScopeIdLookup = ReadonlyMap<string, string>;

/**
 * Owns `scope_schedule`: the operational lifecycle, promotion, retirement and the
 * group/event/map identity resolution. Published group identity lives in
 * `GroupRepository`; neither class carries the other's columns.
 */
export class ScopeScheduleRepository {
  public constructor(protected readonly client: RegistryClient) {}

  /** A missing scope is created pending and never activated implicitly. */
  public async bootstrapScope(scopeId: string, kind: ScopeKind = 'group'): Promise<void> {
    if (kind === 'map') {
      await this.ensureMapScope(true);
      return;
    }

    if (kind === 'event') {
      await this.client.$executeRaw(Prisma.sql`
        INSERT INTO "event_scope" ("event_scope_id")
        VALUES (${scopeId}::text)
        ON CONFLICT DO NOTHING
      `);
      await this.client.$executeRaw(Prisma.sql`
        INSERT INTO "scope_schedule" (
          "schedule_id", "subject_kind", "event_scope_id", "discovery_source", "retrieval_status"
        )
        VALUES (${scheduleIdForScope(scopeId, 'event')}::text, 'event', ${scopeId}::text, 'event_payload', 'pending')
        ON CONFLICT ("event_scope_id") DO NOTHING
      `);
      return;
    }

    await this.client.$executeRaw(Prisma.sql`
      INSERT INTO "action_group" ("group_id", "map_status")
      VALUES (${scopeId}::text, 'unlisted')
      ON CONFLICT DO NOTHING
    `);
    await this.client.$executeRaw(Prisma.sql`
      INSERT INTO "scope_schedule" (
        "schedule_id", "subject_kind", "group_id", "discovery_source", "retrieval_status"
      )
      SELECT 'group:' || group_row."group_id", 'group', group_row."group_id",
             'event_payload', 'pending'
      FROM "action_group" AS group_row
      WHERE lower(btrim(group_row."group_id")) = ${normalizeScopeIdentity(scopeId)}::text
      ON CONFLICT ("group_id") DO NOTHING
    `);
  }

  /** The map discovery is a singleton scheduling target, never a group or event row. */
  public async ensureMapScope(enabled: boolean): Promise<void> {
    const retrievalStatus = enabled ? 'active' : 'stopped_disabled';
    await this.client.$executeRaw(Prisma.sql`
      INSERT INTO "scope_schedule" (
        "schedule_id", "subject_kind", "map_key", "discovery_source",
        "retrieval_status", "stopped_reason"
      )
      VALUES (
        ${MAP_SCHEDULE_ID}::text, 'map', ${MAP_SCHEDULE_KEY}::text, 'map_listing',
        ${retrievalStatus}::text,
        ${enabled ? null : 'feature_disabled'}::text
      )
      ON CONFLICT ("schedule_id") DO UPDATE SET
        "retrieval_status" = ${retrievalStatus}::text,
        "stopped_at" = CASE WHEN ${enabled} THEN NULL ELSE "scope_schedule"."stopped_at" END,
        "stopped_reason" = CASE WHEN ${enabled} THEN NULL ELSE 'feature_disabled' END
    `);
  }

  public setMapScopeEnabled(enabled: boolean): Promise<void> {
    return this.ensureMapScope(enabled);
  }

  public async isMapScopeActive(): Promise<boolean> {
    const rows = await this.client.$queryRaw<{ active: boolean }[]>(Prisma.sql`
      SELECT true AS active
      FROM "scope_schedule"
      WHERE "subject_kind" = 'map' AND "retrieval_status" = 'active'
      LIMIT 1
    `);
    return rows.length > 0;
  }

  /**
   * Maps normalised identifiers onto the stored spelling, which every foreign key uses.
   * The map singleton resolves to its key, never to a group or event row.
   */
  public async resolveScopeIds(
    scopeKeys: readonly string[],
    kind: ScopeKind = 'group',
  ): Promise<ScopeIdLookup> {
    const keys = [...new Set(scopeKeys)];
    if (keys.length === 0) return new Map();
    const keyList = Prisma.join(keys);

    if (kind === 'event') {
      const rows = await this.client.$queryRaw<{ id: string; scope_key: string }[]>(Prisma.sql`
        SELECT "event_scope_id" AS id, lower(btrim("event_scope_id")) AS scope_key
        FROM "event_scope"
        WHERE lower(btrim("event_scope_id")) IN (${keyList})
      `);
      return new Map(rows.map((row) => [row.scope_key, row.id]));
    }

    if (kind === 'map') {
      return new Map(keys.map((key) => [key, MAP_SCHEDULE_KEY]));
    }

    const rows = await this.client.$queryRaw<{ id: string; scope_key: string }[]>(Prisma.sql`
      SELECT "group_id" AS id, lower(btrim("group_id")) AS scope_key
      FROM "action_group"
      WHERE lower(btrim("group_id")) IN (${keyList})
    `);
    return new Map(rows.map((row) => [row.scope_key, row.id]));
  }

  /** Claims at most `limit` pending groups, oldest discovery first, and activates them. */
  public async promotePendingScopes(limit: number): Promise<readonly string[]> {
    if (limit < 1) return [];
    const promoted = await this.client.$queryRaw<{ group_id: string }[]>(Prisma.sql`
      WITH claimed AS (
        SELECT "schedule_id" FROM "scope_schedule"
        WHERE "subject_kind" = 'group' AND "retrieval_status" = 'pending'
        ORDER BY "first_observed_at" ASC NULLS FIRST, "group_id" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "scope_schedule" SET "retrieval_status" = 'active'
      WHERE "schedule_id" IN (SELECT "schedule_id" FROM claimed)
      RETURNING "group_id"
    `);
    return promoted.map((row) => row.group_id);
  }

  /** Stops a group the source reports unknown; an inactive group keeps its status. */
  public async markStoppedUnknown(
    scopeId: string,
    reason: string,
    stoppedAt: Date,
  ): Promise<boolean> {
    const rows = await this.client.$queryRaw<{ group_id: string }[]>(Prisma.sql`
      UPDATE "scope_schedule" AS schedule
      SET "retrieval_status" = 'stopped_unknown',
          "stopped_reason" = ${reason}::text,
          "stopped_at" = ${stoppedAt}::timestamptz
      FROM "action_group" AS group_row
      WHERE schedule."group_id" = group_row."group_id"
        AND lower(btrim(group_row."group_id")) = ${normalizeScopeIdentity(scopeId)}::text
        AND schedule."retrieval_status" <> 'stopped_inactive'
      RETURNING schedule."group_id"
    `);
    return rows.length > 0;
  }

  public activeScopes(): Promise<readonly ActiveScope[]> {
    return activeScopes(this.client);
  }
}
