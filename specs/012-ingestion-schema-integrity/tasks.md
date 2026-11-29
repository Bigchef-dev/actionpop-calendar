---

description: "Task list for Ingestion and Geographic Data Model Integrity"
---

# Tasks: Ingestion and Geographic Data Model Integrity

**Input**: Design documents from `/specs/012-ingestion-schema-integrity/`

**Prerequisites**: [plan.md](./plan.md) (required), [spec.md](./spec.md) (required), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md), [`.specify/memory/constitution.md`](../../.specify/memory/constitution.md)

**Tests**: Included because Constitution Principle III (Test-First Quality) and plan.md require integrity, audit, adapter and performance tests. Write the test task first and confirm it fails before its implementation tasks.

**Organization**: Tasks are grouped by user story (US1–US5 from spec.md) so each story has its own goal, independent test, and checkpoint. The migration is a single transaction in `prisma/migrations/0011_split_scope_location_geography/migration.sql`; its sections are added in story order, so those tasks are sequential, not parallel.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: User story label (US1–US5) for user-story phases only
- Every task names its exact file path

## Path Conventions

Monorepo root: `prisma/`, `packages/core/src/`, `apps/api/src/`, `apps/worker/src/`, `scripts/`, `tests/integration/`, `docs/`.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Establish the baseline and the shared harness used by every story.

- [X] T001 Capture the pre-migration p95 baseline for `/events`, `/groups`, `/calendar.ics` and `/search/subjects` on the existing fixture corpus and write it to `tests/integration/performance-baseline.json` (plan R8 / SC-008).
- [X] T002 [P] Extend `tests/integration/postgres-setup.ts` with a helper that provisions an isolated schema, applies pending migrations and exposes the parsed audit report plus exit code for tests.
- [X] T003 [P] Add the maintenance-window runbook (audit → migrate → invariant tests → contract tests → smoke → rollback per [quickstart.md](./quickstart.md)) to `docs/worker.md`; T052 later merges this section with the other operator documentation.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Shared audit contract and CLI that every story extends. **No story rule can be added until this phase is complete.**

- [X] T004 Create `packages/core/src/persistence/ingestion-migration-audit.ts` with the report contract from [contracts/migration-report.md](./contracts/migration-report.md): `generatedAt`, `database`, `blocking[]`, `warnings[]`, `counts{groups,eventScopes,places,mapObservations}`, a `relationships` inventory, each finding `{rule,count,samples}`, samples capped at 50 and carrying source identifiers only, plus the exit-code mapping 0/1/2.
- [X] T005 Implement the operator CLI `scripts/schema-audit.mjs`: support `--json` and `--output path`, print the human table and warnings, and exit `0` (no blocking finding), `1` (audit could not run) or `2` (blocking findings).
- [X] T006 [P] Add the root `package.json` script `"schema:audit": "node scripts/schema-audit.mjs"` so `pnpm schema:audit -- --json` matches [quickstart.md](./quickstart.md).
- [X] T007 [P] Export the audit API and report types from `packages/core/src/index-internal.ts`.

**Checkpoint**: `pnpm schema:audit -- --json` runs and returns `blocking: []` with exit code `0` on current data.

---

## Phase 3: User Story 1 - Trust the declared model (Priority: P1) 🎯 MVP

**Goal**: Every documented relationship resolves to a declared entity and every link table is connected to both parents; a broken model fails validation.

**Independent Test**: Run the audit against a deliberately broken fixture (FK to a missing table, isolated link table) and confirm it exits `2` and names the relationship; run the parity check against the real schema and confirm `docs/data-oriented.mmd` and the validation report list the same relationships.

### Tests for User Story 1

- [X] T008 [P] [US1] Add integration test in `tests/integration/migration-integrity.test.ts` that a foreign key targeting a non-existent entity and a link table declared without a parent both make the audit fail and name the relationship (FR-002, FR-003; MI-001, MI-002).
- [X] T009 [P] [US1] Add unit tests in `packages/core/src/persistence/ingestion-migration-audit.test.ts` for the referential-integrity rules and their sample capping.

