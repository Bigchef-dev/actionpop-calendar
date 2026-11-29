import type { PrismaClient } from '@prisma/client';

/**
 * Test-only compatibility facade over the split scope model. Production code has no
 * `ingestionScope` or `geoPoint` delegate any more; the integration suites still express
 * their fixtures in the legacy vocabulary, so this adapter maps a row to the three
 * tables (or to the place columns) without weakening what the suites assert.
 */
type Row = Record<string, unknown>;

export interface ScopeFacade {
  create(args: { data: Row; select?: Row }): Promise<Row>;
  update(args: { where: { scopeId: string }; data: Row }): Promise<Row>;
  updateMany(args: { where?: Row; data: Row }): Promise<{ count: number }>;
  findUnique(args: {
    where: { scopeId: string } | { scopeId_kind?: never };
    select?: Row;
  }): Promise<Row | null>;
  findFirst(args?: { where?: Row; orderBy?: Row; select?: Row }): Promise<Row | null>;
  findMany(args?: {
    where?: Row;
    orderBy?: Row | Row[];
    select?: Row;
    take?: number;
    skip?: number;
  }): Promise<Row[]>;
  count(args?: { where?: Row }): Promise<number>;
  deleteMany(args?: { where?: Row }): Promise<{ count: number }>;
}

export interface GeoPointFacade {
  deleteMany(): Promise<{ count: number }>;
  count(): Promise<number>;
  findUnique(args: { where: { locationId: string } }): Promise<Row | null>;
}

const GROUP_FIELDS = [
  'displayName',
  'mapStatus',
  'scopeType',
  'sourceSubtype',
  'certified',
  'sourceLink',
  'sourceFilter',
  'countryCode',
  'departmentCode',
  'communeId',
  'communeName',
  'departmentName',
  'referenceVersion',
  'geographicStatus',
  'geographicDiagnostics',
  'enrichedAt',
] as const;

const SCHEDULE_FIELDS = [
  'discoverySource',
  'retrievalStatus',
  'stoppedAt',
  'stoppedReason',
  'firstObservedAt',
  'lastObservedAt',
] as const;

const EVENT_FIELDS = ['eventEndsAt'] as const;

function scheduleIdFor(scopeId: string, kind: string): string {
  return kind === 'map' ? 'map:map-discovery' : `${kind}:${scopeId}`;
}

function pick<T extends Row>(source: Row, keys: readonly string[]): T {
  const result: Row = {};
  for (const key of keys) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  return result as T;
}

function project(row: Row, select: Row | undefined): Row {
  if (select === undefined) return row;
  const result: Row = {};
  for (const [key, value] of Object.entries(select)) {
    if (value === true || (typeof value === 'object' && value !== null)) {
      result[key] = row[key];
    }
  }
  return result;
}

