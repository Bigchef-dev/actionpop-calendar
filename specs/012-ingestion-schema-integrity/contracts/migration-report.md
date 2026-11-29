# Contract: Migration Audit Report

**Feature**: `012-ingestion-schema-integrity`

## Format

```json
{
  "generatedAt": "2026-11-26T22:00:00.000Z",
  "database": "actionpop",
  "blocking": [
    {
      "rule": "cross_kind_group_link",
      "count": 3,
      "samples": [
        { "eventId": "e-1", "scopeId": "event:42", "reason": "target scope is not a group" }
      ]
    }
  ],
  "warnings": [{ "rule": "no_postal_code", "count": 12, "samples": [{ "communeId": "01001" }] }],
  "counts": {
    "groups": 35210,
    "eventScopes": 842,
    "places": 21004,
    "mapObservations": 3406
  }
}
```

## Rules

- `blocking` must be empty before the migration starts; any entry exits with code `2`.
- `warnings` never block but must be listed in the operator output.
- Each `samples` entry is capped at 50 identifiers; the full count is always reported.
- Identifiers are source identifiers, never internal row numbers.
- The report is written to stdout and optionally to a file (`--output path`).

## Exit codes

| Code | Meaning                                       |
| ---- | --------------------------------------------- |
| 0    | no blocking finding; migration may proceed    |
| 1    | audit could not run (connection, permissions) |
| 2    | blocking findings; operator decision required |

## Blocking rules

- `cross_kind_group_link`: `event_group_link.scope_id` points at an event scope.
- `shared_place`: one place is referenced by several owners.
- `orphan_place`: a place is referenced by no owner.
- `invalid_coordinates`: one coordinate is present without the other, or out of range.
- `missing_reference_parent`: a commune without department.
- `invalid_observed_via`: an observation or link points at an unknown scope.

## Non-blocking warnings

- `no_postal_code`: a commune has no postal code.
- `empty_constituency_reference`: no constituency dataset was imported.