### Implementation for User Story 1

- [X] T010 [US1] Implement the referential-integrity rules in `packages/core/src/persistence/ingestion-migration-audit.ts` by reading `pg_constraint` and `information_schema` (depends on T004, T005, T008, T009).
- [X] T011 [US1] Rewrite `docs/data-oriented.mmd` so every entity (`PROCESSING_PERIOD`, `ACTION_GROUP`, `EVENT_SCOPE`, `SCOPE_SCHEDULE`, `EVENT_RECORD`, `EVENT_GROUP_LINK`, `EVENT_OBSERVATION`, `INGESTION_LEDGER`, `SUBSCRIPTION`, `CALENDAR_SNAPSHOT`, `LOCATION_RECORD`, `DEPARTMENT`, `COMMUNE`, `POSTAL_CODE`, `COMMUNE_POSTAL_CODE`, `EPCI`, `EPCI_MEMBERSHIP`, `CONSTITUENCY`, `EVENT_CONSTITUENCY_LINK`, `GEOGRAPHIC_REFERENCE_VERSION`, `MAP_EVENT_OBSERVATION`) declares its identity and every relationship target, every link table shows both parents, and a comment documents any deliberate conceptual/implemented divergence (FR-001, FR-004, SC-007).
- [X] T012 [US1] Add `scripts/model-parity.mjs` that extracts entities and relationships from `docs/data-oriented.mmd` and diffs them against the audit relationship inventory from T004, failing on an undeclared target, an isolated link table, or a relationship present only in the database; cover it in `packages/core/src/persistence/ingestion-migration-audit.test.ts` (FR-004, SC-007; depends on T010, T011).

**Checkpoint**: US1 is independently verifiable: audit rejects a broken model in 100% of cases and the documented model and validation report agree.

---

## Phase 4: User Story 2 - Keep group and event identity unambiguous (Priority: P1)

**Goal**: Group identity, event ingestion scope and operational scheduling state are three distinct entities; identifiers never collide across kinds and a group-event link can only reference a group.

**Independent Test**: Insert a group and an event with the same source identifier, retrieve each by kind, attempt to link an event scope into `event_group_link`, and look up normalised variants of the same identifier — both records stay distinct, the link is rejected, and exactly one record matches each normalised identifier.

### Tests for User Story 2

- [X] T013 [P] [US2] Add integration tests in `tests/integration/scope-split.test.ts` for: identical group/event source identifiers remain distinct, including case/accent/whitespace variants of the same identifier; an event scope cannot satisfy the group side; a scheduling-state change leaves catalogue fields unchanged; `lower(trim(...))` lookups match exactly one record, using a generated 10,000-record mixed corpus (FR-005–FR-008; MI-003, MI-004, MI-010; SC-002).
- [X] T014 [P] [US2] Add repository adapter tests in `packages/core/src/persistence/scope-repositories.test.ts` for the split group/schedule/event-scope interfaces and the unchanged `ActiveScope` contract.

### Implementation for User Story 2

