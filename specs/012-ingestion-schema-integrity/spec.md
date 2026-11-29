# Feature Specification: Ingestion and Geographic Data Model Integrity

**Feature Branch**: `012-ingestion-schema-integrity`

**Created**: 2026-11-26

**Status**: Draft

**Input**: User description: "Revue critique du modèle de données d'ingestion et de géographie : incohérences structurelles bloquantes (entités référencées non déclarées, clés étrangères orphelines, tables de liaison isolées, cardinalités contradictoires), surcharge polymorphique de `INGESTION_SCOPE` et `LOCATION_RECORD`, et pièges du référentiel administratif français (codes postaux N:M, arrondissements et circonscriptions)."

## Why This Feature Exists

The ingestion model has grown by adding event, group and map capabilities on top of one
another. The result mixes three different concerns in the same records — the published
identity of a group, the short-lived scope of an event ingestion, and the operational state
of the crawler — and the documented model no longer matches itself: some relationships point
at entities that are not declared, some link tables are disconnected, and some cardinalities
contradict each other.

Those inconsistencies are not cosmetic. They make invalid data representable, they hide the
reason a group has no commune, and they make a future migration unsafe because the model
cannot say what a valid row is. This feature establishes one coherent, enforceable model for
ingestion and geography before any physical change is attempted.

## Scope

In scope:

- Make every entity and relationship in the ingestion/geographic model explicit, declared
  and internally consistent.
- Separate the responsibilities currently merged into the ingestion scope: group identity,
  event ingestion scope, and operational scheduling state.
- Give places and coordinates an unambiguous owner and an optional existence.
- Correct the French administrative reference model: commune and postal code as a
  many-to-many relationship, at most one constituency observation per event, and explicit
  department, commune, intercommunal authority and constituency entities. Region and
  arrondissement are out of scope.
- Allow an event to exist with no organising group.
- Preserve every existing record and report, not silently discard, data that cannot satisfy
  the new rules.

Out of scope:

- New public API fields or routes; existing public contracts keep their behaviour.
- Changing ingestion idempotence, scheduling, attribution or freshness rules.
- Choosing the physical database engine, ORM, spatial extension or migration tooling.
- Historical reporting, analytics or operator dashboards beyond the migration report.
- Cleaning up source data that is wrong upstream.

## Clarifications

### Session 2026-11-27

- Q: Faut-il conserver la région et l’arrondissement dans le référentiel administratif de cette feature ? → A: Non. Supprimer la région et l’arrondissement ; conserver le département, la commune, les codes postaux N:M, l’EPCI et la circonscription.

### Session 2026-11-26

- Q: Comment le modèle doit-il séparer l'identité d'un groupe, le scope d'ingestion d'un événement et l'état opérationnel de planification ? → A: Trois entités distinctes : groupe publié, scope d'ingestion événement, état de planification.
- Q: Deux événements situés à la même adresse doivent-ils partager un même lieu, ou chaque propriétaire doit-il avoir son propre lieu ? → A: Un lieu par propriétaire, sans partage ni déduplication.
- Q: Quels niveaux du référentiel administratif français doivent être traités dans cette feature ? → A: Codes postaux N:M, département, commune, EPCI et circonscription. La région et l’arrondissement sont explicitement hors périmètre.
- Q: Que doit-il advenir des enregistrements existants qui ne peuvent pas satisfaire les nouvelles règles ? → A: Rapport détaillé et migration bloquée jusqu'à décision explicite d'un opérateur.
- Q: La bascule vers le nouveau modèle doit-elle se faire pendant une fenêtre de maintenance, ou en continu avec une période de compatibilité ? → A: Fenêtre de maintenance planifiée, service indisponible pendant la bascule.

## User Scenarios & Testing _(mandatory)_

### User Story 1 - Trust the declared model (Priority: P1)

As an architect, I can trust that every relationship in the documented model resolves to a
declared entity, so a future change or migration is based on a model that describes itself
completely.

