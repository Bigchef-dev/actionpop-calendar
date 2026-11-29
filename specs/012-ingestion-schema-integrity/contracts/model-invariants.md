# Contract: Model Invariants

**Feature**: `012-ingestion-schema-integrity`

These invariants are part of the data-layer contract. Application code may add stricter rules,
but it must never rely on an invariant being enforced only in application code.

## Relationship integrity

| ID     | Invariant                                                            | Failure          |
| ------ | -------------------------------------------------------------------- | ---------------- |
| MI-001 | Every foreign key targets an existing row in a declared table        | migration aborts |
| MI-002 | Every link table has both parents declared and reachable             | migration aborts |
| MI-003 | A normalised identifier maps to exactly one group or one event scope | insert rejected  |
| MI-004 | A group-event link references `action_group`, never `event_scope`    | insert rejected  |
| MI-005 | `observed_via_schedule_id` references an existing schedule           | insert rejected  |

## Ownership

| ID     | Invariant                                                     | Failure                |
| ------ | ------------------------------------------------------------- | ---------------------- |
| MO-001 | A place has exactly one owner, either one group or one event  | insert/update rejected |
| MO-002 | A place is never referenced by a second owner                 | unique constraint      |
| MO-003 | Deleting an owner cascades its place and coordinates          | no orphan remains      |
| MO-004 | Coordinates are both present or both absent and within bounds | insert/update rejected |

## Ingestion

| ID     | Invariant                                                                | Failure               |
| ------ | ------------------------------------------------------------------------ | --------------------- |
| MI-010 | `scope_schedule.subject_kind` identifies the single populated target     | CHECK constraint      |
| MI-011 | An event has zero, one or many group links                               | no minimum constraint |
| MI-012 | An event has at most one constituency per version                      | composite primary key |
| MI-013 | A reference link never mixes two reference versions                      | composite FK          |
| MI-014 | `ingestion_ledger` is unique per `(schedule_id, period_token)`           | unique constraint     |

## Administrative reference

| ID     | Invariant                                                                        | Failure      |
| ------ | -------------------------------------------------------------------------------- | ------------ |
| MR-001 | A postal code and a commune are related many-to-many                             | join table   |
| MR-002 | A commune belongs to exactly one department                                     | FK not null  |
| MR-003 | A commune may have no postal code and a postal code may have no commune          | rows allowed |
| MR-004 | An intercommunal membership references a commune and an EPCI of the same version | composite FK |

## Migration report contract

The audit that precedes the migration must evaluate every invariant above that can be checked
on legacy data and emit the format in [migration-report.md](./migration-report.md). A non-empty
blocking section prevents the migration from starting.
