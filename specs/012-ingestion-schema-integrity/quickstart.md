# Quickstart: Validate the Model Integrity Migration

**Feature**: `012-ingestion-schema-integrity`

## Prerequisites

- Node.js 26, pnpm 12
- PostgreSQL reachable through `DATABASE_URL` or `TEST_DATABASE_URL`
- Redis reachable through `REDIS_URL` for the API/worker checks

## 1. Install and generate

```bash
pnpm install --frozen-lockfile
pnpm prisma:generate
```

## 2. Run the blocking audit (must be empty)

```bash
pnpm schema:audit -- --json
```

Expected: exit code `0`, `blocking: []`, and the counts of groups, event scopes, places and
map observations. A non-zero exit code `2` lists the identifiers to resolve with an operator.

## 3. Apply the migration

```bash
pnpm prisma:migrate
```

Expected: migration `0011_split_scope_location_geography` applies in one transaction. If an
invariant fails, the transaction rolls back and names the violated rule.

## 4. Validate the invariants

```bash
pnpm exec vitest run tests/integration/migration-integrity.test.ts --config vitest.config.ts
```

Expected scenarios:

- a group and an event with the same source identifier remain distinct;
- linking an event scope into `event_group_link` is rejected;
- an online event is valid with no place;
- a place cannot be claimed by two owners;
- a multi-postal commune resolves in both directions;
- an event with three groups remains one event with three links.

## 5. Validate public contracts

```bash
pnpm --filter @actionpop/api test
pnpm --filter @actionpop/worker test
pnpm test:integration
```

Expected: unchanged response schemas for `/events`, `/groups`, `/calendar.ics`,
`/search/subjects`; ingestion tests green.

## 6. Check the performance gate

Capture the p95 baseline before the migration and compare after:

- `/events`, `/groups`, `/calendar.ics`, `/search/subjects`
- same fixture corpus, same hardware class
- gate: larger of +5% p95 or +10 ms

## 7. Operator smoke

```bash
pnpm worker:cli reset --target groups --json   # dry-run must still report counts
pnpm worker:cli map:run --json                 # map singleton still resolves
```

## Rollback

Restore the pre-migration database snapshot. The migration is a single transaction; a failed
run leaves the previous model intact. Re-run the audit after resolving reported rows.
