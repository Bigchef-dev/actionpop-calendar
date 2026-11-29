import { afterAll, describe, expect, it } from 'vitest';

import { auditDatabase } from '../../packages/core/src/persistence/ingestion-migration-audit.js';
import { startIntegrationPostgres } from './postgres-setup.js';

const harness = await startIntegrationPostgres({ schema: 'test_migration_report' });

afterAll(async () => {
  await harness.stop();
});

describe('migration audit report', () => {
  it('reports every blocked row with an identifier and a reason, without deleting data', async () => {
    await harness.prisma.actionGroup.create({ data: { groupId: 'group-shared' } });
    await harness.prisma.eventRecord.create({
      data: {
        sourceEventId: 'event-shared',
        startTime: new Date('2026-11-26T10:00:00.000Z'),
        endTime: new Date('2026-11-26T12:00:00.000Z'),
        summary: 'Shared place',
      },
    });

    // The constraints are the model's guarantee; dropping them simulates a legacy row
    // that predates the invariant and must be reported rather than silently repaired.
    await harness.prisma.$executeRawUnsafe(
      'ALTER TABLE "location_record" DROP CONSTRAINT "location_record_one_owner_check"',
    );
    await harness.prisma.$executeRawUnsafe(
      'ALTER TABLE "location_record" DROP CONSTRAINT "location_record_coordinates_pair_check"',
    );
    await harness.prisma.$executeRawUnsafe(`
      INSERT INTO "location_record" ("location_id", "group_id", "event_id", "zip", "city", "latitude")
      VALUES ('legacy-shared', 'group-shared', 'event-shared', '69001', 'Lyon', 45.7);
      INSERT INTO "location_record" ("location_id") VALUES ('legacy-orphan');
    `);

    const before = await harness.prisma.$queryRawUnsafe<{ count: bigint }[]>(
      'SELECT count(*) AS count FROM "location_record"',
    );
    const report = await auditDatabase(harness.prisma);
    const after = await harness.prisma.$queryRawUnsafe<{ count: bigint }[]>(
      'SELECT count(*) AS count FROM "location_record"',
    );

    expect(report.blocking.map((finding) => finding.rule)).toEqual(
      expect.arrayContaining(['shared_place', 'invalid_coordinates']),
    );
    const shared = report.blocking.find((finding) => finding.rule === 'shared_place');
    expect(shared?.samples[0]).toMatchObject({
      locationId: 'legacy-shared',
      reason: 'a place is claimed by two owners',
    });
    expect(Number(before[0]?.count)).toBe(Number(after[0]?.count));
    expect(Number(before[0]?.count)).toBe(2);
  });
});
