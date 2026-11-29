import { Prisma, type PrismaClient } from '@prisma/client';

export interface AuditSample {
  readonly [key: string]: string | number;
}

export interface AuditFinding {
  readonly rule: string;
  readonly count: number;
  readonly samples: readonly AuditSample[];
}

export interface RelationshipRecord {
  readonly constraintName: string;
  readonly fromTable: string;
  readonly fromColumn: string;
  readonly toTable: string;
  readonly toColumn: string;
}

export interface TableRecord {
  readonly tableName: string;
  readonly primaryKeyColumns: readonly string[];
}

export interface RelationshipInventory {
  readonly tables: readonly TableRecord[];
  readonly relationships: readonly RelationshipRecord[];
}

export interface MigrationAuditCounts {
  readonly groups: number;
  readonly eventScopes: number;
  readonly places: number;
  readonly mapObservations: number;
}

export interface MigrationAuditReport {
  readonly generatedAt: string;
  readonly database: string;
  readonly blocking: readonly AuditFinding[];
  readonly warnings: readonly AuditFinding[];
  readonly counts: MigrationAuditCounts;
  readonly relationships: readonly string[];
}

const SAMPLE_LIMIT = 50;

const LINK_TABLE_SUFFIXES = ['_link', '_membership'];

/** Pure validation of a declared relationship inventory; broken input is rejected. */
export function validateRelationshipInventory(
  inventory: RelationshipInventory,
): readonly AuditFinding[] {
  const findings: AuditFinding[] = [];
  const tableNames = new Set(inventory.tables.map((table) => table.tableName));
  const undeclared = inventory.relationships.filter(
    (relationship) => !tableNames.has(relationship.toTable),
  );
  if (undeclared.length > 0) {
    findings.push({
      rule: 'undeclared_relationship_target',
      count: undeclared.length,
      samples: undeclared.slice(0, SAMPLE_LIMIT).map((relationship) => ({
        constraint: relationship.constraintName,
        relationship: `${relationship.fromTable}.${relationship.fromColumn} -> ${relationship.toTable}.${relationship.toColumn}`,
        reason: 'target table is not declared',
      })),
    });
  }

  const isolated = inventory.tables.filter((table) => {
    const isLink = LINK_TABLE_SUFFIXES.some((suffix) => table.tableName.endsWith(suffix));
    if (!isLink) return false;
    const parents = inventory.relationships.filter(
      (relationship) => relationship.fromTable === table.tableName,
    );
    return parents.length < 2;
  });
  if (isolated.length > 0) {
    findings.push({
      rule: 'isolated_link_table',
      count: isolated.length,
      samples: isolated.slice(0, SAMPLE_LIMIT).map((table) => ({
        table: table.tableName,
        reason: 'link table is not connected to two parents',
      })),
    });
  }

  return findings;
}

/** Reads every foreign key and every primary key from the connected PostgreSQL catalog. */
export async function loadRelationshipInventory(
  client: PrismaClient,
): Promise<RelationshipInventory> {
  const tables = await client.$queryRaw<{ table_name: string; primary_key: string | null }[]>(
    Prisma.sql`
      SELECT c.relname AS table_name,
             (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
              FROM pg_index i
              JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
              JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
              WHERE i.indrelid = c.oid AND i.indisprimary) AS primary_key
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname = current_schema()
      ORDER BY c.relname
    `,
  );

  const relationships = await client.$queryRaw<
    {
      constraint_name: string;
      from_table: string;
      from_column: string;
      to_table: string;
      to_column: string;
    }[]
  >(Prisma.sql`
    SELECT con.conname AS constraint_name,
           from_class.relname AS from_table,
           from_att.attname AS from_column,
           to_class.relname AS to_table,
           to_att.attname AS to_column
    FROM pg_constraint con
    JOIN pg_class from_class ON from_class.oid = con.conrelid
    JOIN pg_class to_class ON to_class.oid = con.confrelid
    JOIN pg_namespace n ON n.oid = from_class.relnamespace
    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS fk(attnum, ord) ON true
    JOIN LATERAL unnest(con.confkey) WITH ORDINALITY AS pk(attnum, ord) ON pk.ord = fk.ord
    JOIN pg_attribute from_att ON from_att.attrelid = con.conrelid AND from_att.attnum = fk.attnum
    JOIN pg_attribute to_att ON to_att.attrelid = con.confrelid AND to_att.attnum = pk.attnum
    WHERE con.contype = 'f' AND n.nspname = current_schema()
    ORDER BY from_class.relname, con.conname, fk.ord
  `);

  return {
    tables: tables.map((table) => ({
      tableName: table.table_name,
      primaryKeyColumns: table.primary_key === null ? [] : table.primary_key.split(','),
    })),
    relationships: relationships.map((relationship) => ({
      constraintName: relationship.constraint_name,
      fromTable: relationship.from_table,
      fromColumn: relationship.from_column,
      toTable: relationship.to_table,
      toColumn: relationship.to_column,
    })),
  };
}

