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

## Actions, policies and the audit log (implemented: `Packages/InfinitumKit/ontology-actions.ts`)

An Action Type is a declarative, governed write bound to one Object Type: `{ id, objectType, kind: "create" | "modify" | "delete", parameters, edits?, preconditions?, agentCallable? }`.

- `parameters` are typed like registry properties (`string`, `number`, `integer`, `boolean`, `timestamp`, `json`, `enum`, `array`). `modify` and `delete` automatically get a required parameter named after the primary key, which identifies the target. Unknown parameters are refused.
- `edits` maps a property to `{ param }` or a literal `{ value }`. Without `edits`, each parameter writes the property of the same name. Literal values are checked against the property type when the action is registered.
- `preconditions` are registry filters the current object must satisfy, e.g. `status eq "running"`. Values may be `$param.<name>`.
- `ActionRegistry.run(id, params, principal, { dryRun, expectedVersion, viaAgent })` checks, in order: the parameters, that the target exists (or for create, that it does not), the preconditions, the planned state against the registry schema, and the row and column policies. Then it commits through the `ObjectStore` with an optimistic version check. Validation and policy failures do not throw: the result has `ok: false`, `outcome` (`rejected` or `denied`) and `errors`.
- Dry run: `{ dryRun: true }` runs every check, including policy, and returns `plan` (`before`, `after`, per-column `changes`) without touching the store.

### Policies (RBAC + ABAC, row- and column-level)

`PolicyEngine` rules: `{ id, effect: "allow" | "deny", roles?, operations?, objectTypes?, where?, hideProperties?, hideTags? }`. Operations are `read`, `action:<id>`, `action:*` or `*`.

- Default deny. A matching deny rule beats every allow rule.
- `where` filters are row-level and may reference principal attributes (`$principal.team`, `$principal.id`). For `modify`, the policy is checked on the row before and after the change, so nobody can move a row out of their own scope.
- `hideProperties` and `hideTags` are column-level. Hidden columns are removed by `filterRead(principal, objects)` and cannot be written by actions. A rule's column restriction applies whenever its role, operation and type match, whatever its `where` says.

### Audit log

`AuditLog` records every attempt: `committed`, `dry_run`, `denied` and `rejected`. Each entry has `seq`, `at`, actor and roles, action, object type and key, the policy rules applied, params, the change set, `prevHash` and `hash`. The hash is the SHA-256 of the entry's canonical (key-sorted) JSON, and the first entry chains from 64 zeros.

- Entries are deeply frozen, and `list()` returns a copy, so nothing can be edited or removed in memory.
- With `path`, each entry is appended as one JSON line (mode 0600). On load the whole chain is verified, and an edited, dropped or reordered line fails with `audit_corrupt`. `verify()` and `head()` are available at runtime.
- Values of parameters and columns tagged `pii` or `secret` are logged as `[redacted]`.

### Agent surface

`toolDescriptors()` returns MCP-style tools (`ontology_action_<id>`, with a JSON Schema `inputSchema`) for non-deprecated actions that have `agentCallable` set. Agent callers pass `{ viaAgent: true }`, and actions marked `agentCallable: false` are then denied.

Error codes: `invalid_action`, `invalid_policy`, `audit_corrupt`.

## Query and indexing engine (implemented: `Packages/InfinitumKit/ontology-query.ts`)

`new QueryEngine(store, { policies? })` reads from an `ObjectStore`. When a `PolicyEngine` is given, every call needs a `Principal`, and you get `forbidden` without one. Without one, the engine is for trusted in-process services only.

