import type { PrismaClient } from '@prisma/client';

import { validateAreaIdentifiers } from '../geography/group-area-validator.js';
import { PostgresGeographicReferenceRepository } from './geographic-reference-repository.js';
import {
  groupCalendar,
  type GroupAreaCriteria,
  type GroupAreaDiagnostic,
  type GroupListingItem,
  type GroupListingPaging,
  type GroupListingReader,
  type GroupListingResult,
} from '../models/group-listing.js';

/**
 * The territory listing as one indexed predicate set on the attachment columns written at
 * catalogue synchronization. No spatial work, no join fan-out: a group carries at most one
 * attachment, so it can never be returned twice.
 *
 * Rows are restricted to the active reference version, so a group whose attachment predates an
 * activation is temporarily absent rather than answered with a stale commune.
 */
export class PostgresGroupListing implements GroupListingReader {
  public constructor(private readonly prisma: PrismaClient) {}

  public async findActiveVersion(): Promise<string | null> {
    const row = await this.prisma.geographicReferenceVersion.findFirst({
      where: { status: 'active' },
      select: { version: true },
    });
    return row?.version ?? null;
  }

  public async validateArea(
    version: string,
    identifiers: { readonly department?: string; readonly communeIds?: readonly string[] },
  ): Promise<readonly GroupAreaDiagnostic[]> {
    const repository = new PostgresGeographicReferenceRepository(this.prisma);
    return await validateAreaIdentifiers(repository, version, identifiers);
  }

  public async list(
    criteria: GroupAreaCriteria,
    paging: GroupListingPaging,
  ): Promise<GroupListingResult> {
    const where = {
      // `unlisted` groups are discovered through event payloads: the map directory does not
      // list every action group, so an unlisted group that is still retrieved is eligible.
      mapStatus: { in: ['listed', 'unlisted'] },
      displayName: { not: null },
      schedule: { is: { retrievalStatus: 'active' } },
      referenceVersion: criteria.referenceVersion,
      ...(criteria.country === undefined ? {} : { countryCode: criteria.country }),
      ...(criteria.department === undefined ? {} : { departmentCode: criteria.department }),
      ...(criteria.communeIds === undefined || criteria.communeIds.length === 0
        ? {}
        : { communeId: { in: [...criteria.communeIds] } }),
      ...(criteria.certified === undefined ? {} : { certified: criteria.certified }),
    };

    const [rows, total] = await Promise.all([
      this.prisma.actionGroup.findMany({
        where,
        orderBy: [{ displayName: 'asc' }, { groupId: 'asc' }],
        skip: paging.offset,
        take: paging.limit,
        select: {
          groupId: true,
          displayName: true,
          countryCode: true,
          departmentCode: true,
          departmentName: true,
          communeId: true,
          communeName: true,
          location: { select: { latitude: true, longitude: true } },
        },
      }),
      this.prisma.actionGroup.count({ where }),
    ]);

    return {
      items: rows.flatMap((row) => (row.displayName === null ? [] : [toItem(row)])),
      total,
      limit: paging.limit,
      offset: paging.offset,
      referenceVersion: criteria.referenceVersion,
    };
  }
}

interface ListingRow {
  readonly groupId: string;
  readonly displayName: string | null;
  readonly countryCode: string | null;
  readonly departmentCode: string | null;
  readonly departmentName: string | null;
  readonly communeId: string | null;
  readonly communeName: string | null;
  readonly location: {
    readonly latitude: unknown;
    readonly longitude: unknown;
  } | null;
}

function toItem(row: ListingRow): GroupListingItem {
  return {
    id: row.groupId,
    name: row.displayName ?? '',
    countryCode: row.countryCode,
    departmentCode: row.departmentCode,
    departmentName: row.departmentName,
    communeId: row.communeId,
    communeName: row.communeName,
    latitude: toNumber(row.location?.latitude),
    longitude: toNumber(row.location?.longitude),
    calendar: groupCalendar(row.groupId),
  };
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
