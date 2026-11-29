import { describe, expect, it } from 'vitest';

import {
  auditExitCode,
  validateRelationshipInventory,
  type RelationshipInventory,
} from './ingestion-migration-audit.js';

function inventory(
  relationships: RelationshipInventory['relationships'],
  tables = ['action_group', 'event_scope', 'scope_schedule', 'event_group_link'],
): RelationshipInventory {
  return {
    tables: tables.map((tableName) => ({ tableName, primaryKeyColumns: ['id'] })),
    relationships,
  };
}

describe('validateRelationshipInventory', () => {
  it('accepts a declared target and a connected link table', () => {
    const findings = validateRelationshipInventory(
      inventory([
        {
          constraintName: 'event_group_link_group_id_fkey',
          fromTable: 'event_group_link',
          fromColumn: 'group_id',
          toTable: 'action_group',
          toColumn: 'group_id',
        },
        {
          constraintName: 'event_group_link_schedule_id_fkey',
          fromTable: 'event_group_link',
          fromColumn: 'observed_via_schedule_id',
          toTable: 'scope_schedule',
          toColumn: 'schedule_id',
        },
      ]),
    );
    expect(findings).toEqual([]);
  });

  it('fails an undeclared relationship target and names it', () => {
    const findings = validateRelationshipInventory(
      inventory([
        {
          constraintName: 'event_group_link_owner_fkey',
          fromTable: 'event_group_link',
          fromColumn: 'group_id',
          toTable: 'missing_group',
          toColumn: 'group_id',
        },
      ]),
    );
    expect(findings).toContainEqual(
      expect.objectContaining({
        rule: 'undeclared_relationship_target',
        samples: [
          expect.objectContaining({
            relationship: 'event_group_link.group_id -> missing_group.group_id',
          }),
        ],
      }),
    );
  });

  it('fails an isolated link table and names it', () => {
    const findings = validateRelationshipInventory(
      inventory([], ['action_group', 'event_group_link']),
    );
    expect(findings).toContainEqual(
      expect.objectContaining({
        rule: 'isolated_link_table',
        samples: [expect.objectContaining({ table: 'event_group_link' })],
      }),
    );
  });

  it('caps samples at 50 while reporting the full count', () => {
    const relationships = Array.from({ length: 60 }, (_, index) => ({
      constraintName: `broken_${index}`,
      fromTable: 'event_group_link',
      fromColumn: 'group_id',
      toTable: `missing_${index}`,
      toColumn: 'group_id',
    }));
    const [finding] = validateRelationshipInventory(inventory(relationships));
    expect(finding?.count).toBe(60);
    expect(finding?.samples).toHaveLength(50);
  });
});

describe('auditExitCode', () => {
  const report = {
    generatedAt: '2026-11-26T00:00:00.000Z',
    database: 'actionpop',
    blocking: [],
    warnings: [],
    counts: { groups: 0, eventScopes: 0, places: 0, mapObservations: 0 },
    relationships: [],
  };

  it('returns 0 when nothing blocks', () => {
    expect(auditExitCode(report)).toBe(0);
  });

  it('returns 2 when an operator decision is required', () => {
    expect(
      auditExitCode({ ...report, blocking: [{ rule: 'shared_place', count: 1, samples: [] }] }),
    ).toBe(2);
  });
});
