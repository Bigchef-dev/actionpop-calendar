#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { config } from 'dotenv';

config({ path: resolve(process.cwd(), '.env'), override: false, quiet: true });
config({ path: resolve(process.cwd(), '.env.local'), override: true, quiet: true });

function parseArgs(argv) {
  const options = { json: false, output: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') options.json = true;
    else if (argument === '--output') {
      options.output = argv[index + 1];
      index += 1;
    } else if (argument.startsWith('--output=')) {
      options.output = argument.slice('--output='.length);
    } else {
      throw new Error(`unknown argument "${argument}"`);
    }
  }
  return options;
}

function humanReport(report, write) {
  write(`Migration audit — ${report.database} at ${report.generatedAt}`);
  write(
    `counts: groups=${report.counts.groups} eventScopes=${report.counts.eventScopes} ` +
      `places=${report.counts.places} mapObservations=${report.counts.mapObservations}`,
  );
  if (report.blocking.length === 0) write('blocking: none');
  else {
    write(`blocking: ${report.blocking.length} rule(s) require an operator decision`);
    for (const finding of report.blocking) {
      write(`  - ${finding.rule} (${finding.count})`);
      for (const sample of finding.samples) write(`      ${JSON.stringify(sample)}`);
    }
  }
  if (report.warnings.length > 0) {
    write(
      `warnings: ${report.warnings.map((finding) => `${finding.rule}(${finding.count})`).join(', ')}`,
    );
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  let client;
  try {
    const [{ createPostgresClient, closePostgres }, { auditDatabase, auditExitCode }] =
      await Promise.all([
        import('../packages/core/dist/infrastructure/postgres.js'),
        import('../packages/core/dist/persistence/ingestion-migration-audit.js'),
      ]);
    client = createPostgresClient();
    const report = await auditDatabase(client);
    if (options.output !== undefined) {
      await writeFile(
        resolve(process.cwd(), options.output),
        `${JSON.stringify(report, null, 2)}\n`,
      );
    }
    if (options.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    else humanReport(report, (line) => process.stdout.write(`${line}\n`));
    await closePostgres(client);
    process.exitCode = auditExitCode(report);
  } catch (error) {
    if (client !== undefined) {
      const { closePostgres } = await import('../packages/core/dist/infrastructure/postgres.js');
      await closePostgres(client).catch(() => undefined);
    }
    process.stderr.write(
      `schema audit failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}

await main();
