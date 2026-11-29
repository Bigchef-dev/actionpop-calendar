#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { config } from 'dotenv';

config({ path: resolve(process.cwd(), '.env'), override: false, quiet: true });
config({ path: resolve(process.cwd(), '.env.local'), override: true, quiet: true });

const MODEL_PATH = resolve(process.cwd(), 'docs/data-oriented.mmd');
const IGNORED_TABLES = new Set(['_prisma_migrations']);

function parseModel(text) {
  const entities = new Set();
  const relationships = new Set();
  for (const line of text.split(/\r?\n/)) {
    const entity = /^\s*([A-Z][A-Z0-9_]*)\s*\{\s*$/.exec(line);
    if (entity !== null) entities.add(entity[1]);
    const relationship = /^\s*([A-Z][A-Z0-9_]*)\s+[|}o][|o{}-]*\s+([A-Z][A-Z0-9_]*)\s*:/.exec(line);
    if (relationship !== null) relationships.add(pairKey(relationship[1], relationship[2]));
  }
  return { entities, relationships };
}

function pairKey(left, right) {
  return [left.toUpperCase(), right.toUpperCase()].sort().join('|');
}

function tableName(entity) {
  return entity.toLowerCase();
}

async function main() {
  let client;
  try {
    const [{ createPostgresClient, closePostgres }, { loadRelationshipInventory }] =
      await Promise.all([
        import('../packages/core/dist/infrastructure/postgres.js'),
        import('../packages/core/dist/persistence/ingestion-migration-audit.js'),
      ]);
    const model = parseModel(await readFile(MODEL_PATH, 'utf8'));
    client = createPostgresClient();
    const inventory = await loadRelationshipInventory(client);
    await closePostgres(client);
    client = undefined;

    const tables = new Set(
      inventory.tables.map((table) => table.tableName).filter((name) => !IGNORED_TABLES.has(name)),
    );
    const problems = [];

    for (const entity of model.entities) {
      if (!tables.has(tableName(entity))) {
        problems.push(`documented entity ${entity} has no declared table`);
      }
    }
    for (const table of tables) {
      const entity = table.toUpperCase();
      if (!model.entities.has(entity)) {
        problems.push(`table ${table} is not declared in the documented model`);
      }
    }

    const databaseRelationships = new Set(
      inventory.relationships
        .filter(
          (relationship) =>
            !IGNORED_TABLES.has(relationship.fromTable) &&
            !IGNORED_TABLES.has(relationship.toTable),
        )
        .map((relationship) => pairKey(relationship.fromTable, relationship.toTable)),
    );
    for (const relationship of databaseRelationships) {
      if (!model.relationships.has(relationship)) {
        problems.push(
          `relationship ${relationship.replace('|', ' -> ')} exists only in the implementation`,
        );
      }
    }
    for (const relationship of model.relationships) {
      if (!databaseRelationships.has(relationship)) {
        problems.push(
          `documented relationship ${relationship.replace('|', ' -> ')} has no foreign key`,
        );
      }
    }

    if (problems.length > 0) {
      for (const problem of problems) process.stderr.write(`${problem}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(
      `model parity ok: ${model.entities.size} entities, ${model.relationships.size} relationships\n`,
    );
  } catch (error) {
    if (client !== undefined) {
      const { closePostgres } = await import('../packages/core/dist/infrastructure/postgres.js');
      await closePostgres(client).catch(() => undefined);
    }
    process.stderr.write(
      `model parity check failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

await main();
