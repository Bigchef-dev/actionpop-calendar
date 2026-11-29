import type { PrismaClient } from '@prisma/client';

export interface CommuneFixture {
  readonly versionId: string;
  readonly inseeCode: string;
  readonly name: string;
  readonly normalizedName: string;
  readonly pronounFreeNormalizedName: string;
  readonly departmentCode: string;
  readonly regionCode?: string;
  readonly population?: number;
  readonly postalCodes: readonly string[];
}

/** Seeds a commune and its explicit many-to-many postal-code links. */
export async function seedCommune(client: PrismaClient, fixture: CommuneFixture): Promise<void> {
  const { postalCodes, ...commune } = fixture;
  await client.communeReference.create({ data: commune });
  if (postalCodes.length === 0) return;
  await client.postalCodeReference.createMany({
    data: [...new Set(postalCodes)].map((code) => ({ versionId: fixture.versionId, code })),
    skipDuplicates: true,
  });
  await client.communePostalCode.createMany({
    data: postalCodes.map((postalCode) => ({
      versionId: fixture.versionId,
      communeId: fixture.inseeCode,
      postalCode,
    })),
    skipDuplicates: true,
  });
}

export async function seedCommunes(
  client: PrismaClient,
  fixtures: readonly CommuneFixture[],
): Promise<void> {
  for (const fixture of fixtures) await seedCommune(client, fixture);
}