/** Blocking rule: a link row references the wrong kind or an unknown schedule. */
async function scopeIntegrityFindings(client: PrismaClient): Promise<readonly AuditFinding[]> {
  const blocking: AuditFinding[] = [];

  const crossKind = await client.$queryRaw<{ event_id: string; group_id: string }[]>(
    Prisma.sql`
      SELECT link."event_id", link."group_id"
      FROM "event_group_link" AS link
      LEFT JOIN "action_group" AS group_row ON group_row."group_id" = link."group_id"
      WHERE group_row."group_id" IS NULL
      LIMIT ${SAMPLE_LIMIT}
    `,
  );
  const crossKindCount = await count(client, 'event_group_link', 'group_id', 'action_group');
  if (crossKindCount > 0) {
    blocking.push({
      rule: 'cross_kind_group_link',
      count: crossKindCount,
      samples: crossKind.map((row) => ({
        eventId: row.event_id,
        groupId: row.group_id,
        reason: 'target scope is not a group',
      })),
    });
  }

  const synthetic = await client.$queryRaw<{ group_id: string }[]>(
    Prisma.sql`
      SELECT group_row."group_id"
      FROM "action_group" AS group_row
      JOIN "event_scope" AS event_scope
        ON lower(btrim(event_scope."event_scope_id")) = lower(btrim(group_row."group_id"))
      LIMIT ${SAMPLE_LIMIT}
    `,
  );
  const syntheticCount = await client.$queryRaw<{ count: bigint }[]>(
    Prisma.sql`
      SELECT count(*) AS count
      FROM "action_group" AS group_row
      JOIN "event_scope" AS event_scope
        ON lower(btrim(event_scope."event_scope_id")) = lower(btrim(group_row."group_id"))
    `,
  );
  if (Number(syntheticCount[0]?.count ?? 0) > 0) {
    blocking.push({
      rule: 'synthetic_group_placeholder',
      count: Number(syntheticCount[0]?.count ?? 0),
      samples: synthetic.map((row) => ({
        groupId: row.group_id,
        reason: 'an event identifier was stored as a group placeholder',
      })),
    });
  }

  const invalidObserved = await client.$queryRaw<
    { source: string; identifier: string; schedule_id: string }[]
  >(Prisma.sql`
    SELECT 'event_group_link' AS source, link."event_id" AS identifier, link."observed_via_schedule_id" AS schedule_id
    FROM "event_group_link" AS link
    LEFT JOIN "scope_schedule" AS schedule ON schedule."schedule_id" = link."observed_via_schedule_id"
    WHERE schedule."schedule_id" IS NULL
    UNION ALL
    SELECT 'event_observation' AS source, observation."event_id" AS identifier, observation."via_schedule_id" AS schedule_id
    FROM "event_observation" AS observation
    LEFT JOIN "scope_schedule" AS schedule ON schedule."schedule_id" = observation."via_schedule_id"
    WHERE schedule."schedule_id" IS NULL
    LIMIT ${SAMPLE_LIMIT}
  `);
  const invalidObservedCount =
    (await countMissing(client, 'event_group_link', 'observed_via_schedule_id', 'scope_schedule')) +
    (await countMissing(client, 'event_observation', 'via_schedule_id', 'scope_schedule'));
  if (invalidObservedCount > 0) {
    blocking.push({
      rule: 'invalid_observed_via',
      count: invalidObservedCount,
      samples: invalidObserved.map((row) => ({
        source: row.source,
        identifier: row.identifier,
        scheduleId: row.schedule_id,
        reason: 'observed-via schedule does not exist',
      })),
    });
  }

  return blocking;
}