- [X] T015 [US2] In `prisma/schema.prisma`, replace `IngestionScope` with three models mapped to `action_group`, `event_scope` and `scope_schedule`, enforcing verbatim: `action_group` "Unique functional index on `lower(trim(group_id))` (no stored normalized key)" and "1:1 with `scope_schedule.group_id`; 1:0..1 with `location_record.group_id`" and "A group row never carries a scheduling state, an event end time or an ingestion status"; `event_scope` "Unique functional index on `lower(trim(event_scope_id))`" and "Never carries group catalogue or geographic attachment fields"; `scope_schedule` stable `schedule_id` values `group:<key>`, `event:<key>`, `map:map-discovery`, `subject_kind` in `group|event|map`, "`CHECK` exactly one target column matches `subject_kind`", "Partial unique indexes on `group_id` and `event_scope_id`", "Index `(subject_kind, retrieval_status)` and `retrieval_status` for the dispatcher", and `map_key` unique with "`map-discovery` only for `map`". Also remove the stored `scopeKey` from `prisma/schema.prisma` and from every reader/writer in `packages/core/src/persistence/`, relying only on the functional unique indexes (FR-008).
- [X] T016 [US2] Create `prisma/migrations/0011_split_scope_location_geography/migration.sql` section 1: create the three tables and copy `ingestion_scope` rows by kind (`group` → `action_group` + `scope_schedule`, `event` → `event_scope` + `scope_schedule`, `map` → `scope_schedule`), preserving `first_observed_at`/`last_observed_at`, `event_ends_at`, `discovery_source`, `retrieval_status`, `stopped_at`, `stopped_reason`, and adding a `DO $$ ... RAISE EXCEPTION` guard that aborts on any unmapped `scope_kind` (depends on T015).
- [X] T017 [US2] Run `pnpm prisma:generate` and update the client wiring in `packages/core/src/infrastructure/postgres.ts` for the new delegates (depends on T015).
- [X] T018 [US2] Split `packages/core/src/persistence/postgres-group-registry.ts` into `postgres-group-repository.ts` (published identity and catalogue) and `postgres-scope-schedule-repository.ts` (operational scheduling state), keeping `ActiveScope` and catalogue interfaces stable (FR-006).
- [X] T019 [P] [US2] Adapt `packages/core/src/persistence/postgres-group-discovery.ts` to write `action_group` plus `scope_schedule` and to derive schedule ids as `group:<key>` / `event:<key>`.
- [X] T020 [P] [US2] Adapt `packages/core/src/persistence/postgres-group-queries.ts`, `packages/core/src/persistence/postgres-group-attachment.ts` and `packages/core/src/persistence/postgres-group-directory.ts` to read/write `action_group` and join `scope_schedule` for status fields.
- [X] T021 [P] [US2] Adapt `packages/core/src/persistence/postgres-event-scopes.ts` to the `event_scope` + `scope_schedule` pair and keep `event_ends_at` retirement behaviour.
- [X] T022 [P] [US2] Adapt `packages/core/src/persistence/postgres-map-selection.ts` and `packages/core/src/persistence/postgres-map-observations.ts` so the map singleton is a `scope_schedule` row with `subject_kind = 'map'` and `map_key = 'map-discovery'` (plan R5).
- [X] T023 [US2] Update `packages/core/src/persistence/postgres-scope-queries.ts` (`activeScopes`, `countEventScopes`) to read the three tables while returning the same `ActiveScope`/count shapes, ordered by source id.
- [X] T024 [US2] In `prisma/schema.prisma`, retarget `event_group_link.group_id` to `action_group.group_id` and `observed_via_schedule_id` to `scope_schedule.schedule_id` with PK `(event_id, group_id, observed_via_schedule_id)`; retarget `event_observation.via_schedule_id`, `ingestion_ledger.schedule_id` (unique `(schedule_id, period_token)`), `subscription.group_id` and `calendar_snapshot.group_id`; confirm `event_group_link` has no minimum cardinality and no nullable placeholder column (MI-004, MI-005, MI-011, MI-014).
- [X] T025 [US2] Add `cross_kind_group_link` and `invalid_observed_via` blocking rules to `packages/core/src/persistence/ingestion-migration-audit.ts`, reporting source identifiers and the reason (depends on T010).
- [X] T026 [US2] Update every worker call site returned by `grep -rn 'scopeId\|scope_id\|IngestionScope' apps/worker/src packages/core/src`, including `apps/worker/src/dispatcher/dispatcher.ts`, `apps/worker/src/runtime/dispatcher.ts`, `apps/worker/src/runtime/ingestion-worker.ts`, `apps/worker/src/runtime/ingestion-dependencies.ts`, `apps/worker/src/runtime/maintenance.ts`, `apps/worker/src/runtime/types.ts`, `apps/worker/src/operations/ingestion-ledger.ts`, `apps/worker/src/ingestion/ingestion-outcome.ts`, `apps/worker/src/ingestion/event-ingestion-processor.ts`, `apps/worker/src/ingestion/map-discovery-processor.ts`, `apps/worker/src/ingestion/map-discovery-reporting.ts`, `apps/worker/src/ingestion/calendar-ingestion-processor.ts`, `apps/worker/src/persistence/snapshot-publisher.ts` and `apps/worker/src/cli.ts`.
- [X] T027 [US2] Update every API and shared call site returned by `grep -rn 'scopeId\|scope_id\|IngestionScope' apps/api/src packages/core/src`, including `apps/api/src/services/calendar.service.ts`, `apps/api/src/controllers/calendar.controller.ts`, `apps/api/src/server.ts`, `packages/core/src/domain/types.ts`, `packages/core/src/domain/job-identity.ts`, `packages/core/src/calendar/ical-feed.ts`, `packages/core/src/persistence/calendar-dataset-repository.ts`, `packages/core/src/persistence/postgres-calendar-repository.ts`, `packages/core/src/persistence/postgres-update-status.ts` and `packages/core/src/search/postgres-subject-search.ts` (FR-020).

