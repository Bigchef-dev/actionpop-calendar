# Data Model: Ingestion and Geographic Data Model Integrity

**Feature**: [spec.md](./spec.md) | **Research**: [research.md](./research.md)

Conventions: identifiers are source strings; timestamps are UTC (`timestamptz`); reference
tables are versioned by `version_id`; `CHECK` constraints are part of the model, not advice.

## Published group — `action_group`

| Field                                                                                                   | Type                       | Rule                                        |
| ------------------------------------------------------------------------------------------------------- | -------------------------- | ------------------------------------------- |
| `group_id`                                                                                              | text, PK                   | source spelling, never rewritten            |
| `display_name`                                                                                          | text                       | catalogue name                              |
| `map_status`                                                                                            | text                       | `listed`, `inactive`, `unlisted`, `removed` |
| `scope_type`, `source_subtype`, `certified`, `source_link`, `source_filter`                             | group catalogue attributes | optional                                    |
| `country_code`, `department_code`, `department_source`, `commune_id`, `commune_name`, `department_name` | geographic attachment      | optional                                    |
| `reference_version`, `geographic_status`, `geographic_diagnostics`, `enriched_at`                       | attachment provenance      | optional                                    |
| `first_observed_at`, `last_observed_at`                                                                 | catalogue discovery        | optional                                    |

Constraints:

- Unique functional index on `lower(trim(group_id))` (no stored normalized key).
- 1:1 with `scope_schedule.group_id`; 1:0..1 with `location_record.group_id`.
- A group row never carries a scheduling state, an event end time or an ingestion status.

## Event ingestion scope — `event_scope`

| Field                                   | Type        | Rule                          |
| --------------------------------------- | ----------- | ----------------------------- |
| `event_scope_id`                        | text, PK    | source event id               |
| `event_ends_at`                         | timestamptz | optional; retirement boundary |
| `first_observed_at`, `last_observed_at` | timestamptz | optional                      |

- Unique functional index on `lower(trim(event_scope_id))`.
- 1:1 with `scope_schedule.event_scope_id`.
- Never carries group catalogue or geographic attachment fields.

## Operational scheduling state — `scope_schedule`

| Field                                   | Type                              | Rule                                                                                      |
| --------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------- |
| `schedule_id`                           | text, PK                          | stable value: `group:<key>`, `event:<key>`, `map:map-discovery`                           |
| `subject_kind`                          | text                              | `group`, `event`, `map`                                                                   |
| `group_id`                              | text, FK → `action_group`, unique | non-null only for `group`                                                                 |
| `event_scope_id`                        | text, FK → `event_scope`, unique  | non-null only for `event`                                                                 |
| `map_key`                               | text, unique                      | `map-discovery` only for `map`                                                            |
| `discovery_source`                      | text                              | `directory`, `event_payload`, `map_listing`                                               |
| `retrieval_status`                      | text                              | `pending`, `active`, `stopped_inactive`, `stopped_unknown`, `stopped_disabled`, `retired` |
| `stopped_at`, `stopped_reason`          | timestamptz/text                  | set only when stopped                                                                     |
| `first_observed_at`, `last_observed_at` | timestamptz                       | optional                                                                                  |

Constraints:

- `CHECK` exactly one target column matches `subject_kind`.
- Partial unique indexes on `group_id` and `event_scope_id`.
- Index `(subject_kind, retrieval_status)` and `retrieval_status` for the dispatcher.

State transitions (unchanged semantics):

- group: `pending → active` (promotion), `active → stopped_inactive|stopped_unknown`, and
  `stopped_unknown → active` on renewed evidence.
- event: `pending → active`, `active → retired` when ended or the source answers unknown.
- map: `stopped_disabled ↔ active` through `ensureMapScope`.

## Event — `event_record`

Unchanged idempotence fields: `content_hash`, `sequence`, `status` (`ACTIVE`/`CANCELLED`),
`last_seen_period`. Changes:

- Location is reached through `location_record.event_id` (reverse 1:1), not `location_id`.
- `event_group_link` may be empty.
- Optional link to a constituency (see below).