- `search({ type, where, orderBy, limit, offset, select }, principal)` returns `{ objects, total, scanned, index? }`. `where` uses the registry filter ops (`eq ne gt gte lt lte in exists`). Sorting puts missing values last and breaks ties on the primary key. `limit` is 1..1000 (default 100). `select` always keeps the primary key.
- Indexes: an `eq`/`in` filter on a scalar property builds an equality index for that property on first use. The engine picks the most selective one, and `index`/`scanned` show which index it used. Indexes and the link adjacency index are dropped whenever `store.revision` changes (every put, patch, delete, link and unlink increments it), so a stale index is never used. Numbers and strings never share an index bucket.
- `get(type, key, principal)` returns `undefined` if the object is missing or the principal can't read it.
- `neighbours(type, key, { linkTypes, direction }, principal)` lists linked objects with the link type and the `out`/`in` direction. `direction` is `out`, `in` or `both` (the default). Undirected link types are walked both ways whatever the direction.
- `traverse(type, key, { maxDepth = 2, linkTypes, direction, limit }, principal)` is breadth-first reachability. Each result has its depth and the shortest path to it (`via`).
- `paths(from, to, { maxDepth = 3, maxPaths = 10, ... }, principal)` returns simple paths (no repeated object), shortest first, with `truncated` set when `maxPaths` or the expansion budget cut the search. `maxDepth` is capped at `MAX_DEPTH` (6).
- `aggregate(metricId, { groupBy, where }, principal)` computes a governed metric from its single canonical definition. Aggregate metrics apply their own `filters` and then `where`. Derived metrics (`ratio`, `difference`, `sum`, `product`) combine their inputs group by group. A group missing from one input uses that input's empty value: 0 for count, countDistinct and sum, and null otherwise. A ratio with a zero denominator is `null`. Rows come back sorted by the group values, with `metric`, `version` and `unit`.

Policies apply to every read. Rows the principal can't read are not returned, are not walked through during traversal, and are not counted in metrics. An unreadable start object gives `not_found`, so it can't be probed. If a filter, sort, select, group-by, metric property or metric filter touches a column hidden from the principal, the query fails with `forbidden_column` instead of leaking that column through the result.

There is no separate query store. Data is persisted with `ObjectStore.save()`/`load()`, and a reloaded store gives the same query results; the tests check this.

Error codes: `invalid_query`, `unknown_type`, `unknown_metric`, `forbidden`, `forbidden_column`, `not_found`.

## HTTP and agent surface (implemented: `Packages/InfinitumKit/ontology-api.ts`)

`createOntologyApi({ query, actions, lineage?, basePath? })` turns the query engine, action registry and optional lineage graph into a transport-neutral JSON API. `createOntologyHttpServer(api, { resolvePrincipal?, maxBodyBytes?, onError? })` wraps it in a `node:http` server (GET for reads, POST with a JSON body for queries and actions) and `listenOntologyServer(server, { port?, host? })` binds it (default `127.0.0.1`, ephemeral port) and resolves `{ url, port }`.

Every response uses one envelope: `{ ok: true, data }` or `{ ok: false, error: { code, message, details? } }`. A failed action call also returns the full `ActionResult` in `data` (plan and audit entry included). Errors map to HTTP statuses: `forbidden`/`forbidden_column`/`denied` 403, `unauthenticated` 401, `not_found`/`unknown_type`/`unknown_metric`/`unknown_tool`/`route_not_found` 404, `invalid_query`/`invalid_metric`/`invalid_object`/`invalid_json` 400, `method_not_allowed` 405, `conflict` 409, `payload_too_large` 413, `rejected` 422, `lineage_unavailable` 501, other ontology errors 400, anything else 500 (`internal_error`, message hidden). `errorStatus(code)` exposes the table.

