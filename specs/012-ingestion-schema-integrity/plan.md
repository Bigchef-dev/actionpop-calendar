# Implementation Plan: Ingestion and Geographic Data Model Integrity

**Branch**: `012-ingestion-schema-integrity` | **Date**: 2026-11-26 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/012-ingestion-schema-integrity/spec.md`

## Summary

Replace the overloaded `ingestion_scope` table with three explicit concepts — published
group, event ingestion scope, operational scheduling state — invert location ownership so a
place has exactly one owner, merge optional coordinates into the place, and complete the
French administrative reference (postal codes N:M, department, constituency).
The migration is a planned maintenance operation: a blocking audit reports every row that
cannot satisfy the new invariants, and nothing is deleted silently. Public API contracts and
ingestion behaviour are preserved through repository adapters.

## Technical Context

**Language/Version**: TypeScript on Node.js 26 (strict), pnpm 12 monorepo

**Primary Dependencies**: Prisma 7 + PostgreSQL, BullMQ/Redis, Fastify (API), Vue 3 (web),
Vitest, ESLint, Prettier, cspell

**Storage**: PostgreSQL is the durable store; Redis holds BullMQ jobs and the dispatcher lock

**Testing**: Vitest unit tests co-located in `packages/core/src` and `apps/*/src`; PostgreSQL
integration tests under `tests/integration` using one schema per file; API contract tests

**Target Platform**: Linux containers (API, worker, edge), PostgreSQL 16+

**Project Type**: Web service + background worker monorepo

**Performance Goals**: no public read regression beyond 5% p95, or +10 ms, whichever is
larger, against a baseline captured on the existing fixture corpus before migration

**Constraints**: planned maintenance window (no zero-downtime requirement); public routes and
payloads unchanged; invalid legacy rows block the migration until an operator decides;
tens of thousands of groups and events must migrate in one transaction

**Scale/Scope**: ~59 files reference scope identifiers; 14 files query `ingestion_scope`
directly; 10 Prisma migrations exist (`0001`–`0010`); 4 public read surfaces must keep their contracts

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Principle                                 | Status         | Evidence                                                                                                                                      |
| ----------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Independent Features                   | Pass           | Model and migration are isolated in `packages/core/persistence`; public contracts unchanged; tests run without the worker                     |
| II. TypeScript and Verified Types         | Pass           | New repositories expose explicit domain interfaces; no `any`; Prisma types regenerated                                                        |
| III. Test-First Quality                   | Pass           | Integrity tests, migration audit tests and adapter contract tests precede implementation                                                      |
| IV. Small and Maintainable Business Logic | Pass with note | New repositories target 100–150 lines; the migration script is exempt as a linear SQL/data operation and is documented in Complexity Tracking |
| V. Deployable by Default                  | Pass           | Migration runs in the documented maintenance procedure; Docker build/start path unchanged                                                     |

Post-design re-check: the design keeps persistence mapping inside `packages/core` and adds no
public route, so all gates remain satisfied.

## Project Structure

### Documentation (this feature)

```text
specs/012-ingestion-schema-integrity/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── model-invariants.md
│   └── migration-report.md
└── tasks.md              # created by /speckit-tasks
```

### Source Code (repository root)

```text
prisma/
├── schema.prisma                     # target model
└── migrations/
    └── 0011_split_scope_location_geography/

packages/core/src/
├── persistence/
│   ├── postgres-group-registry.ts    # split: group + schedule repositories
│   ├── postgres-group-directory.ts
│   ├── postgres-group-discovery.ts
│   ├── postgres-group-attachment.ts
│   ├── postgres-group-queries.ts
│   ├── postgres-scope-queries.ts
│   ├── postgres-event-scopes.ts
│   ├── postgres-map-selection.ts
│   ├── group-locations.ts
│   ├── ingestion-maintenance.ts
│   └── ingestion-migration-audit.ts  # new: blocking audit
├── geography/                        # department and constituency readers
└── models/                           # unchanged public types

apps/api/src/                         # adapted queries, public contracts unchanged
apps/worker/src/                      # scope kind mapped through schedule repository
scripts/
└── schema-audit.mjs                  # operator entry point for the blocking audit
tests/integration/
└── migration-integrity.test.ts       # new invariants on a migrated fixture
```

**Structure Decision**: The existing monorepo layout is retained. Persistence changes stay in
`packages/core/src/persistence`; API and worker consume the same domain interfaces. Only the
new audit entry point and migration are added. No new package or service is introduced.

## Complexity Tracking

| Violation                                                     | Why Needed                                                              | Simpler Alternative Rejected Because                                                 |
| ------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Migration file exceeds the 150-line business-module guideline | It is a linear create/copy/validate/drop sequence executed once         | Splitting it would hide the transaction boundary and make a partial failure possible |
| Two new reference entities in one feature                     | The spec and clarification keep the whole administrative model in scope | Staging them would leave the model inconsistent, which is the defect being fixed     |
| Audit module aggregates several rule families                 | One audit pass shares catalog queries and report assembly; each family is a separate exported function | Splitting into files would duplicate query plumbing and report assembly; revisit above ~300 lines |

## Phase 0 — Research

See [research.md](./research.md). Decisions: three-table scope split, inverted location
ownership, coordinates merged into the place, explicit postal-code join tables, functional
unique indexes for normalised keys, reference data sourced from COG/official exports, and a
blocking audit before a single-transaction migration.

## Phase 1 — Design

- [data-model.md](./data-model.md): target entities, constraints, state transitions and the
  old-to-new mapping.
- [contracts/model-invariants.md](./contracts/model-invariants.md): invariants every write and
  the migration must satisfy.
- [contracts/migration-report.md](./contracts/migration-report.md): blocking audit report
  format and exit codes.
- [quickstart.md](./quickstart.md): runnable validation of the audit, migration and public
  surfaces.

## Phase 2 — Task outline

1. Add the target Prisma models and the new migration; regenerate the client.
2. Split repositories: `PostgresGroupRepository` and `PostgresScopeScheduleRepository`; keep
   `postgres-event-scopes.ts` as the event-scope repository. Preserve the
   `ActiveScope`/catalogue interfaces.
3. Invert location ownership and merge coordinates; update writers and readers.
4. Add administrative reference tables/readers and postal-code joins; extend reference
   refresh inputs.
5. Add the blocking audit script and migration report, plus a documented-model parity check
   that diffs `docs/data-oriented.mmd` against the audit relationship inventory.
6. Update API and worker call sites, then the maintenance CLI.
7. Add integrity, adapter and performance regression tests.
8. Update `docs/data-oriented.mmd`, `docs/worker.md` and `docs/worker-cli.md` where behaviour
   or operator procedure changed.