## Place — `location_record`

| Field                                                              | Type                              | Rule                                            |
| ------------------------------------------------------------------ | --------------------------------- | ----------------------------------------------- |
| `location_id`                                                      | text, PK                          | generated at ingestion                          |
| `group_id`                                                         | text, FK → `action_group`, unique | mutually exclusive with `event_id`              |
| `event_id`                                                         | text, FK → `event_record`, unique | mutually exclusive with `group_id`              |
| address components (`name`, `address1`, `address2`, `zip`, `city`) | text                              | optional; the single structured form            |
| `full_address`, `short_address`                                    | text                              | verbatim source values only; never derived from the components |
| `static_map_url`                                                   | text                              | optional                                        |
| `latitude`, `longitude`                                            | numeric, nullable                 | both present or both absent; range checks       |

Constraints:

- `CHECK` exactly one owner.
- `ON DELETE CASCADE` from the owner, so no orphan place can remain.
- Coordinates bounds: latitude `[-90, 90]`, longitude `[-180, 180]`.
- `geo_point` is removed; no extra identity or join for coordinates.

## Co-organisation — `event_group_link`

- `event_id` FK → `event_record`, `group_id` FK → `action_group`.
- `observed_via_schedule_id` FK → `scope_schedule`.
- PK `(event_id, group_id, observed_via_schedule_id)`.
- Zero links is valid; three links mean three rows for one event.

## Observations and operational history

- `event_observation.via_schedule_id` FK → `scope_schedule`.
- `ingestion_ledger.schedule_id` FK → `scope_schedule`; unique `(schedule_id, period_token)`.
- `subscription.group_id`, `calendar_snapshot.group_id` FK → `action_group`.

## Administrative reference (versioned)

- `commune_reference` keeps INSEE identity, department FK, population, normalized names.
- `postal_code_reference(version_id, code)` PK `(version_id, code)`.
- `commune_postal_code(version_id, commune_id, postal_code)` PK all three; FKs to commune and
  postal code; indexes `(version_id, commune_id)` and `(version_id, postal_code)`.
- `epci_reference` and `epci_membership` unchanged.
- `constituency_reference(version_id, code, name, department_code)` PK `(version_id, code)`.
- `event_constituency_link(event_id, version_id, constituency_code)` PK
  `(event_id, version_id)`.

All reference FKs include `version_id`, so a link can never mix two reference versions. Links
carry their own `version_id`, so a historical event keeps the reference version in force when
it was enriched; a missing active version yields no link and does not invalidate the event.

## Old-to-new mapping

| Old                                                   | New                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------- |
| `ingestion_scope` kind `group`                        | `action_group` + `scope_schedule` (kind group)                |
| `ingestion_scope` kind `event`                        | `event_scope` + `scope_schedule` (kind event)                 |
| `ingestion_scope` kind `map`                          | `scope_schedule` (kind map)                                   |
| `ingestion_scope.location_id`                         | `location_record.group_id`                                    |
| `event_record.location_id`                            | `location_record.event_id`                                    |
| `geo_point` row                                       | `location_record.latitude/longitude`                          |
| `event_group_link.scope_id`                           | `event_group_link.group_id` (invalid event-scope links block) |
| `event_group_link.observed_via_scope_id`              | `observed_via_schedule_id`                                    |
| `event_observation.via_scope_id`                      | `via_schedule_id`                                             |
| `ingestion_ledger.scope_id`                           | `ingestion_ledger.schedule_id`                                |
| `subscription.scope_id`, `calendar_snapshot.scope_id` | `group_id`                                                    |
| `commune_reference.postal_codes[]`                    | `postal_code_reference` + `commune_postal_code`               |

## Invariants enforced by the migration

1. Every relationship target exists.
2. Every link row references the correct kind.
3. Every place has exactly one owner; no place is shared.
4. Every event may have zero groups.
5. Every event has at most one constituency per version.
6. Every postal-code/commune relationship is stored in both directions.
7. No schema change commits while an invariant fails.