Routes (relative to `basePath`, default `/ontology`):

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/schema` | Everything an agent needs first: object types, link types, metrics, actions and tools |
| GET | `/types`, `/types/:id` | Object type list / one type with its typed properties and tags |
| GET | `/links`, `/metrics`, `/actions` | Link types, governed metrics, action types |
| POST | `/query/search` | `SearchQuery` body -> `{ objects, total, scanned, index? }` |
| GET | `/objects/:type/:key` | One policy-filtered object (unreadable looks like `not_found`) |
| GET | `/objects/:type/:key/neighbours` | `?linkTypes=a,b&direction=out\|in\|both` |
| GET | `/objects/:type/:key/traverse` | `?maxDepth=&limit=&linkTypes=&direction=` (depth capped at 6) |
| POST | `/paths` | `{ from: {type,key}, to: {type,key}, maxDepth?, maxPaths?, linkTypes?, direction? }` |
| POST | `/metrics/:id/aggregate` | `{ groupBy?, where? }` -> governed metric rows |
| POST | `/actions/:id/run` | `{ params, dryRun?, expectedVersion? }` -> `ActionResult` |
| GET | `/tools` | MCP-style tool descriptors (reads + agent-callable actions) |
| POST | `/tools/call` | `{ name, arguments }` -> dispatches to a read tool or an action |
| GET | `/audit` | `?limit=&objectType=&key=&actor=&action=` -> the tail of the hash-chained audit log with `total` and `head` |
| GET | `/lineage/impact` | `?type=&property=&depth=` -> impact report (needs a lineage graph) |
| GET | `/lineage/upstream`, `/lineage/downstream` | `?id=object:session&depth=` |
| GET | `/lineage/history` | `?id=` -> lineage change events |

Numeric primary keys are coerced from URL path segments (an `integer` key `7` is looked up as the number 7). Query strings on an in-process `api.handle({ path: "/ontology/lineage/impact?type=session" })` call are parsed too; an explicit `query` object wins over the path.

**Identity.** The caller's `Principal` always comes from the transport: `ApiRequest.principal` in-process, or the `resolvePrincipal(req)` hook over HTTP (verify a bearer token there, e.g. a Cumulus ID token, and return `{ id, roles, attributes }`). It is never read from the request body. A hook that throws `OntologyError("unauthenticated", ...)` yields 401. Anonymous calls are allowed only when no `PolicyEngine` is attached to the query engine; with policies they get `forbidden`, and every read, traversal, metric and tool call is row- and column-filtered exactly as the Query Engine section describes.

**Actions over this surface always run with `viaAgent: true`.** Actions with `agentCallable: false` are denied (403) on both `/actions/:id/run` and `/tools/call`, and are not listed in `/tools`. Trusted in-process services that need those actions call `ActionRegistry.run()` directly.

**Agent tools.** `api.tools()` (also `GET /tools` and `/schema`) returns JSON Schema descriptors: `ontology_list_types`, `ontology_describe_type`, `ontology_search`, `ontology_get`, `ontology_neighbours`, `ontology_traverse`, `ontology_paths`, `ontology_aggregate`, `ontology_impact` (only when a lineage graph is attached), plus `ontology_action_<id>` for each non-deprecated agent-callable action. `POST /tools/call { name, arguments }` runs the tool for the transport principal; an action tool's `arguments` are the action's parameters.

**HTTP adapter limits.** Bodies are capped at `maxBodyBytes` (default 1 MiB, `payload_too_large` beyond it; a declared `Content-Length` over the cap is refused before reading). Malformed JSON gives `invalid_json`. Responses are `application/json; charset=utf-8` with `cache-control: no-store` and `x-content-type-options: nosniff`. Unexpected errors go to `onError` and return a generic 500.

```ts
const api = createOntologyApi({ query, actions, lineage });
const server = createOntologyHttpServer(api, { resolvePrincipal: verifyToken });
const { url } = await listenOntologyServer(server, { port: 8787 });
```

Error codes added here: `route_not_found`, `method_not_allowed`, `unknown_tool`, `invalid_json`, `payload_too_large`, `lineage_unavailable`, `unauthenticated` (from a `resolvePrincipal` hook).

## App domain seed (`ontology-seed.ts`)

`seedAppOntology({ appsDir })` builds the whole stack for this product's real data model and returns
`{ registry, store, policies, audit, actions, lineage, query, api, syncSessionLinks }`.

- **Object types**: `product` (Swift `ProductConfig`, loaded from every `Apps/<name>/Product.json`),
  `endpoint` (home, mirror, in-app host), `issuer` (Cumulus ID issuer), `appSession` (`CumulusSession`
  facts; the bearer token is never stored, `displayName`/`profileJSON` are `pii`, `tokenFingerprint` is `secret`).
- **Links**: `endpointOf` (endpoint -> product), `trustsIssuer` (product <-> issuer, many-to-many),
  `sessionFor`, `issuedBy`. `syncSessionLinks()` links sessions from their properties.
- **Metrics**: `productCount`, `analyticsProducts`, `analyticsShare`, `endpointCount`, `mirrorCount`,
  `mirrorsPerProduct`, `activeSessions`.
- **Actions**: `signInSession` and `signOutSession` (app role only, not agent-callable) and
  `disableProductAnalytics` (agents may switch analytics off, never on; there is no enable action).
- **Lineage**: `source:Product.json` -> `transform:ProductConfig.decode` -> product/endpoint/issuer;
  `source:cumulus-id-token` -> `transform:CumulusID.parseToken` -> `appSession`; consumers `AppModel`,
  `ProductAnalytics`, `Handoff`, `SessionStore`; metrics -> `agent:architect`.
- **Policies** (`defaultRules()`): `admin` everything; `app` and `agent` read with `secret` hidden;
  agents also lose `pii` on sessions. Extra rules can be passed via `options.rules`.

## Persistence bootstrap

`seedAppOntology({ dataDir })` makes the app ontology durable. With a `dataDir`:

- `audit.jsonl` is appended per entry (hash-chained, verified on boot; a tampered log throws `audit_corrupt`).
- `persist()` writes `store.json` (registry, objects, links) and `lineage.json` atomically (temp file + rename, mode 0600).
- If `store.json` exists on the next boot, the store and lineage are restored from it instead of re-seeded from `Apps/*/Product.json` (`restored: true`). Actions, policies, query engine and API are re-wired on top, so new audit entries continue the same chain.
- A corrupt `store.json` throws `invalid_snapshot`; nothing is written until `persist()` is called. `persist()` without a `dataDir` throws.

To pick up new `Product.json` changes after a restore, delete `store.json` (the app domain re-seeds; sessions are session state and are lost) or `put()` the changed products.

## Running the server

`Packages/InfinitumKit/ontology-server.ts` seeds (or restores from `dataDir`) the app ontology and serves the HTTP/agent surface behind bearer-token auth.

- Library: `startAppOntologyServer({ tokens, dataDir?, port?, host? })` returns `{ ontology, server, url, close() }`; `close()` persists when a `dataDir` is set. At least one token is required; unknown or missing tokens get 401. Token comparison is constant-time.
- CLI: `ONTOLOGY_TOKENS='{"<token>":{"id":"agent:a","roles":["agent"]}}' node Packages/InfinitumKit/ontology-server.ts` (optional `ONTOLOGY_DATA_DIR`, `ONTOLOGY_PORT` default 8787, `ONTOLOGY_HOST` default 127.0.0.1). Tokens are never logged.
- Reuse in other products: call `createOntologyApi`/`createOntologyHttpServer` with that product's own registry, store, policies and actions; only `ontology-seed.ts` is app-specific.

## Extending the ontology

1. **Add an object type.** In `registerAppDomain()` (`ontology-seed.ts`) call `r.registerObjectType({ id, primaryKey, properties, tags })`. Mark sensitive properties with `pii`/`secret` tags so default policies mask them. Changing a registered type bumps its schema version; removals should be deprecated, not deleted.
2. **Add a link type.** `r.registerLinkType({ id, source, target, cardinality })`; source/target types and cardinality are enforced on every write.
3. **Add a metric.** Register one canonical computation per metric; consumers call `query.aggregate(id, filters, principal)` or `POST /metrics/:id/aggregate`.
4. **Add lineage.** Add nodes and edges to the `LineageGraph` (source -> transform -> object/field -> consumer) so `/lineage/impact` covers the new field.
5. **Add an action.** Register an Action Type bound to an object type with typed params, preconditions and a policy rule. Set `agentCallable: true` only if agents may run it; every run, including dry runs that are denied, lands in the hash-chained audit log.
6. **Add a test** in `tests/ontology-*.test.mjs`; `npm test` picks it up automatically.

### Reuse in other products
The modules under `Packages/InfinitumKit/ontology*.ts` have no app-specific imports except `ontology-seed.ts`. A sibling product supplies its own `registerXDomain()` and reuses the registry, store, lineage, actions, query engine, API and server unchanged.