**Checkpoint**: US1 and US2 both pass independently; `/events`, `/groups`, `/calendar.ics` and `/search/subjects` still answer with unchanged shapes.

---

## Phase 5: User Story 3 - Attach a place exactly once (Priority: P2)

**Goal**: A place belongs to at most one owner (event or group), an event may have no place, coordinates are an optional complete pair, and deleting an owner cannot orphan a place.

**Independent Test**: Create an online event with no place, an event with a textual address and no coordinates, an event with coordinates but no address, and a group with its own place; confirm all are valid, a second owner is rejected, coordinates are never read from a separate table, and deleting an owner leaves no reachable place.

### Tests for User Story 3

- [X] T028 [P] [US3] Extend `tests/integration/calendar-location.test.ts` with: online event with no place is valid; place without coordinates returns its textual address; event with coordinates but no textual address is valid; second owner on one place is rejected; owner deletion cascades the place; a retired or deactivated group owner leaves no orphan; one-sided or out-of-range coordinates are rejected (FR-009–FR-012; MO-001–MO-004). Create a separate file only if these invariants materially differ from the existing suite.

### Implementation for User Story 3

- [X] T029 [US3] In `prisma/schema.prisma`, invert `LocationRecord` ownership: remove `owner_type`, add nullable unique `group_id` (FK → `action_group`) and `event_id` (FK → `event_record`), enforce "`CHECK` exactly one owner", "`ON DELETE CASCADE` from the owner, so no orphan place can remain", nullable `latitude`/`longitude` "both present or both absent; range checks", "Coordinates bounds: latitude `[-90, 90]`, longitude `[-180, 180]`", keep `full_address`/`short_address` as "verbatim source values only; never derived from the components" with the address components as the single structured form, and delete the `GeoPoint` model plus parent-side `location_id` fields.
- [X] T030 [US3] Extend `prisma/migrations/0011_split_scope_location_geography/migration.sql` section 2: move `ingestion_scope.location_id` to `location_record.group_id`, `event_record.location_id` to `location_record.event_id`, copy `geo_point` rows into `latitude`/`longitude`, drop `geo_point` and the old columns, and `RAISE EXCEPTION` on shared owners, orphan places or invalid coordinate pairs (depends on T016, T029).
- [X] T031 [US3] Rewrite `packages/core/src/persistence/group-locations.ts` to insert/update places through the owner side (event or group) and to read coordinates from `location_record`.
- [X] T032 [P] [US3] Update event location write/read paths: `packages/core/src/persistence/event-record-writer.ts`, `packages/core/src/persistence/attribution-writer.ts`, `packages/core/src/persistence/postgres-calendar-event-query.ts`, `packages/core/src/persistence/postgres-event-query.ts` and `apps/worker/src/ingestion/event-preparation.ts`.
- [X] T033 [P] [US3] Update group location read paths: `packages/core/src/persistence/postgres-group-listing.ts`, `packages/core/src/persistence/postgres-group-queries.ts`, `packages/core/src/persistence/postgres-group-discovery.ts`, `packages/core/src/persistence/postgres-group-attachment.ts`, `packages/core/src/persistence/postgres-group-directory.ts`, `apps/worker/src/geography/group-attachment-refresher.ts` and `packages/core/src/persistence/calendar-dataset-repository.ts`.
- [X] T034 [US3] Add `shared_place`, `orphan_place` and `invalid_coordinates` blocking rules to `packages/core/src/persistence/ingestion-migration-audit.ts`, including a count for `places` (depends on T010).