**Why this priority**: An undeclared target or a disconnected link table invalidates every
downstream decision; nothing else can be reviewed until the model is whole.

**Independent Test**: Validate the model mechanically and by review: every relationship has a
declared target with an identity, every link table is connected to both parents, and a
deliberately broken relationship is reported instead of accepted.

**Acceptance Scenarios**:

1. **Given** the documented model, **When** it is validated, **Then** no relationship refers to
   an undeclared entity and no link table is isolated.
2. **Given** a model where a foreign key targets a non-existent entity, **When** validation
   runs, **Then** it fails and names the relationship.
3. **Given** a model where a link table is declared without either parent, **When** validation
   runs, **Then** it fails and names the link table.

---

### User Story 2 - Keep group and event identity unambiguous (Priority: P1)

As a data steward, I can rely on a group identifier never denoting an event and on a
group-event link never pointing at an event ingestion scope, so cross-kind corruption cannot
be created silently.

**Why this priority**: Identifier collisions and cross-kind links corrupt the catalogue and
the attribution history; they must be impossible, not merely unlikely.

**Independent Test**: Feed a corpus containing a group and an event with the same source
identifier, then attempt to link them and to query them by kind; each operation must resolve
to the intended kind and the invalid link must be rejected.

**Acceptance Scenarios**:

1. **Given** a group and an event whose source identifiers are identical, **When** both are
   stored, **Then** they remain two distinct records and each is retrieved by its kind.
2. **Given** an event ingestion scope, **When** a group-event link is requested, **Then** the
   link is rejected because the target is not a group.
3. **Given** an operational scheduling state change, **When** it is applied, **Then** the
   published group identity and its catalogue fields are unchanged.
4. **Given** a scope identifier with mixed case or surrounding spaces, **When** it is stored
   and then looked up, **Then** the `lower(trim(...))` comparison key used by the unique index
   matches and exactly one record is returned.

---

### User Story 3 - Attach a place exactly once (Priority: P2)

As a product owner, I know an online event needs no place, a place belongs to at most one
owner, and coordinates are optional, so the calendar never invents a location or loses an
address because geocoding failed.

**Why this priority**: Wrong or shared places produce wrong territorial answers and wrong
localisation; optional coordinates are already a promise of the product.

**Independent Test**: Create an online event with no place, an event with a place and no
coordinates, and a group with its own place; verify each is valid, that a place cannot be
claimed by two owners, and that deleting an owner cannot leave an orphan place.

**Acceptance Scenarios**:

1. **Given** an event with no physical address, **When** it is published, **Then** it remains
   valid and is not attached to a place.
2. **Given** a place with text fields but no coordinates, **When** it is read, **Then** the
   textual address is returned without requiring a coordinate record.
3. **Given** a place already owned by a group, **When** an event is attached to it, **Then**
   the attachment is rejected.
4. **Given** an owner is removed, **When** the removal completes, **Then** no place record
   remains reachable only from that owner.

---

### User Story 4 - Represent French geography faithfully (Priority: P2)

As a data steward, I can record a commune with several postal codes, a postal code covering
several communes, and the administrative parents of a commune, so geographic searches and
group listings answer with the real territory.

**Why this priority**: The current single postal code and missing parents make joins
incorrect, especially for large cities and rural groupings; the error is visible to visitors.

**Independent Test**: Load a reference sample with a multi-postal commune, a shared postal
code, an overseas commune and a commune without an intercommunal authority; verify each
relationship is representable and retrievable.

**Acceptance Scenarios**:

1. **Given** a commune with three postal codes, **When** it is referenced, **Then** all three
   are retained and any of them resolves the commune.
2. **Given** a postal code shared by four communes, **When** it is referenced, **Then** all
   four remain reachable from that code.
3. **Given** an event whose point lies in one constituency, **When** it is attached, **Then**
   at most one constituency link exists and it is navigable. No arrondissement link exists.
4. **Given** a commune with no intercommunal authority, **When** it is stored, **Then** the
   absence is explicit and does not prevent the commune from existing.

