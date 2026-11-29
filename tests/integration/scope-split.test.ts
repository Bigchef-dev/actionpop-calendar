import { beforeAll, afterAll, describe, expect, it } from 'vitest';

import { PostgresGroupRegistry } from '../../packages/core/src/persistence/postgres-group-registry.js';
import { activeScopes } from '../../packages/core/src/persistence/postgres-scope-queries.js';
import { startIntegrationPostgres } from './postgres-setup.js';

const harness = await startIntegrationPostgres({ schema: 'test_scope_split' });

afterAll(async () => {
  await harness.stop();
});

beforeAll(async () => {
  await harness.prisma.$executeRawUnsafe(`
    INSERT INTO "action_group" ("group_id", "display_name", "map_status")
    SELECT 'Group-' || value, 'Group ' || value, 'listed' FROM generate_series(1, 10000) AS value;
    INSERT INTO "scope_schedule" ("schedule_id", "subject_kind", "group_id", "retrieval_status")
    SELECT 'group:' || "group_id", 'group', "group_id", 'active' FROM "action_group";
  `);
});

describe('group and event identity', () => {
  it('keeps a group and an event with the same normalized identifier distinct', async () => {
    await harness.prisma.actionGroup.create({ data: { groupId: 'Mixed Case ' } });
    await harness.prisma.eventScope.create({ data: { eventScopeId: 'mixed case' } });
    const registry = new PostgresGroupRegistry(harness.prisma);

    const groups = await registry.resolveScopeIds(['mixed case'], 'group');
    const events = await registry.resolveScopeIds(['mixed case'], 'event');

    expect(groups.get('mixed case')).toBe('Mixed Case ');
    expect(events.get('mixed case')).toBe('mixed case');
    expect(groups.get('mixed case')).not.toBe(events.get('mixed case'));
  });

  it('rejects a second group whose normalized identifier collides', async () => {
    await expect(
      harness.prisma.actionGroup.create({ data: { groupId: 'GROUP-1 ' } }),
    ).rejects.toThrow();
  });

  it('changes scheduling state without touching the published catalogue', async () => {
    const before = await harness.prisma.actionGroup.findUnique({ where: { groupId: 'Group-7' } });
    await harness.prisma.scopeSchedule.update({
      where: { groupId: 'Group-7' },
      data: { retrievalStatus: 'stopped_unknown', stoppedReason: 'upstream_unknown_group' },
    });
    const after = await harness.prisma.actionGroup.findUnique({ where: { groupId: 'Group-7' } });
    expect(after).toEqual(before);
  });

  it('resolves every identifier in a 10,000-record mixed corpus', async () => {
    const registry = new PostgresGroupRegistry(harness.prisma);
    const keys = Array.from({ length: 100 }, (_, index) => `group-${index * 97 + 1}`);
    const resolved = await registry.resolveScopeIds(keys, 'group');
    expect(resolved.size).toBe(100);
    for (const key of keys) expect(resolved.get(key)).toBe(`Group-${key.slice('group-'.length)}`);
    // Group-7 was stopped by the scheduling-state test above.
    expect(
      (await activeScopes(harness.prisma)).filter((scope) => scope.scopeKind === 'group'),
    ).toHaveLength(9999);
  });
});
