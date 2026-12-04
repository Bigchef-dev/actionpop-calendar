import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { activeScopes } from '../../packages/core/src/persistence/postgres-scope-queries.js';
import { startIntegrationPostgres } from './postgres-setup.js';

/**
 * The four public read shapes behind `/events`, `/groups`, `/calendar.ics` and
 * `/search/subjects`, measured on a fixed corpus. The baseline is captured before the
 * model change (`UPDATE_PERF_BASELINE=1`); the gate allows the larger of +5% p95 or
 * +10 ms, per plan R8.
 */
const BASELINE_PATH = fileURLToPath(new URL('./performance-baseline.json', import.meta.url));
const ROWS = 2000;
const ITERATIONS = 20;
const WARMUP_ITERATIONS = 3;

const harness = await startIntegrationPostgres({ schema: 'test_performance_regression' });

beforeAll(async () => {
  await harness.prisma.$executeRawUnsafe(`
    INSERT INTO "action_group" ("group_id", "display_name", "map_status", "department_code", "commune_id", "reference_version", "geographic_status")
    SELECT 'perf-group-' || value, 'Perf group ' || value, 'listed', '69', '69123', 'v1', 'resolved'
    FROM generate_series(1, ${ROWS}) AS value;
    INSERT INTO "scope_schedule" ("schedule_id", "subject_kind", "group_id", "retrieval_status")
    SELECT 'group:' || "group_id", 'group', "group_id", 'active' FROM "action_group";
    INSERT INTO "event_record" ("source_event_id", "start_time", "end_time", "summary", "updated_at", "commune_id", "department_code")
    SELECT 'perf-event-' || value, now(), now() + interval '1 hour', 'Perf event ' || value, now(), '69123', '69'
    FROM generate_series(1, ${ROWS}) AS value;
    INSERT INTO "location_record" ("location_id", "event_id", "zip", "city", "latitude", "longitude")
    SELECT 'event:' || "source_event_id", "source_event_id", '69001', 'Lyon', 45.76, 4.85
    FROM "event_record";
  `);
});

afterAll(async () => {
  await harness.stop();
});

type Samples = Record<'groups' | 'events' | 'schedules' | 'search', number[]>;

function emptySamples(): Samples {
  return { groups: [], events: [], schedules: [], search: [] };
}

async function sampleOnce(samples: Samples): Promise<void> {
  let started = performance.now();
  await harness.prisma.actionGroup.findMany({
    where: {
      mapStatus: 'listed',
      referenceVersion: 'v1',
      departmentCode: '69',
      schedule: { is: { retrievalStatus: 'active' } },
    },
    take: 50,
    orderBy: { displayName: 'asc' },
    select: {
      groupId: true,
      displayName: true,
      location: { select: { latitude: true, longitude: true } },
    },
  });
  samples.groups.push(performance.now() - started);

  started = performance.now();
  await harness.prisma.eventRecord.findMany({
    where: { departmentCode: '69', endTime: { gte: new Date(0) } },
    take: 50,
    orderBy: { startTime: 'asc' },
    select: { sourceEventId: true, location: { select: { latitude: true, longitude: true } } },
  });
  samples.events.push(performance.now() - started);

  started = performance.now();
  await activeScopes(harness.prisma);
  samples.schedules.push(performance.now() - started);

  started = performance.now();
  await harness.prisma.actionGroup.findMany({
    where: { displayName: { contains: 'Perf group 1' } },
    take: 20,
    select: { groupId: true, displayName: true },
  });
  samples.search.push(performance.now() - started);
}

async function percentile95(): Promise<Record<string, number>> {
  // The first pass pays pool, plan-cache and JIT warm-up; sampling it would report
  // cold-start latency in the tail instead of the steady state the gate targets.
  for (let index = 0; index < WARMUP_ITERATIONS; index += 1) {
    await sampleOnce(emptySamples());
  }

  const samples = emptySamples();
  for (let index = 0; index < ITERATIONS; index += 1) {
    await sampleOnce(samples);
  }

  const p95 = (values: number[]) => {
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  };
  return {
    groups: p95(samples.groups),
    events: p95(samples.events),
    schedules: p95(samples.schedules),
    search: p95(samples.search),
  };
}

describe('public read performance', () => {
  it('stays within the recorded baseline gate', async () => {
    const measured = await percentile95();

    if (process.env.UPDATE_PERF_BASELINE === '1') {
      await writeFile(
        BASELINE_PATH,
        `${JSON.stringify({ capturedAt: new Date().toISOString(), rows: ROWS, iterated: ITERATIONS, p95: measured }, null, 2)}\n`,
      );
      return;
    }

    const baseline = JSON.parse(await readFile(BASELINE_PATH, 'utf8')) as {
      p95: Record<string, number>;
    };
    for (const [surface, value] of Object.entries(measured)) {
      const reference = baseline.p95[surface] ?? 0;
      const gate = Math.max(reference * 1.05, reference + 10);
      expect(
        value,
        `${surface} p95 ${value.toFixed(1)}ms > gate ${gate.toFixed(1)}ms`,
      ).toBeLessThanOrEqual(gate);
    }
  });
});
