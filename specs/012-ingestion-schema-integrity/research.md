# Research: Ingestion and Geographic Data Model Integrity

**Date**: 2026-11-26 | **Spec**: [spec.md](./spec.md)

## R1 — Splitting the overloaded ingestion scope

**Decision**: Three concepts with three physical tables.

- `action_group` holds published group identity, catalogue attributes and geographic
  attachment.
- `event_scope` holds the event-only retrieval target (`event_ends_at`, identity).
- `scope_schedule` holds operational state (`discovery_source`, `retrieval_status`,
  `stopped_at/reason`, `first/last_observed_at`) and points at exactly one of a group, an
  event scope, or the map singleton through nullable typed foreign keys with a CHECK
  constraint.

**Rationale**: Conditional columns disappear; a group-event link can reference only
`action_group`; an event scope cannot satisfy the group side because it lives in another
table; cross-kind identifier collisions become impossible.

**Alternatives considered**:

- _Keep one table with CHECK constraints_: rejected — seven conditional columns remain and a
  plain FK still cannot prevent linking a group-event link to an event row.
- _Separate group only, keep event + schedule together_: rejected — scheduling columns would
  still be duplicated or polymorphic.

## R2 — Location ownership and coordinates

**Decision**: Invert ownership and merge coordinates into the place.

- `location_record` carries nullable `group_id` and `event_id` foreign keys, each unique,
  with a CHECK that exactly one is present.
- Parents no longer store `location_id`; they reach their place through the reverse
  one-to-one relation.
- `latitude`/`longitude` become nullable columns on `location_record` with
  `CHECK ((latitude IS NULL) = (longitude IS NULL))` and range checks; `geo_point` is dropped.

**Rationale**: One row can no longer be claimed by two owners, deletes cascade from the owner
and cannot orphan a place, and reading a place no longer needs a second identity or join.

**Alternatives considered**: keeping `owner_type` and FKs on parents (cannot prevent cross-owner
sharing); keeping `geo_point` (extra join, no benefit); requiring coordinates (breaks the
online/un-geocoded promise).

## R3 — Postal codes and administrative reference

**Decision**: Explicit versioned reference tables.

- `postal_code_reference(version_id, code)` and `commune_postal_code(version_id, commune_id,
postal_code)` join, indexed both ways.
- `constituency_reference(version_id, code, name, department_code)`.
- `event_constituency_link(...)` with `PRIMARY KEY (event_id, version_id)` so an event has at
  most one constituency per reference version.

**Rationale**: The existing array column supports many codes per commune but not an explicit
postal code with no commune, and reverse lookup relies on a GIN scan. Join tables express the
many-to-many relationship directly and allow integrity checks in both directions. Region and
arrondissement were removed from scope by the 2026-11-27 clarification.

**Data sources**: the commune CSV supplies departments and communes; constituencies require an
official
Assemblée nationale / INSEE export. If a source is unavailable, its table exists but stays
empty and links remain optional; no membership is invented.

**Alternatives considered**: keeping the `postal_codes` array (rejected for explicit N:M and
orphan codes); deriving constituencies from departments (rejected — wrong cardinality).

## R4 — Normalised identities

**Decision**: No stored `scope_key`. A functional unique index on `lower(trim(<id>))` enforces
one row per normalised identifier in `action_group` and in `event_scope`.

**Rationale**: A stored key can drift from its source. A functional index makes the derived
key the only comparison key and keeps lookups indexable.

**Alternatives considered**: generated stored column (Prisma support is fragile across
versions); application-only normalisation (cannot enforce uniqueness at the data layer).

## R5 — Map scope and scheduling

**Decision**: The map singleton is a `scope_schedule` row with `subject_kind = 'map'` and
`map_key = 'map-discovery'`. `ensureMapScope` creates/activates that row only. The CLI
`reset --target map` updates the same row and clears map observations.

**Rationale**: Keeps the singleton scheduling target without inventing a group or event row;
preserves the existing `map:run` and `CLI reset` behaviour.

## R6 — Migration and invalid legacy rows

**Decision**: A blocking audit runs before `prisma migrate deploy`, inside the same
maintenance window. It reports, per rule, the offending identifiers and reasons (JSON and
human table). The migration transaction re-checks each invariant with `DO $$ ... RAISE
EXCEPTION` so a missed audit cannot commit a broken model.

**Rationale**: The clarification requires operator decisions, not silent repair. The
transactional guard makes the audit advisory in time but authoritative at commit.

**Alternatives considered**: quarantine tables (adds a second lifecycle to maintain);
best-effort repair (could hide data loss); zero-downtime dual writes (disproportionate).

## R7 — Preserving public contracts

**Decision**: Keep the domain types (`ActiveScope`, `GroupCatalogueEntry`,
`GroupListingItem`, update-status payloads) and adapt persistence queries to the new tables.
No route or payload changes. A contract test compares response schemas before and after.

**Rationale**: The feature changes the model, not the product. The spec makes this explicit
(FR-020, SC-008).

## R8 — Performance baseline

**Decision**: Before the migration, record p95 for `/events`, `/groups`, `/calendar.ics` and
`/search/subjects` on the existing fixture corpus. The post-migration gate is the larger of
+5% p95 or +10 ms, measured on the same corpus and hardware class.

**Rationale**: Turns SC-008 into a reproducible check without inventing an absolute latency
target.

## R9 — Event-group cardinality

**Decision**: `event_group_link` remains an optional many-to-many. No row is required, and an
event scope is never inserted in place of a group.

**Rationale**: Reconciles the diagram's `||--|{` contradiction with existing event-only
ingestion, and matches FR-017/FR-018.

## R10 — Backward-compatible code path during the window

**Decision**: Deploy schema and code together in the maintenance window; no long-lived
compatibility view. The audit and migration are idempotent enough to rerun after a failed
attempt once the operator resolves reported rows.

**Rationale**: A union view would preserve the overloaded shape and make write paths
ambiguous; the window removes the need for dual writes.
