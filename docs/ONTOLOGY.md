# Databricks-style Unity Ontology Layer (Infinitum Ontology)

## Overview
The Infinitum Ontology module implements a Palantir/Databricks-style Unity Ontology layer in TypeScript/Node.js, providing semantic object registry, directional links, governed metrics, lineage tracking, action bindings with RBAC/ABAC policies, and a query/indexing engine.

## Core Components
1. **Semantic Object & Relationship Registry**: Typed Object Types, Link Types with cardinality constraints, and governed Property/Metric Definitions.
2. **Lineage & Provenance Graph**: Object and field-level lineage tracking with impact analysis.
3. **Governed Action Types & Agent Bindings**: Declarative action execution, parameter validation, role/attribute policy checks, dry-run simulation, and immutable hash-chained audit logging.
4. **Query & Indexing Engine**: Filtered object search, graph link traversal, and semantic metric aggregations with persistence round-trip.

## Registry (implemented: `Packages/InfinitumKit/ontology.ts`)
Runs on Node >= 22.6 with no build step (type stripping; only erasable TypeScript syntax). Tests: `tests/ontology.test.mjs`, run by `npm test`.

- **Object Types**: `registerObjectType({ id, displayName, primaryKey, properties, version, tags, metadata })`.
  Property types: `string`, `number`, `integer`, `boolean`, `timestamp` (ISO 8601), `json`, `enum` (with `values`), `array` (with `items`).
  The primary key defaults to `id` and must be a string or integer. Properties may carry governance `tags` (e.g. `pii`), which column policies will use.
- **Versioning**: semver. Re-registering an identical definition is a no-op. Any change needs a higher version.
  Breaking changes (a removed property, a changed type, a new required property, a narrowed enum, a changed primary key) need a MAJOR bump,
  and they are refused while a metric still uses a removed property. Every change is recorded in `versionHistory()` with timestamp and added/removed/changed fields.
- **Deprecation**: `deprecateObjectType(id, reason, replacedBy?)` hides the type from `listObjectTypes()`, refuses new writes and refuses new links to it.
- **Write validation**: `validateObject(type, obj, { partial })` lists every problem; `assertValidObject` throws `OntologyError` with `code` and `details`.
- **Link Types**: `registerLinkType({ id, sourceType, targetType, cardinality, directional, inverseName })`, with cardinality
  `one-to-one`, `one-to-many`, `many-to-one` or `many-to-many`. Both ends must be registered and not deprecated, and undirected links must be symmetric.
  `checkLinkCardinality(linkType, source, target, existingLinks)` is the per-write check that the object store calls.
- **Metrics**: one canonical computation per id. `aggregate` metrics (`count`, `countDistinct`, `sum`, `avg`, `min`, `max`, with optional filters) are type-checked
  against the object type. `derived` metrics (`ratio`, `difference`, `sum`, `product`) combine two registered metrics. Changing a computation needs a higher version.
- **Persistence**: `JSON.stringify(registry)` / `Registry.fromJSON(snapshot)` (format `infinitum-ontology/registry` v1) re-validate everything on load.

Error codes: `invalid_object_type`, `invalid_object`, `invalid_link_type`, `invalid_metric`, `version_conflict`, `breaking_change`, `dependency`, `deprecated`, `unknown_object_type`, `invalid_snapshot`.

Still to come: the object/link store with persistence, lineage and impact analysis, action types with policies, dry-run and a hash-chained audit log, the query engine, the agent/HTTP surface, and seed types for this product.

## Object and link store (implemented: `Packages/InfinitumKit/ontology-store.ts`)

`ObjectStore` holds object instances and links over a `Registry`.

- `put(type, properties, { expectedVersion })` validates against the object type, refuses deprecated types, and keys by the primary key. Each object has a per-object `version` (optimistic concurrency via `expectedVersion`), `createdAt` and `updatedAt`. Stored copies are frozen.
- `patch(type, key, changes)` merges a partial update; `null` clears an optional field; the primary key cannot change.
- `delete(type, key, { cascade })` refuses while links touch the object (`has_links`) unless `cascade` removes them too.
- `link(linkType, source, target, properties?)` requires both ends to exist and the link type's cardinality to hold (`cardinality` error otherwise). Linking is idempotent. Undirected same-type links are stored once in canonical order. `unlink`, `linksOfType`, `linksOfObject`.
- Persistence: `save(path)` writes one JSON file (`infinitum-ontology/store` v1, registry included) atomically via temp file + rename, mode 0600. `ObjectStore.load(path)` re-validates every object and link and reports all problems in one `invalid_snapshot` error. A missing file with `{ registry }` gives an empty store.

Error codes: `invalid_object`, `unknown_object_type`, `deprecated`, `conflict`, `not_found`, `has_links`, `unknown_link_type`, `cardinality`, `invalid_link`, `invalid_snapshot`.

## Lineage and impact analysis (implemented: `Packages/InfinitumKit/ontology-lineage.ts`)

`LineageGraph` is a directed acyclic provenance graph. Node ids are `<kind>:<name>`. The kinds are `source`, `transform`, `object`, `field`, `metric`, `consumer`, `agent` and `action`. `lineageId.object('session')`, `lineageId.field('session', 'costUsd')` and `lineageId.metric('totalCost')` build the canonical ids.

- `syncFromRegistry(registry)` derives object, field and metric nodes. It adds `field -> object` (`partOf`) edges and input `-> metric` (`computes`) edges. Inputs are the aggregated column, every filter column (or the object itself for `count(*)`), and both inputs of a derived metric. Each edge carries a readable transform, e.g. `SUM(costUsd) WHERE status eq "done"`. Running it again is idempotent. Registry nodes and edges that no longer exist are removed, and declared edges that touch a removed column go with it. Declared nodes are never removed.
- `addNode(id, { description, owner, metadata, actor })` declares sources, transforms, consumers, agents and actions. When the graph has a registry, object, field and metric ids must exist in it. `addEdge(from, to, kind, { transform })` takes kind `feeds`, `partOf`, `computes`, `reads` or `writes`. It requires both ends and refuses self-loops and cycles (`lineage_cycle`).
- `upstream(id, { depth })` and `downstream(id, { depth })` return each node at most once, nearest first, with its hop distance and a shortest path. Going downstream, a `partOf` edge is containment, not data flow: the object is affected, but object-level dependents such as `count(*)` are not reached through a single column.
- `impact(id)` answers "what is affected if this changes?" and groups results by kind. For an object it includes the dependents of every column. Ties between equal paths are broken the same way each time, so a reloaded graph gives the same report.
- Audit: every node and edge has `createdAt`, and nodes also have `updatedAt`. Every change is appended to an event log (`seq`, `at`, `op`, `id`, optional `actor`). `history(id?)` returns copies, and stored nodes and edges are frozen.
- Persistence: `save(path)` writes one JSON file (`infinitum-ontology/lineage` v1) atomically, mode 0600. `LineageGraph.load(path, { registry })` re-validates ids, registry references and acyclicity, and refuses an event log with gaps.

Error codes: `invalid_lineage`, `lineage_cycle`, `not_found`, `invalid_query`, `invalid_snapshot`.