async function count(
  client: PrismaClient,
  fromTable: string,
  fromColumn: string,
  toTable: string,
): Promise<number> {
  return countMissing(client, fromTable, fromColumn, toTable);
}

async function countMissing(
  client: PrismaClient,
  fromTable: string,
  fromColumn: string,
  toTable: string,
): Promise<number> {
  const rows = await client.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    SELECT count(*) AS count
    FROM ${Prisma.raw(`"${fromTable}"`)} AS source
    LEFT JOIN ${Prisma.raw(`"${toTable}"`)} AS target
      ON target."${Prisma.raw(toColumnFor(toTable))}" = source."${Prisma.raw(fromColumn)}"
    WHERE target."${Prisma.raw(toColumnFor(toTable))}" IS NULL
  `);
  return Number(rows[0]?.count ?? 0);
}

function toColumnFor(table: string): string {
  switch (table) {
    case 'action_group':
      return 'group_id';
    case 'scope_schedule':
      return 'schedule_id';
    default:
      return 'group_id';
  }
}

async function placeFindings(client: PrismaClient): Promise<readonly AuditFinding[]> {
  const blocking: AuditFinding[] = [];
  const problems = [
    {
      rule: 'shared_place',
      where: Prisma.sql`"group_id" IS NOT NULL AND "event_id" IS NOT NULL`,
      reason: 'a place is claimed by two owners',
    },
    {
      rule: 'orphan_place',
      where: Prisma.sql`"group_id" IS NULL AND "event_id" IS NULL`,
      reason: 'a place has no owner',
    },
    {
      rule: 'invalid_coordinates',
      where: Prisma.sql`("latitude" IS NULL) <> ("longitude" IS NULL)
        OR "latitude" < -90 OR "latitude" > 90
        OR "longitude" < -180 OR "longitude" > 180`,
      reason: 'coordinates are incomplete or out of range',
    },
  ];

  for (const problem of problems) {
    const rows = await client.$queryRaw<{ location_id: string }[]>(Prisma.sql`
      SELECT "location_id" FROM "location_record" WHERE ${problem.where} LIMIT ${SAMPLE_LIMIT}
    `);
    const countRows = await client.$queryRaw<{ count: bigint }[]>(Prisma.sql`
      SELECT count(*) AS count FROM "location_record" WHERE ${problem.where}
    `);
    const total = Number(countRows[0]?.count ?? 0);
    if (total > 0) {
      blocking.push({
        rule: problem.rule,
        count: total,
        samples: rows.map((row) => ({ locationId: row.location_id, reason: problem.reason })),
      });
    }
  }
  return blocking;
}

async function referenceFindings(client: PrismaClient): Promise<readonly AuditFinding[]> {
  const rows = await client.$queryRaw<{ insee_code: string; department_code: string }[]>(
    Prisma.sql`
      SELECT commune."insee_code", commune."department_code"
      FROM "commune_reference" AS commune
      LEFT JOIN "department_reference" AS department
        ON department."version_id" = commune."version_id"
       AND department."code" = commune."department_code"
      WHERE department."code" IS NULL
      LIMIT ${SAMPLE_LIMIT}
    `,
  );
  const countRows = await client.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    SELECT count(*) AS count
    FROM "commune_reference" AS commune
    LEFT JOIN "department_reference" AS department
      ON department."version_id" = commune."version_id"
     AND department."code" = commune."department_code"
    WHERE department."code" IS NULL
  `);
  const total = Number(countRows[0]?.count ?? 0);
  if (total === 0) return [];
  return [
    {
      rule: 'missing_reference_parent',
      count: total,
      samples: rows.map((row) => ({
        communeId: row.insee_code,
        departmentCode: row.department_code,
        reason: 'commune has no declared department',
      })),
    },
  ];
}

