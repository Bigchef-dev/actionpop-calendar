/**
 * Legislative constituencies from the official GeoJSON export. Only the administrative
 * identity is imported: the geometry stays in the source file.
 */
export interface ConstituencyRecord {
  code: string;
  name: string;
  departmentCode: string;
}

export interface ConstituencyParseResult {
  rows: ConstituencyRecord[];
  errors: string[];
}

interface ConstituencyProperties {
  readonly codeDepartement?: unknown;
  readonly codeCirconscription?: unknown;
  readonly nomCirconscription?: unknown;
}

export function parseConstituencyGeoJson(text: string): ConstituencyParseResult {
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch (error) {
    return { rows: [], errors: [`invalid GeoJSON: ${(error as Error).message}`] };
  }

  const features = (payload as { features?: unknown }).features;
  if (!Array.isArray(features)) {
    return { rows: [], errors: ['the GeoJSON is not a FeatureCollection'] };
  }

  const errors: string[] = [];
  const byIdentity = new Map<string, ConstituencyRecord>();

  for (const [index, feature] of features.entries()) {
    const properties = (feature as { properties?: ConstituencyProperties }).properties;
    if (properties === undefined || properties === null) {
      errors.push(`feature ${index}: missing properties`);
      continue;
    }
    const code = asText(properties.codeCirconscription);
    const departmentCode = asText(properties.codeDepartement);
    const name = asText(properties.nomCirconscription);
    if (code === undefined || departmentCode === undefined || name === undefined) {
      errors.push(
        `feature ${index}: missing codeCirconscription, codeDepartement or nomCirconscription`,
      );
      continue;
    }
    // One constituency may be published as several polygon parts.
    const identity = `${departmentCode}:${code}`;
    if (!byIdentity.has(identity)) byIdentity.set(identity, { code, name, departmentCode });
  }

  const rows = [...byIdentity.values()].sort(
    (left, right) =>
      left.departmentCode.localeCompare(right.departmentCode) ||
      left.code.localeCompare(right.code),
  );
  return { rows, errors };
}

function asText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}
