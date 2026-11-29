import type { Prisma, PrismaClient } from '@prisma/client';

import { STAGE_TRANSACTION_TIMEOUT_MS } from '../config/defaults.config.js';
import type { IndexedReference } from '../geography/commune-name-index.js';
import type { Diagnostic } from '../geography/reference-types.js';
import type { EpciMembershipRecord, EpciReferenceRecord } from '../geography/epci-reference.js';
import type { ConstituencyReferenceRecord } from '../geography/reference-types.js';

export interface StageReferenceInput {
  version: string;
  source: string;
  publicationDate: string;
  license: string;
  index: IndexedReference;
  epcis?: readonly EpciReferenceRecord[];
  epciMemberships?: readonly EpciMembershipRecord[];
  constituencies?: readonly ConstituencyReferenceRecord[];
}

export type ActivationResult =
  { status: 'active' } | { status: 'retryable'; diagnostics: Diagnostic[] };

const BATCH_SIZE = 1000;

export class PostgresGeographicReferenceWriter {
  public constructor(private readonly prisma: PrismaClient) {}

  public async stage(input: StageReferenceInput): Promise<void> {
    const existing = await this.prisma.geographicReferenceVersion.findUnique({
      where: { version: input.version },
    });
    if (existing !== null) return;

    const stageAll = async (transaction: Prisma.TransactionClient): Promise<void> => {
      await transaction.geographicReferenceVersion.create({
        data: {
          version: input.version,
          status: 'staged',
          source: input.source,
          publicationDate: input.publicationDate,
          ingestedAt: new Date(),
          license: input.license,
          communeCount: input.index.communes.length,
          departmentCount: input.index.departments.length,
          checksum: input.index.checksum,
          validationErrors: [],
        },
      });

      for (const chunk of chunked(input.index.departments, BATCH_SIZE)) {
        await transaction.departmentReference.createMany({
          data: chunk.map((department) => ({
            versionId: input.version,
            code: department.code,
            name: department.name,
            communeCount: department.communeCount,
          })),
        });
      }

      for (const chunk of chunked(input.index.communes, BATCH_SIZE)) {
        await transaction.communeReference.createMany({
          data: chunk.map((commune) => ({
            versionId: input.version,
            inseeCode: commune.inseeCode,
            name: commune.name,
            normalizedName: commune.normalizedName,
            pronounFreeNormalizedName: commune.pronounFreeNormalizedName,
            departmentCode: commune.departmentCode,
            ...(commune.population === undefined ? {} : { population: commune.population }),
          })),
        });
      }

      const postalCodes = [
        ...new Set(input.index.communes.flatMap((commune) => commune.postalCodes)),
      ].sort();
      for (const chunk of chunked(postalCodes, BATCH_SIZE)) {
        await transaction.postalCodeReference.createMany({
          data: chunk.map((code) => ({ versionId: input.version, code })),
        });
      }

      const links = input.index.communes.flatMap((commune) =>
        commune.postalCodes.map((postalCode) => ({
          versionId: input.version,
          communeId: commune.inseeCode,
          postalCode,
        })),
      );
      for (const chunk of chunked(links, BATCH_SIZE)) {
        await transaction.communePostalCode.createMany({ data: chunk });
      }

      if (input.epcis !== undefined && input.epcis.length > 0) {
        await transaction.epciReference.createMany({
          data: input.epcis.map((epci) => ({
            versionId: input.version,
            epciId: epci.id,
            name: epci.name,
            normalizedName: epci.normalizedName,
            kind: epci.kind,
            departmentCodes: [...epci.departmentCodes],
            active: epci.active,
          })),
        });
      }
      if (input.constituencies !== undefined && input.constituencies.length > 0) {
        for (const chunk of chunked([...input.constituencies], BATCH_SIZE)) {
          await transaction.constituencyReference.createMany({
            data: chunk.map((constituency) => ({
              versionId: input.version,
              code: constituency.code,
              name: constituency.name,
              departmentCode: constituency.departmentCode,
            })),
          });
        }
      }

      if (input.epciMemberships !== undefined && input.epciMemberships.length > 0) {
        await transaction.epciMembership.createMany({
          data: input.epciMemberships.map((membership) => ({
            versionId: input.version,
            epciId: membership.epciId,
            communeId: membership.communeId,
            quality: membership.quality,
          })),
        });
      }
    };

    await this.prisma.$transaction(stageAll, { timeout: STAGE_TRANSACTION_TIMEOUT_MS });
  }

  public async activate(version: string): Promise<ActivationResult> {
    try {
      await this.prisma.$transaction(async (transaction) => {
        await transaction.geographicReferenceVersion.updateMany({
          where: { status: 'active' },
          data: { status: 'superseded' },
        });
        await transaction.geographicReferenceVersion.update({
          where: { version },
          data: { status: 'active' },
        });
      });
      return { status: 'active' };
    } catch (error) {
      return { status: 'retryable', diagnostics: [activationFailure(error)] };
    }
  }

  public async reject(version: string, diagnostics: Diagnostic[]): Promise<void> {
    await this.prisma.geographicReferenceVersion.update({
      where: { version },
      data: {
        status: 'rejected',
        validationErrors: JSON.parse(JSON.stringify(diagnostics)),
      },
    });
  }
}

function chunked<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

function activationFailure(error: unknown): Diagnostic {
  const message = error instanceof Error ? error.message : 'activation failed';
  const isUniqueViolation =
    message.includes('geographic_reference_version_one_active') ||
    message.includes('Unique constraint');
  return {
    code: isUniqueViolation ? 'reference_activation_conflict' : 'reference_activation_failed',
    field: 'geographic_reference_version.status',
    message,
    severity: 'error',
  };
}