async function referenceWarnings(client: PrismaClient): Promise<readonly AuditFinding[]> {
  const warnings: AuditFinding[] = [];

  const noPostal = await client.$queryRaw<{ insee_code: string }[]>(
    Prisma.sql`
      SELECT commune."insee_code"
      FROM "commune_reference" AS commune
      LEFT JOIN "commune_postal_code" AS link
        ON link."version_id" = commune."version_id" AND link."commune_id" = commune."insee_code"
      WHERE link."commune_id" IS NULL
      LIMIT ${SAMPLE_LIMIT}
    `,
  );
  const noPostalCount = await client.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    SELECT count(*) AS count
    FROM "commune_reference" AS commune
    LEFT JOIN "commune_postal_code" AS link
      ON link."version_id" = commune."version_id" AND link."commune_id" = commune."insee_code"
    WHERE link."commune_id" IS NULL
  `);
  if (Number(noPostalCount[0]?.count ?? 0) > 0) {
    warnings.push({
      rule: 'no_postal_code',
      count: Number(noPostalCount[0]?.count ?? 0),
      samples: noPostal.map((row) => ({ communeId: row.insee_code })),
    });
  }

  const constituency = await client.$queryRaw<{ count: bigint }[]>(Prisma.sql`
    SELECT count(*) AS count FROM "constituency_reference"
  `);
  if (Number(constituency[0]?.count ?? 0) === 0) {
    warnings.push({ rule: 'empty_constituency_reference', count: 0, samples: [] });
  }

  return warnings;
}

export async function auditDatabase(client: PrismaClient): Promise<MigrationAuditReport> {
  const inventory = await loadRelationshipInventory(client);
  const [scopeFindings, places, references, warnings] = await Promise.all([
    scopeIntegrityFindings(client),
    placeFindings(client),
    referenceFindings(client),
    referenceWarnings(client),
  ]);

  const counts = await client.$queryRaw<
    { groups: bigint; event_scopes: bigint; places: bigint; map_observations: bigint }[]
  >(Prisma.sql`
    SELECT
      (SELECT count(*) FROM "action_group") AS groups,
      (SELECT count(*) FROM "event_scope") AS event_scopes,
      (SELECT count(*) FROM "location_record") AS places,
      (SELECT count(*) FROM "map_event_observation") AS map_observations
  `);

  const databaseRows = await client.$queryRaw<{ database: string }[]>(
    Prisma.sql`SELECT current_database() AS database`,
  );

  return {
    generatedAt: new Date().toISOString(),
    database: databaseRows[0]?.database ?? 'unknown',
    blocking: [
      ...validateRelationshipInventory(inventory),
      ...scopeFindings,
      ...places,
      ...references,
    ],
    warnings,
    counts: {
      groups: Number(counts[0]?.groups ?? 0),
      eventScopes: Number(counts[0]?.event_scopes ?? 0),
      places: Number(counts[0]?.places ?? 0),
      mapObservations: Number(counts[0]?.map_observations ?? 0),
    },
    relationships: inventory.relationships.map(
      (relationship) =>
        `${relationship.fromTable}.${relationship.fromColumn} -> ${relationship.toTable}.${relationship.toColumn}`,
    ),
  };
}

/** `2` when an operator decision is required, `0` when the migration may proceed. */
export function auditExitCode(report: MigrationAuditReport): 0 | 2 {
  return report.blocking.length > 0 ? 2 : 0;
}