**Checkpoint**: US3 works on its own: online events publish without a place, places are never shared, and coordinates never require a second identity.

---

## Phase 6: User Story 4 - Represent French geography faithfully (Priority: P2)

**Goal**: Communes and postal codes are many-to-many; department, commune, EPCI and constituency are declared with explicit parents; an event resolves to at most one constituency per reference version. Region and arrondissement are out of scope.

**Independent Test**: Load a sample with Paris, Lyon, Marseille, one rural shared postal code, an overseas commune and a commune without an EPCI; resolve each relationship in both directions and attach one constituency to an event, rejecting a second one.

### Tests for User Story 4

- [X] T035 [P] [US4] Extend `tests/integration/geographic-reference.test.ts` and `tests/integration/geographic-real-data.test.ts` with: three postal codes on one commune; one postal code shared by four communes; the named Paris, Lyon, Marseille and rural shared-code fixtures; a commune and postal code with no counterpart; an overseas commune; a commune with no EPCI; at most one constituency link per event and reference version; no cross-version link; no active reference version during enrichment; a historical event after a commune nouvelle; a point on a constituency boundary (FR-013–FR-016; MR-001–MR-004; MI-012, MI-013; SC-004). Create a separate file only if these invariants materially differ from the existing suites.

### Implementation for User Story 4

- [X] T036 [US4] In `prisma/schema.prisma`, add `PostalCodeReference(version_id, code)` PK `(version_id, code)`, add `CommunePostalCode(version_id, commune_id, postal_code)` PK all three with FKs to commune and postal code and indexes `(version_id, commune_id)` and `(version_id, postal_code)`), add `ConstituencyReference(version_id, code, name, department_code)` and `EventConstituencyLink(event_id, version_id, constituency_code)` PK `(event_id, version_id)`, remove the `CommuneReference.postal_codes` array, and keep every reference FK composite with `version_id` (MI-012, MI-013).
- [X] T037 [US4] Extend `prisma/migrations/0011_split_scope_location_geography/migration.sql` section 3: create the reference tables, backfill `postal_code_reference` + `commune_postal_code` from the existing `postal_codes` arrays in both directions, and `RAISE EXCEPTION` on a commune without department (depends on T030, T036; plan R3).
- [X] T038 [P] [US4] Add the reference domain types and parsers: `packages/core/src/geography/reference-types.ts`, `packages/core/src/geography/commune-csv-parser.ts` (parse `reg_code`/`reg_nom`) and `packages/core/src/geography/postal-department.ts`.
- [X] T039 [US4] Rewrite `packages/core/src/persistence/geographic-reference-writer.ts`, `packages/core/src/persistence/geographic-reference-repository.ts` and `packages/core/src/geography/geographic-reference-reader.ts` to write and read `postal_code_reference`, `commune_postal_code` and `constituency_reference`.
- [X] T040 [P] [US4] Extend reference refresh inputs in `apps/worker/src/geography/reference-refresh.ts`, `apps/worker/src/geography/epci-reference-refresh.ts`, `apps/worker/src/geography/epci-snapshot.ts` and `scripts/geographic-refresh.mjs` to import postal codes and constituencies; leave a table empty rather than inventing memberships when a source is unavailable.
- [X] T041 [US4] Adapt readers that depended on the array column: `packages/core/src/geography/commune-resolver.ts`, `packages/core/src/geography/commune-epci-index.ts`, `packages/core/src/geography/department-validator.ts`, `packages/core/src/geography/group-area-resolution.ts` and `packages/core/src/geography/index.ts`.
- [X] T042 [US4] Add `missing_reference_parent` as a blocking rule and `no_postal_code` and `empty_constituency_reference` as warnings in `packages/core/src/persistence/ingestion-migration-audit.ts` (depends on T010).