---

### User Story 5 - Accept events without organisers (Priority: P3)

As an ingestion operator, I can ingest and publish an event that states no organising group,
so event-only scopes remain valid without pretending to be a group.

**Why this priority**: It is a correctness rule already promised by event ingestion; the
current model contradicts it at the relationship level.

**Independent Test**: Ingest an event with zero groups, one group and three groups; each must
be accepted, stored once, and every group link must reference a real group.

**Acceptance Scenarios**:

1. **Given** an event stating no group, **When** it is published, **Then** it has no group link
   and remains retrievable.
2. **Given** an event stating three groups, **When** it is published, **Then** it is stored once
   with three group links.
3. **Given** an event ingestion scope, **When** the event is published, **Then** no synthetic
   group or placeholder link is created.

---

### Edge Cases

- Two source records of different kinds share the same identifier, including after
  normalisation (case, accents, surrounding spaces).
- An event has a point on the boundary of two constituencies.
- A commune changes department, merges, or becomes a commune nouvelle while historical
  events still reference the old commune.
- A postal code exists without any commune, or a commune has no postal code.
- Coordinates have only one of latitude/longitude, or fall outside valid bounds.
- A place's owner is deleted, deactivated or retired while events still reference it.
- A legacy row cannot satisfy a new rule (cross-kind link, missing parent, shared place).
- The reference dataset has no active version when a group or event is enriched.
- An event's stated address is absent but coordinates are present.

## Requirements _(mandatory)_

### Functional Requirements

**Model completeness**

- **FR-001**: Every entity referenced by a relationship MUST be declared with a stable
  identity and the attributes used by that relationship.
- **FR-002**: Every foreign key MUST target a declared entity; an undeclared target MUST make
  model validation fail.
- **FR-003**: Every link entity MUST be connected to all its parents and take part in
  integrity checks; an isolated link entity MUST make model validation fail.
- **FR-004**: The documented conceptual model and the implemented model MUST agree; a
  deliberate divergence MUST be documented next to the model.

**Identity and scope**

- **FR-005**: A group identity and an event identity MUST occupy non-colliding spaces; the same
  source value MUST NOT denote both.
- **FR-006**: Operational scheduling state MUST be distinguishable from published group
  identity, and a rule that applies to only one kind MUST be enforced rather than assumed.
- **FR-007**: A group-event link MUST reference a group participant; an event ingestion scope
  MUST NOT satisfy the group side.
- **FR-008**: The normalised comparison key of a scope MUST be derived automatically so it
  cannot drift from the identity it represents.

**Place and coordinates**

- **FR-009**: An event MUST allow zero or one place; an event with no physical address MUST be
  valid.
- **FR-010**: A place MUST have at most one owner, either an event or a group, and MUST NOT be
  claimable by a second owner.
- **FR-011**: Coordinates MUST be optional and MUST exist as a complete pair or not at all;
  reading a place MUST NOT require a separate coordinate identity.
- **FR-012**: A place MUST store its structured address exactly once, as
  `name`/`address1`/`address2`/`zip`/`city`; `full_address` and `short_address` MUST be verbatim
  source values or absent and MUST NOT be re-derived from the components.

**Administrative reference**

- **FR-013**: The relationship between communes and postal codes MUST support many communes
  per postal code and many postal codes per commune.
- **FR-014**: Department, commune, intercommunal authority and constituency MUST each be
  declared with an identity, and their parent relationships MUST be explicit. Region and
  arrondissement MUST NOT appear in the model.
- **FR-015**: A commune MUST belong to exactly one department; intercommunal membership MUST
  be represented as its own explicit relationship.
- **FR-016**: An event's point MUST resolve to at most one constituency, and that link MUST be
  connected to both the event and the constituency reference entity.

**Event and group links**

- **FR-017**: An event MUST be allowed to link to zero or more groups.
- **FR-018**: An event with no group MUST NOT require a synthetic group or a placeholder link.