function matches(row: Row, where: Row | undefined): boolean {
  if (where === undefined) return true;
  for (const [key, expected] of Object.entries(where)) {
    const actual = row[key];
    if (expected !== null && typeof expected === 'object') {
      const condition = expected as { in?: unknown[]; not?: unknown };
      if (condition.in !== undefined && !condition.in.includes(actual)) return false;
      if (condition.not !== undefined && actual === condition.not) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function sortRows(rows: Row[], orderBy: Row | Row[] | undefined): Row[] {
  if (orderBy === undefined) return rows;
  const clauses = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((left, right) => {
    for (const clause of clauses) {
      for (const [key, direction] of Object.entries(clause)) {
        const a = left[key];
        const b = right[key];
        if (a === b) continue;
        const comparison =
          a === null || a === undefined ? -1 : b === null || b === undefined ? 1 : a < b ? -1 : 1;
        return direction === 'desc' ? -comparison : comparison;
      }
    }
    return 0;
  });
}

export function createScopeFacade(client: PrismaClient): ScopeFacade {
  async function allRows(): Promise<Row[]> {
    const [groups, eventScopes, schedules] = await Promise.all([
      client.actionGroup.findMany(),
      client.eventScope.findMany(),
      client.scopeSchedule.findMany(),
    ]);
    const rows: Row[] = [];
    for (const schedule of schedules) {
      if (schedule.subjectKind === 'group') {
        const group = groups.find((candidate) => candidate.groupId === schedule.groupId);
        if (group === undefined) continue;
        rows.push({
          ...group,
          scopeId: group.groupId,
          scopeKey: group.groupId.toLowerCase(),
          scopeKind: 'group',
          discoverySource: schedule.discoverySource,
          retrievalStatus: schedule.retrievalStatus,
          stoppedAt: schedule.stoppedAt,
          stoppedReason: schedule.stoppedReason,
          firstObservedAt: schedule.firstObservedAt ?? group.firstObservedAt,
          lastObservedAt: schedule.lastObservedAt ?? group.lastObservedAt,
          eventEndsAt: null,
          locationId: group.groupId === null ? null : `group:${group.groupId}`,
        });
        continue;
      }
      if (schedule.subjectKind === 'event') {
        const event = eventScopes.find(
          (candidate) => candidate.eventScopeId === schedule.eventScopeId,
        );
        if (event === undefined) continue;
        rows.push({
          scopeId: event.eventScopeId,
          scopeKey: event.eventScopeId.toLowerCase(),
          scopeKind: 'event',
          displayName: null,
          mapStatus: 'not_applicable',
          discoverySource: schedule.discoverySource,
          retrievalStatus: schedule.retrievalStatus,
          stoppedAt: schedule.stoppedAt,
          stoppedReason: schedule.stoppedReason,
          firstObservedAt: schedule.firstObservedAt ?? event.firstObservedAt,
          lastObservedAt: schedule.lastObservedAt ?? event.lastObservedAt,
          eventEndsAt: event.eventEndsAt,
          locationId: null,
        });
        continue;
      }
      rows.push({
        scopeId: schedule.mapKey ?? 'map-discovery',
        scopeKey: schedule.mapKey ?? 'map-discovery',
        scopeKind: 'map',
        displayName: null,
        mapStatus: 'not_applicable',
        discoverySource: schedule.discoverySource,
        retrievalStatus: schedule.retrievalStatus,
        stoppedAt: schedule.stoppedAt,
        stoppedReason: schedule.stoppedReason,
        firstObservedAt: schedule.firstObservedAt,
        lastObservedAt: schedule.lastObservedAt,
      });
    }
    return rows;
  }

  return {
    async create({ data }) {
      const scopeId = String(data.scopeId);
      const kind = typeof data.scopeKind === 'string' ? data.scopeKind : 'group';
      if (kind === 'group') {
        await client.actionGroup.create({
          data: {
            groupId: scopeId,
            ...pick(data, GROUP_FIELDS),
          } as never,
        });
      } else if (kind === 'event') {
        await client.eventScope.create({
          data: {
            eventScopeId: scopeId,
            ...pick(data, EVENT_FIELDS),
            ...pick(data, ['firstObservedAt', 'lastObservedAt']),
          } as never,
        });
      }
      await client.scopeSchedule.create({
        data: {
          scheduleId: scheduleIdFor(scopeId, kind),
          subjectKind: kind,
          ...(kind === 'group' ? { groupId: scopeId } : {}),
          ...(kind === 'event' ? { eventScopeId: scopeId } : {}),
          ...(kind === 'map' ? { mapKey: 'map-discovery' } : {}),
          discoverySource:
            typeof data.discoverySource === 'string'
              ? data.discoverySource
              : kind === 'map'
                ? 'map_listing'
                : 'event_payload',
          retrievalStatus:
            typeof data.retrievalStatus === 'string' ? data.retrievalStatus : 'pending',
          ...pick(data, SCHEDULE_FIELDS),
        } as never,
      });
      const rows = await allRows();
      return rows.find((row) => row.scopeId === scopeId && row.scopeKind === kind) ?? {};
    },

    async update({ where, data }) {
      const rows = await allRows();
      const row = rows.find((candidate) => candidate.scopeId === where.scopeId);
      if (row === undefined) throw new Error(`scope ${where.scopeId} not found`);
      const kind = String(row.scopeKind);
      if (kind === 'group') {
        const group = pick(data, GROUP_FIELDS);
        if (Object.keys(group).length > 0) {
          await client.actionGroup.update({
            where: { groupId: where.scopeId },
            data: group as never,
          });
        }
      } else if (kind === 'event') {
        const event = pick(data, [...EVENT_FIELDS, 'firstObservedAt', 'lastObservedAt']);
        if (Object.keys(event).length > 0) {
          await client.eventScope.update({
            where: { eventScopeId: where.scopeId },
            data: event as never,
          });
        }
      }
      const schedule = pick(data, SCHEDULE_FIELDS);
      if (Object.keys(schedule).length > 0) {
        await client.scopeSchedule.update({
          where: { scheduleId: scheduleIdFor(where.scopeId, kind) },
          data: schedule as never,
        });
      }
      return row;
    },

    async updateMany({ where, data }) {
      const rows = (await allRows()).filter((row) => matches(row, where));
      for (const row of rows) await this.update({ where: { scopeId: String(row.scopeId) }, data });
      return { count: rows.length };
    },

    async findUnique({ where, select }) {
      const row = (await allRows()).find((candidate) => candidate.scopeId === where.scopeId);
      return row === undefined ? null : project(row, select);
    },

    async findFirst(args) {
      const rows = (await allRows()).filter((row) => matches(row, args?.where));
      const row = sortRows(rows, args?.orderBy)[0];
      return row === undefined ? null : project(row, args?.select);
    },

    async findMany(args) {
      const rows = (await allRows()).filter((row) => matches(row, args?.where));
      const ordered = sortRows(rows, args?.orderBy);
      const skipped = args?.skip === undefined ? ordered : ordered.slice(args.skip);
      const taken = args?.take === undefined ? skipped : skipped.slice(0, args.take);
      return taken.map((row) => project(row, args?.select));
    },

    async count({ where } = {}) {
      return (await allRows()).filter((row) => matches(row, where)).length;
    },

    async deleteMany({ where } = {}) {
      const rows = (await allRows()).filter((row) => matches(row, where));
      await client.scopeSchedule.deleteMany({});
      await client.actionGroup.deleteMany({});
      await client.eventScope.deleteMany({});
      return { count: rows.length };
    },
  };
}

export function createGeoPointFacade(client: PrismaClient): GeoPointFacade {
  return {
    async deleteMany() {
      const result = await client.locationRecord.updateMany({
        where: { latitude: { not: null } },
        data: { latitude: null, longitude: null },
      });
      return { count: result.count };
    },
    count() {
      return client.locationRecord.count({ where: { latitude: { not: null } } });
    },
    async findUnique({ where }) {
      const location = await client.locationRecord.findUnique({
        where: { locationId: where.locationId },
      });
      if (location === null || location.latitude === null || location.longitude === null)
        return null;
      return {
        locationId: location.locationId,
        latitude: location.latitude,
        longitude: location.longitude,
      };
    },
  };
}

export function attachTestFacades<T extends PrismaClient>(client: T): T {
  Object.defineProperty(client, 'ingestionScope', {
    value: createScopeFacade(client),
    configurable: true,
  });
  Object.defineProperty(client, 'geoPoint', {
    value: createGeoPointFacade(client),
    configurable: true,
  });
  return client;
}
