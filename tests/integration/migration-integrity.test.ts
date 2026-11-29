import { afterAll, describe, expect, it } from 'vitest';

import {
  auditDatabase,
  auditExitCode,
} from '../../packages/core/src/persistence/ingestion-migration-audit.js';
import { startIntegrationPostgres } from './postgres-setup.js';

const harness = await startIntegrationPostgres({ schema: 'test_migration_integrity' });

afterAll(async () => {
  await harness.stop();
});

describe('migration integrity audit', () => {
  it('accepts a migrated schema and reports every relationship', async () => {
    const report = await auditDatabase(harness.prisma);
    expect(report.blocking).toEqual([]);
    expect(auditExitCode(report)).toBe(0);
    expect(report.relationships.length).toBeGreaterThan(25);
    expect(report.relationships).toContain('event_group_link.group_id -> action_group.group_id');
    expect(report.counts).toEqual({ groups: 0, eventScopes: 0, places: 0, mapObservations: 0 });
  });

  it('rejects a group-event link that points at an event scope', async () => {
    await harness.prisma.eventRecord.create({
      data: {
        sourceEventId: 'event-cross-kind',
        startTime: new Date('2026-11-26T10:00:00.000Z'),
        endTime: new Date('2026-11-26T12:00:00.000Z'),
        summary: 'Cross kind',
      },
    });
    await harness.prisma.eventScope.create({ data: { eventScopeId: 'event-scope-x' } });
    await harness.prisma.scopeSchedule.create({
      data: {
        scheduleId: 'event:event-scope-x',
        subjectKind: 'event',
        eventScopeId: 'event-scope-x',
      },
    });

    await expect(
      harness.prisma.$executeRawUnsafe(`
        INSERT INTO "event_group_link" ("event_id", "group_id", "observed_via_schedule_id")
        VALUES ('event-cross-kind', 'event-scope-x', 'event:event-scope-x')
      `),
    ).rejects.toThrow();

    const report = await auditDatabase(harness.prisma);
    expect(report.blocking).toEqual([]);
  });
});