**Data preservation**

- **FR-019**: The migration MUST preserve every existing record count and valid relationship;
  rows that cannot satisfy the new rules MUST be reported with their identifier and reason.
- **FR-020**: The public calendar, search, feed and group listing MUST keep their existing
  behaviour and response contracts after the model change.

### Key Entities

- **Group**: A published organiser identity with a stable identifier, catalogue attributes and
  an optional place.
- **Event Ingestion Scope**: A short-lived retrieval target for one event, carrying its end
  time and retrieval state but no group catalogue attributes.
- **Scheduling State (`scope_schedule`)**: Discovery source, map status and retrieval status;
  belongs to the ingestion pipeline, not to the published group or event.
- **Event Record**: The published event with its idempotence fields, lifecycle status and
  optional place.
- **Event-Group Link**: The co-organisation relationship between one event and one or more
  groups, never an event scope.
- **Place**: The address of one owner, either an event or a group, with optional coordinates.
- **Coordinates**: An optional complete latitude/longitude pair belonging to a place.
- **Processing Period**: The UTC slot that bounds an ingestion cycle.
- **Department**: A French administrative department containing communes.
- **Commune**: An INSEE commune with one department parent, many postal codes and an optional
  intercommunal membership.
- **Postal Code**: A postal routing code shared by zero, one or many communes.
- **Intercommunal Authority (EPCI)**: A public intercommunal territory with an identity and
  explicit commune memberships.
- **Constituency (Circonscription)**: A legislative constituency referenced by an event.

## Success Criteria _(mandatory)_

### Measurable Outcomes

- **SC-001**: Model validation reports zero undeclared relationship targets and zero isolated
  link entities; a deliberately broken model is rejected in 100% of cases.
- **SC-002**: In a mixed corpus containing 10,000 groups and events, including identical source
  identifiers, 100% of records resolve to the intended kind and 100% of cross-kind links are
  rejected.
- **SC-003**: 100% of online events and 100% of events without coordinates are accepted and
  readable with their textual address.
- **SC-004**: 100% of multi-postal and shared-postal test cases (including Paris, Lyon,
  Marseille and a rural shared code) resolve every commune and every postal code in both
  directions.
- **SC-005**: After migration, record counts and valid relationships are unchanged; 100% of
  rejected legacy rows appear in the migration report with an identifier and a reason, and
  none is silently deleted.
- **SC-006**: 100% of events stating zero groups are published without a group link, and an
  event stating three groups remains one event with three links.
- **SC-007**: Every relationship shown in the documented model appears in the validation
  report, and no relationship exists only in the implementation.
- **SC-008**: The public calendar, search, feed and group listing return the same contracts and
  no slower than the agreed baseline for the existing test corpus.

## Assumptions

- The reviewed model is `docs/data-oriented.mmd`; the implemented schema is the source of
  truth for current behaviour, and both must converge.
- The ingestion scope responsibilities are modelled as three distinct concepts: published
  group identity, event ingestion scope, and operational scope state. A single polymorphic
  record is not kept as the long-term shape.
- The administrative levels in scope are: postal codes as many-to-many, department, commune,
  intercommunal authority and constituency. Region and arrondissement are out of scope.
- A geolocated event belongs to at most one constituency.
- Constituency is in scope as a reference entity even when no public route exposes it yet; the
  intercommunal authority already exists.
- Places are not shared between owners; two owners at the same address receive two place
  records, and deduplication is out of scope.
- Postal-code authority is the official postal dataset, cross-referenced with INSEE commune
  codes; the code remains a string because leading zeros are significant.
- Existing ingestion idempotence, scheduling and public contracts are preserved; this feature
  changes the shape of the model, not the product behaviour.
- Legacy data that cannot satisfy the new rules is reported with its identifier and reason, and
  the migration stops until an operator explicitly decides its fate; nothing is deleted
  automatically.
- The migration is performed during a planned maintenance window; no zero-downtime requirement
  is assumed for the internal model change.