**Checkpoint**: US4 works independently: every administrative relationship is representable, navigable in both directions, and version-safe.

---

## Phase 7: User Story 5 - Accept events without organisers (Priority: P3)

**Goal**: An event may link to zero groups; three groups produce three links on one event; no synthetic group or placeholder link is ever created.

**Independent Test**: Ingest events stating zero, one and three groups; all are accepted, the zero-group event is retrievable with no link, the three-group event is stored once with three links, and no synthetic group row exists.

### Tests for User Story 5

- [X] T043 [P] [US5] Extend `tests/integration/event-group-attribution.test.ts` with zero, one and three groups, idempotent re-publication, and absence of synthetic group rows or placeholder links (FR-017, FR-018; MI-011). Create a separate file only if these invariants materially differ from the existing suite.

### Implementation for User Story 5

- [X] T044 [US5] Remove synthetic group creation from `packages/core/src/persistence/attribution-writer.ts` and `apps/worker/src/ingestion/publication.ts`, publishing an event with zero links when it states no group.
- [X] T045 [P] [US5] Make `packages/core/src/persistence/postgres-event-query.ts` and `packages/core/src/persistence/postgres-calendar-event-query.ts` return events with zero group links, keeping the existing attribution payload shape.
- [X] T046 [US5] Add the zero-minimum integrity assertion for `event_group_link` to `packages/core/src/persistence/ingestion-migration-audit.ts` (MI-011).

**Checkpoint**: All five stories work independently; event-only ingestion no longer pretends to be a group.

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: Contract preservation, performance gate, data-preservation proof, deployability, documentation and cleanup across stories.

