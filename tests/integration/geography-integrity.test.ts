import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PostgresGeographicReferenceRepository } from '../../packages/core/src/persistence/geographic-reference-repository.js';
import { startIntegrationPostgres } from './postgres-setup.js';
import { seedCommune } from './reference-fixtures.js';

const VERSION = 'communes-20260101-geography';
const harness = await startIntegrationPostgres({ schema: 'test_geography_integrity' });
const repository = new PostgresGeographicReferenceRepository(harness.prisma);

beforeAll(async () => {
  await harness.prisma.geographicReferenceVersion.create({
    data: {
      version: VERSION,
      status: 'active',
      source: 'fixture',
      publicationDate: '2026-01-01',
      ingestedAt: new Date(),
      license: 'Licence Ouverte 2.0',
      checksum: 'fixture',
    },
  });
  await harness.prisma.departmentReference.create({
    data: { versionId: VERSION, code: '75', name: 'Paris', communeCount: 2 },
  });
  await harness.prisma.departmentReference.create({
    data: { versionId: VERSION, code: '69', name: 'Rhône', communeCount: 1 },
  });
  await seedCommune(harness.prisma, {
    versionId: VERSION,
    inseeCode: '75056',
    name: 'Paris',
    normalizedName: 'paris',
    pronounFreeNormalizedName: 'paris',
    postalCodes: ['75001', '75002', '75003'],
    departmentCode: '75',
  });
  await seedCommune(harness.prisma, {
    versionId: VERSION,
    inseeCode: '69123',
    name: 'Lyon',
    normalizedName: 'lyon',
    pronounFreeNormalizedName: 'lyon',
    postalCodes: ['69001'],
    departmentCode: '69',
  });
  await seedCommune(harness.prisma, {
    versionId: VERSION,
    inseeCode: '69124',
    name: 'Villeurbanne',
    normalizedName: 'villeurbanne',
    pronounFreeNormalizedName: 'villeurbanne',
    postalCodes: ['69001'],
    departmentCode: '69',
  });
});

afterAll(async () => {
  await harness.stop();
});

describe('administrative reference integrity', () => {
  it('keeps several postal codes on one commune and resolves each one', async () => {
    const paris = await repository.findCommunesByCodes(VERSION, ['75056']);
    expect(paris[0]?.postalCodes).toEqual(['75001', '75002', '75003']);

    for (const postalCode of ['75001', '75002', '75003']) {
      const communes = await repository.findCommunesByPostalCode(VERSION, postalCode);
      expect(communes.map((commune) => commune.inseeCode)).toEqual(['75056']);
    }
  });

  it('resolves every commune sharing one postal code', async () => {
    const communes = await repository.findCommunesByPostalCode(VERSION, '69001');
    expect(communes.map((commune) => commune.inseeCode).sort()).toEqual(['69123', '69124']);
  });

  it('keeps a commune without an intercommunal authority valid', async () => {
    const communes = await repository.findCommunesByCodes(VERSION, ['69124']);
    expect(communes).toHaveLength(1);
    expect(
      await harness.prisma.epciMembership.count({
        where: { versionId: VERSION, communeId: '69124' },
      }),
    ).toBe(0);
  });

  it('allows at most one constituency per event and version', async () => {
    await harness.prisma.constituencyReference.create({
      data: {
        versionId: VERSION,
        code: '7501',
        name: 'Première circonscription',
        departmentCode: '75',
      },
    });
    await harness.prisma.eventRecord.create({
      data: {
        sourceEventId: 'event-geography',
        startTime: new Date('2026-11-26T10:00:00.000Z'),
        endTime: new Date('2026-11-26T12:00:00.000Z'),
        summary: 'Geography',
      },
    });
    await harness.prisma.eventConstituencyLink.create({
      data: { eventId: 'event-geography', versionId: VERSION, constituencyCode: '7501' },
    });

    await expect(
      harness.prisma.eventConstituencyLink.create({
        data: { eventId: 'event-geography', versionId: VERSION, constituencyCode: '7501' },
      }),
    ).rejects.toThrow();
  });

  it('keeps a historical link when no active version remains', async () => {
    await harness.prisma.constituencyReference.create({
      data: {
        versionId: VERSION,
        code: '7502',
        name: 'Deuxième circonscription',
        departmentCode: '75',
      },
    });
    await harness.prisma.eventRecord.create({
      data: {
        sourceEventId: 'event-historical',
        startTime: new Date('2026-11-26T10:00:00.000Z'),
        endTime: new Date('2026-11-26T12:00:00.000Z'),
        summary: 'Historical',
      },
    });
    await harness.prisma.eventConstituencyLink.create({
      data: { eventId: 'event-historical', versionId: VERSION, constituencyCode: '7502' },
    });
    await harness.prisma.geographicReferenceVersion.update({
      where: { version: VERSION },
      data: { status: 'superseded' },
    });

    expect(await repository.findActiveVersion()).toBeNull();
    expect(
      await harness.prisma.eventConstituencyLink.count({
        where: { eventId: 'event-historical', versionId: VERSION },
      }),
    ).toBe(1);

    await harness.prisma.geographicReferenceVersion.update({
      where: { version: VERSION },
      data: { status: 'active' },
    });
  });

  it('rejects a reference link that mixes two versions', async () => {
    const other = `${VERSION}-other`;
    await harness.prisma.geographicReferenceVersion.create({
      data: {
        version: other,
        status: 'superseded',
        source: 'fixture',
        publicationDate: '2026-02-01',
        ingestedAt: new Date(),
        license: 'Licence Ouverte 2.0',
        checksum: 'fixture-2',
      },
    });
    await expect(
      harness.prisma.eventConstituencyLink.create({
        data: { eventId: 'event-geography', versionId: other, constituencyCode: '7501' },
      }),
    ).rejects.toThrow();
  });
});
