import { describe, expect, it } from 'vitest';

import { parseConstituencyGeoJson } from './constituency-geojson.js';

function feature(properties: Record<string, unknown>) {
  return { type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [] } };
}

describe('parseConstituencyGeoJson', () => {
  it('reads the administrative identity and drops the geometry', () => {
    const result = parseConstituencyGeoJson(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          feature({
            codeDepartement: '01',
            codeCirconscription: '0104',
            nomCirconscription: '4ème circonscription',
          }),
        ],
      }),
    );

    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      { code: '0104', name: '4ème circonscription', departmentCode: '01' },
    ]);
  });

  it('keeps one row when a constituency is published as several parts', () => {
    const properties = {
      codeDepartement: '01',
      codeCirconscription: '0104',
      nomCirconscription: '4ème circonscription',
    };
    const result = parseConstituencyGeoJson(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [feature(properties), feature(properties)],
      }),
    );

    expect(result.rows).toHaveLength(1);
  });

  it('reports features that miss an identifier instead of inventing one', () => {
    const result = parseConstituencyGeoJson(
      JSON.stringify({
        type: 'FeatureCollection',
        features: [feature({ codeDepartement: '01', nomCirconscription: 'Sans code' })],
      }),
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('codeCirconscription');
  });

  it('rejects a payload that is not a FeatureCollection', () => {
    expect(parseConstituencyGeoJson('{"type":"Polygon"}').errors).toEqual([
      'the GeoJSON is not a FeatureCollection',
    ]);
    expect(parseConstituencyGeoJson('not json').errors[0]).toContain('invalid GeoJSON');
  });
});
