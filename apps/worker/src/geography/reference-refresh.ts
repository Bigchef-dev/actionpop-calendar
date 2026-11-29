import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  buildReferenceIndex,
  hasBlockingDiagnostics,
  parseCommuneCsvLines,
  parseConstituencyGeoJson,
  validateReference,
  type ConstituencyReferenceRecord,
  type Diagnostic,
} from '@actionpop/core';

import type { PostgresGeographicReferenceWriter } from '@actionpop/core';
import { readEpciSnapshot } from './epci-snapshot.js';

export interface RefreshGeographicReferenceInput {
  communesPath: string;
  source: string;
  publicationDate: string;
  license: string;
  minimumCommuneCount?: number;
  /** Optional dedicated EPCI export; without it the intercommunal reference is derived. */
  epciPath?: string;
  /**
   * Official "liste des groupements" export: the authority for territory identity and
   * nature. Membership is joined from the commune dataset on the SIREN.
   */
  epciGroupementsPath?: string;
  /**
   * Official legislative-constituency GeoJSON export. Constituencies whose department is
   * absent from the commune dataset are skipped with a warning: the reference never
   * invents a parent it does not have (diaspora constituencies use pseudo-departments).
   */
  constituenciesPath?: string;
}

export interface RefreshGeographicReferenceResult {
  version: string;
  status: 'staged' | 'active' | 'rejected';
  diagnostics: Diagnostic[];
  counts: {
    communes: number;
    departments: number;
    epcis: number;
    memberships: number;
    constituencies: number;
  };
}

export async function refreshGeographicReference(
  input: RefreshGeographicReferenceInput,
  writer: PostgresGeographicReferenceWriter,
): Promise<RefreshGeographicReferenceResult> {
  const content = await readFile(input.communesPath, 'utf8');
  const parsed = parseCommuneCsvLines(content.split(/\r?\n/));
  const index = buildReferenceIndex(parsed.rows);
  const diagnostics = validateReference({
    index,
    source: input.source,
    publicationDate: input.publicationDate,
    license: input.license,
    parseErrors: parsed.errors,
    ...(input.minimumCommuneCount === undefined
      ? {}
      : { minimumCommuneCount: input.minimumCommuneCount }),
  });

  const territory = await readEpciSnapshot(input, parsed.rows);
  diagnostics.push(...territory.diagnostics);

  const constituencies = await readConstituencies(input, index);
  diagnostics.push(...constituencies.diagnostics);

  // The intercommunal membership is part of the snapshot: a reference imported before the
  // territories existed must be replaced, not skipped as already staged.
  // Hash every part of the snapshot, constituencies included: a version that ignored them
  // would keep the same id when a constituency export is added and the staged rows would be
  // skipped as already present.
  const constituencyChecksum = createHash('sha256')
    .update(
      constituencies.rows.map((row) => `${row.departmentCode}:${row.code}:${row.name}`).join('\n'),
    )
    .digest('hex');
  const snapshotChecksum = createHash('sha256')
    .update(`${index.checksum}:${territory.checksum}:${constituencyChecksum}`)
    .digest('hex');
  const version = buildVersionId(input.publicationDate, snapshotChecksum);
  const epcis = territory.references.map((reference) => ({ ...reference, versionId: version }));
  const epciMemberships = territory.memberships.map((membership) => ({
    ...membership,
    versionId: version,
  }));

  const counts = {
    communes: index.communes.length,
    departments: index.departments.length,
    epcis: epcis.length,
    memberships: epciMemberships.length,
    constituencies: constituencies.rows.length,
  };

  if (hasBlockingDiagnostics(diagnostics)) {
    return { version, status: 'rejected', diagnostics, counts };
  }

  await writer.stage({
    version,
    source: input.source,
    publicationDate: input.publicationDate,
    license: input.license,
    index,
    epcis,
    epciMemberships,
    constituencies: constituencies.rows.map((constituency) => ({
      ...constituency,
      versionId: version,
    })),
  });

  const activation = await writer.activate(version);
  if (activation.status === 'retryable') {
    return { version, status: 'staged', diagnostics: activation.diagnostics, counts };
  }

  return { version, status: 'active', diagnostics, counts };
}

interface ConstituencyReadResult {
  rows: readonly ConstituencyReferenceRecord[];
  diagnostics: readonly Diagnostic[];
}

/**
 * Reads the constituency export and keeps only the constituencies whose department exists
 * in this reference version. A missing file simply yields no constituency rows.
 */
async function readConstituencies(
  input: RefreshGeographicReferenceInput,
  index: { departments: readonly { code: string }[] },
): Promise<ConstituencyReadResult> {
  if (input.constituenciesPath === undefined || input.constituenciesPath.trim() === '') {
    return { rows: [], diagnostics: [] };
  }

  let content: string;
  try {
    content = await readFile(input.constituenciesPath, 'utf8');
  } catch (error) {
    return {
      rows: [],
      diagnostics: [
        {
          code: 'constituency_source_unreadable',
          field: 'constituencies',
          message: `cannot read ${input.constituenciesPath}: ${(error as Error).message}`,
          severity: 'error',
        },
      ],
    };
  }

  const parsed = parseConstituencyGeoJson(content);
  const departments = new Set(index.departments.map((department) => department.code));
  const rows = parsed.rows.filter((constituency) => departments.has(constituency.departmentCode));
  const orphanDepartments = [
    ...new Set(
      parsed.rows
        .filter((constituency) => !departments.has(constituency.departmentCode))
        .map((constituency) => constituency.departmentCode),
    ),
  ].sort();

  const diagnostics: Diagnostic[] = parsed.errors.map((message) => ({
    code: 'constituency_source_invalid',
    field: 'constituencies',
    message,
    severity: 'warning',
  }));
  if (orphanDepartments.length > 0) {
    diagnostics.push({
      code: 'constituency_department_unknown',
      field: 'constituencies',
      message: `skipped constituencies for departments absent from the reference: ${orphanDepartments.join(', ')}`,
      severity: 'warning',
    });
  }

  return { rows, diagnostics };
}

export function buildVersionId(publicationDate: string, checksum: string): string {
  return `communes-${publicationDate.replace(/[^0-9A-Za-z]/g, '')}-${checksum.slice(0, 12)}`;
}