- [X] T047 [P] Add public contract regression tests for `/events`, `/groups`, `/calendar.ics` and `/search/subjects` in `tests/integration/edge-surface.test.ts` and `apps/api/src/server.test.ts`, asserting unchanged response schemas (FR-020, SC-008).
- [X] T048 [P] Add the performance gate in `tests/integration/performance-regression.test.ts` comparing against `tests/integration/performance-baseline.json` with the larger of +5% p95 or +10 ms (plan R8, SC-008; depends on T001).
- [X] T049 Add `tests/integration/migration-report.test.ts`: seed one valid row per entity and one offending row per blocking rule, snapshot pre-migration counts, run the audit and migration, and assert row counts and valid relationships are unchanged, every rejected row appears with identifier and reason, and nothing is deleted (FR-019, SC-005).
- [X] T050 Run the documented Docker build/start path (`docker compose -f infra/compose/docker-compose.yml build` and the API/worker health checks) and confirm no new environment variable or startup step is required (Constitution Principle V).
- [X] T051 Remove the legacy `IngestionScope` model and every remaining `ingestion_scope` reference from `prisma/schema.prisma`, `packages/core/src/infrastructure/postgres.test.ts`, `packages/core/src/operations/preflight.test.ts` and `README.md`.
- [X] T052 [P] Update operator and architecture documentation: `docs/worker.md` (merging the T003 runbook), `docs/worker-cli.md`, `docs/geography.mmd` and `README.md`.
- [X] T053 [P] Update `knip.json` for the new audit, parity and test entries so `pnpm check:dead` stays green.
- [X] T054 Run the full [quickstart.md](./quickstart.md) validation: `pnpm schema:audit -- --json`, `pnpm prisma:migrate`, the integrity suites, `pnpm --filter @actionpop/api test`, `pnpm --filter @actionpop/worker test`, `pnpm test:integration`, and the operator smoke commands.
- [X] T055 Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check` and `pnpm check:cycles` from the root `package.json`; fix only issues introduced by this feature.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: No dependencies; T001 must finish before T048 can later compare against a baseline.
- **Foundational (Phase 2)**: Depends on Setup; blocks every story rule.
- **User Stories (Phases 3–7)**: Each depends on Foundational.
  - US1 → US2 → US3 → US4 → US5 is the only safe order because all five extend the same `prisma/schema.prisma` and the same `0011_split_scope_location_geography/migration.sql`.
  - Within that order, US3–US5 code paths are independently testable once their schema section exists.
- **Polish (Phase 8)**: Depends on all desired stories.

### Story-Level Dependencies

- **US1 (P1)**: No story dependency; creates the audit rules, the documented model and the parity check.
- **US2 (P1)**: Depends on US1 for audit infrastructure (`T010`) and for a model that declares `action_group`/`event_scope`/`scope_schedule`.
- **US3 (P2)**: Depends on US2 because `location_record.group_id` targets `action_group` (T015) and the migration section runs after T016.
- **US4 (P2)**: Depends on US2 for the versioned reference base and on T030 for the migration section order; its reference tables are otherwise independent of US3.
- **US5 (P3)**: Depends on US2 (`event_group_link` retarget, T024); its behaviour is otherwise independent.

### Within Each Story

- Tests are written and fail before implementation (Constitution III).
- Prisma model changes before the migration section; the migration section before repository adapters.
- Audit rule tasks depend on T004/T010.
- Regenerate the Prisma client (`pnpm prisma:generate`) after each schema change before running typecheck or tests.

### Parallel Opportunities

- T002 and T003 within Setup.
- T006 and T007 within Foundational.
- T008 and T009 (US1 tests); T012 follows T010 and T011.
- T019–T022 (US2 repository adapters, different files) after T018.
- T032 and T033 (US3 event vs group location paths).
- T038 and T040 (US4 parsers vs worker refresh inputs).
- T047, T048, T050, T052 and T053 in Polish; T049 depends on the completed migration.

---

## Parallel Example: User Story 2

```bash
# After T015–T018 complete, launch the independent repository adapters:
Task: "Adapt postgres-group-discovery.ts to action_group + scope_schedule"
Task: "Adapt postgres-group-queries.ts, postgres-group-attachment.ts, postgres-group-directory.ts"
Task: "Adapt postgres-event-scopes.ts to event_scope + scope_schedule"
Task: "Adapt postgres-map-selection.ts and postgres-map-observations.ts to the map schedule singleton"
```

---

## Implementation Strategy

### MVP First (User Stories 1 and 2)

1. Complete Phase 1 (Setup) and Phase 2 (Foundational).
2. Complete US1: the audit rejects broken models, the documented model is whole, and parity is checked.
3. Complete US2: the scope split and identity rules land.
4. **STOP and VALIDATE**: run `pnpm schema:audit -- --json` (exit `0`), `tests/integration/migration-integrity.test.ts`, `tests/integration/scope-split.test.ts`, and the API contract tests.

### Incremental Delivery

1. Setup + Foundational → audit CLI and harness ready.
2. US1 → verifiable model; demo the broken-model rejection and parity check.
3. US2 → scope split; demo cross-kind rejection and unchanged public surfaces.
4. US3 → place ownership; demo online event and un-geocoded event.
5. US4 → administrative reference; demo multi-postal and shared-postal resolution.
6. US5 → event-only ingestion; demo zero/three group events.
7. Polish → contract, performance, data-preservation proof, deployability, documentation and full validation.

### Parallel Team Strategy

The single migration and shared `prisma/schema.prisma` serialize US1→US2→US3→US4→US5. With multiple developers:

1. Team completes Setup + Foundational together.
2. One developer owns the migration/schema chain in order; others take the [P] adapter, parser and test tasks for the story currently in progress.
3. Polish tasks (T047, T048, T050, T052, T053) proceed once their stories are complete.

---

## Notes

- [P] tasks touch different files and have no incomplete dependency.
- [Story] labels map each task to its user story for traceability.
- Each story ends at a checkpoint that can be validated without the following stories.
- Migration tasks are sequential: one file, one transaction, one rollback boundary.
- Re-run the blocking audit after any operator resolution; the migration is idempotent enough to rerun after a failed attempt (plan R10).
- Do not delete legacy rows: every rejected row must appear in the migration report with identifier and reason (FR-019, SC-005).
