// Infinitum Ontology: the query and indexing engine.
//
// Reads over the ObjectStore: filtered object search (with equality indexes), link traversal
// (neighbours, breadth-first reachability and multi-hop simple paths, all with depth limits) and
// governed metric aggregation (group-by over the Registry's canonical metric definitions, so an
// agent never re-derives a KPI by hand).
// When the engine has a PolicyEngine, every read needs a Principal: rows the principal may not read
// are invisible (not traversed through, not counted), and filtering, sorting, selecting or grouping
// on a hidden column is refused so it cannot leak through a query.
// Indexes are in memory and rebuilt lazily when the store's revision changes; the data itself is
// persisted by ObjectStore.save()/load(). Runs on Node >= 22.6 (type stripping): erasable TS only.

import { OntologyError } from "./ontology.ts";
import type { AggregateMetric, Filter, MetricDefinition, NormalizedObjectType } from "./ontology.ts";
import type { Key, ObjectStore, StoredLink, StoredObject } from "./ontology-store.ts";
import { matchesFilters } from "./ontology-actions.ts";
import type { PolicyEngine, Principal } from "./ontology-actions.ts";

export const MAX_LIMIT = 1000;
export const DEFAULT_LIMIT = 100;
export const MAX_DEPTH = 6;
const MAX_EXPANSIONS = 100_000;
const OPS = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "exists"];

export interface OrderBy {
  property: string;
  direction?: "asc" | "desc";
}

export interface SearchQuery {
  type: string;
  where?: Filter[];
  orderBy?: OrderBy[];
  limit?: number;
  offset?: number;
  /** Properties to return (the primary key is always included). */
  select?: string[];
}

export interface SearchResult {
  objects: StoredObject[];
  /** Matching readable objects before limit/offset. */
  total: number;
  /** Objects examined after index narrowing. */
  scanned: number;
  /** "type.property" of the equality index used, if any. */
  index?: string;
}

export type Direction = "out" | "in" | "both";

export interface Neighbour {
  linkType: string;
  direction: "out" | "in";
  link: StoredLink;
  object: StoredObject;
}

export interface TraverseOptions {
  linkTypes?: string[];
  direction?: Direction;
  maxDepth?: number;
  limit?: number;
}

export interface NodeRef {
  type: string;
  key: Key;
}

export interface PathStep {
  linkType: string;
  direction: "out" | "in";
}

export interface Path {
  length: number;
  nodes: NodeRef[];
  steps: PathStep[];
}

export interface AggregateQuery {
  groupBy?: string[];
  where?: Filter[];
}

export interface AggregateRow {
  group: Record<string, unknown>;
  value: number | string | null;
  /** Rows that fed an aggregate metric's group (absent for derived metrics). */
  count?: number;
}

export interface AggregateResult {
  metric: string;
  version: string;
  unit?: string;
  groupBy: string[];
  rows: AggregateRow[];
}

interface Edge {
  linkType: string;
  direction: "out" | "in";
  link: StoredLink;
  to: NodeRef;
}

const nodeId = (type: string, key: Key) => `${type}\u0000${typeof key}\u0000${key}`;
const valueId = (v: unknown) => `${v === null ? "null" : typeof v}:${JSON.stringify(v)}`;

function compareValues(a: unknown, b: unknown): number {
  const an = a === undefined || a === null;
  const bn = b === undefined || b === null;
  if (an || bn) return an && bn ? 0 : an ? 1 : -1; // missing values sort last
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  const as = typeof a === "string" ? a : JSON.stringify(a);
  const bs = typeof b === "string" ? b : JSON.stringify(b);
  return as < bs ? -1 : as > bs ? 1 : 0;
}

export class QueryEngine {
  readonly store: ObjectStore;
  private policies?: PolicyEngine;
  private indexedAt = -1;
  private eqIndexes = new Map<string, Map<string, StoredObject[]>>();
  private adjacency = new Map<string, Edge[]>();

  constructor(store: ObjectStore, options: { policies?: PolicyEngine } = {}) {
    this.store = store;
    this.policies = options.policies;
  }

  // ---------- Indexes ----------

  private fresh() {
    if (this.indexedAt === this.store.revision) return;
    this.eqIndexes.clear();
    this.adjacency.clear();
    const registry = this.store.registry;
    for (const l of this.store.allLinks()) {
      const lt = registry.getLinkType(l.linkType);
      if (!lt) continue;
      const add = (from: NodeRef, e: Edge) => {
        const id = nodeId(from.type, from.key);
        const list = this.adjacency.get(id);
        if (list) list.push(e);
        else this.adjacency.set(id, [e]);
      };
      add({ type: lt.sourceType, key: l.source }, { linkType: l.linkType, direction: "out", link: l, to: { type: lt.targetType, key: l.target } });
      if (!(lt.sourceType === lt.targetType && l.source === l.target)) {
        add({ type: lt.targetType, key: l.target }, { linkType: l.linkType, direction: "in", link: l, to: { type: lt.sourceType, key: l.source } });
      }
    }
    this.indexedAt = this.store.revision;
  }

  /** Equality index for one property of one type, built on first use. */
  private eqIndex(type: string, property: string): Map<string, StoredObject[]> {
    this.fresh();
    const id = `${type}.${property}`;
    let idx = this.eqIndexes.get(id);
    if (!idx) {
      idx = new Map();
      for (const o of this.store.list(type)) {
        const v = o.properties[property];
        if (v === undefined || (typeof v === "object" && v !== null)) continue;
        const k = valueId(v);
        const bucket = idx.get(k);
        if (bucket) bucket.push(o);
        else idx.set(k, [o]);
      }
      this.eqIndexes.set(id, idx);
    }
    return idx;
  }

  /** Names of the equality indexes currently built (for diagnostics). */
  indexes(): string[] {
    this.fresh();
    return [...this.eqIndexes.keys()].sort();
  }

  // ---------- Policy helpers ----------

  private requirePrincipal(principal?: Principal) {
    if (this.policies && !principal) throw new OntologyError("forbidden", "a principal is required to query this ontology");
  }

  private readable(principal: Principal | undefined, o: StoredObject | undefined): StoredObject | undefined {
    if (!o) return undefined;
    if (!this.policies) return o;
    return this.policies.filterRead(principal!, [o])[0];
  }

  private readableAll(principal: Principal | undefined, objects: StoredObject[]): StoredObject[] {
    return this.policies ? this.policies.filterRead(principal!, objects) : objects;
  }

  private checkColumns(principal: Principal | undefined, type: string, columns: string[], purpose: string) {
    if (!this.policies) return;
    const hidden = this.policies.hiddenColumns(principal!, "read", type);
    const bad = [...new Set(columns.filter((c) => hidden.includes(c)))];
    if (bad.length) throw new OntologyError("forbidden_column", `cannot ${purpose} on hidden column(s) of ${type}`, bad);
  }

  private describe(type: string): NormalizedObjectType {
    const t = this.store.registry.describeObjectType(type);
    if (!t) throw new OntologyError("unknown_type", `object type "${type}" is not registered`);
    return t;
  }

  private checkFilters(type: NormalizedObjectType, filters: Filter[], errors: string[]) {
    if (!Array.isArray(filters)) {
      errors.push("where must be an array of filters");
      return;
    }
    for (const f of filters) {
      if (!f || typeof f.property !== "string") errors.push("each filter needs a property");
      else if (!Object.hasOwn(type.properties, f.property)) errors.push(`filter property "${f.property}" is not on ${type.id}`);
      if (!OPS.includes(f?.op)) errors.push(`filter op "${f?.op}" is unknown`);
      if (f?.op === "in" && !Array.isArray(f.value)) errors.push(`filter "${f.property} in" needs an array`);
    }
  }

  // ---------- Search ----------

  /** Filtered, sorted, paginated search over one object type. */
  search(query: SearchQuery, principal?: Principal): SearchResult {
    this.requirePrincipal(principal);
    if (query === null || typeof query !== "object" || Array.isArray(query)) throw new OntologyError("invalid_query", "query is invalid", ["query must be an object"]);
    const type = this.describe(query.type);
    const where = query.where === undefined ? [] : query.where;
    const errors: string[] = [];
    if (query.orderBy !== undefined && !Array.isArray(query.orderBy)) errors.push("orderBy must be an array");
    if (query.select !== undefined && !Array.isArray(query.select)) errors.push("select must be an array of property names");
    if (errors.length) throw new OntologyError("invalid_query", `query on ${type.id} is invalid`, errors);
    const orderBy = query.orderBy ?? [];
    this.checkFilters(type, where, errors);
    for (const o of orderBy) {
      if (!o || !Object.hasOwn(type.properties, o.property)) errors.push(`orderBy property "${o?.property}" is not on ${type.id}`);
      if (o?.direction !== undefined && o.direction !== "asc" && o.direction !== "desc") errors.push(`orderBy direction "${o.direction}" must be asc or desc`);
    }
    for (const s of query.select ?? []) if (!Object.hasOwn(type.properties, s)) errors.push(`select property "${s}" is not on ${type.id}`);
    const limit = query.limit ?? DEFAULT_LIMIT;
    const offset = query.offset ?? 0;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) errors.push(`limit must be an integer 1..${MAX_LIMIT}`);
    if (!Number.isInteger(offset) || offset < 0) errors.push("offset must be a non-negative integer");
    if (errors.length) throw new OntologyError("invalid_query", `query on ${type.id} is invalid`, errors);
    this.checkColumns(principal, type.id, [...where.map((f) => f.property), ...orderBy.map((o) => o.property), ...(query.select ?? [])], "query");

    // Narrow with the most selective equality index available.
    let candidates: StoredObject[] | undefined;
    let index: string | undefined;
    for (const f of where) {
      if (f.op !== "eq" && f.op !== "in") continue;
      const def = type.properties[f.property];
      if (def.type === "array" || def.type === "json") continue;
      const idx = this.eqIndex(type.id, f.property);
      const values = f.op === "eq" ? [f.value] : (f.value as unknown[]);
      // Distinct values only: a repeated value in an `in` list must not return its rows twice.
      const hits = [...new Set(values.map(valueId))].flatMap((k) => idx.get(k) ?? []);
      if (!candidates || hits.length < candidates.length) {
        candidates = hits;
        index = `${type.id}.${f.property}`;
      }
    }
    const pool = candidates ?? this.store.list(type.id);
    const matched = this.readableAll(principal, pool.filter((o) => matchesFilters(o.properties, where)));
    const sorted = [...matched].sort((a, b) => {
      for (const o of orderBy) {
        const c = compareValues(a.properties[o.property], b.properties[o.property]);
        if (c) return o.direction === "desc" ? -c : c;
      }
      return compareValues(a.key, b.key);
    });
    let page = sorted.slice(offset, offset + limit);
    if (query.select) {
      const keep = new Set([type.primaryKey, ...query.select]);
      page = page.map((o) => ({ ...o, properties: Object.fromEntries(Object.entries(o.properties).filter(([k]) => keep.has(k))) }));
    }
    const result: SearchResult = { objects: page, total: matched.length, scanned: pool.length };
    if (index) result.index = index;
    return result;
  }

  /** One object by key, policy-filtered (undefined when missing or not readable). */
  get(type: string, key: Key, principal?: Principal): StoredObject | undefined {
    this.requirePrincipal(principal);
    this.describe(type);
    return this.readable(principal, this.store.get(type, key));
  }

  // ---------- Traversal ----------

  private checkTraverse(options: TraverseOptions, defaultDepth: number): { linkTypes?: Set<string>; direction: Direction; maxDepth: number } {
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new OntologyError("invalid_query", "traversal is invalid", ["options must be an object"]);
    const errors: string[] = [];
    const direction = options.direction ?? "both";
    if (!["out", "in", "both"].includes(direction)) errors.push(`direction "${direction}" must be out, in or both`);
    if (options.linkTypes !== undefined && !Array.isArray(options.linkTypes)) errors.push("linkTypes must be an array of link type ids");
    else for (const lt of options.linkTypes ?? []) if (!this.store.registry.getLinkType(lt)) errors.push(`link type "${lt}" is not registered`);
    const maxDepth = options.maxDepth ?? defaultDepth;
    if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > MAX_DEPTH) errors.push(`maxDepth must be an integer 1..${MAX_DEPTH}`);
    if (errors.length) throw new OntologyError("invalid_query", "traversal is invalid", errors);
    return { linkTypes: options.linkTypes ? new Set(options.linkTypes) : undefined, direction, maxDepth };
  }

  /** Edges leaving a node that the options allow. Undirected link types are walked both ways. */
  private edges(ref: NodeRef, linkTypes: Set<string> | undefined, direction: Direction): Edge[] {
    this.fresh();
    return (this.adjacency.get(nodeId(ref.type, ref.key)) ?? []).filter((e) => {
      if (linkTypes && !linkTypes.has(e.linkType)) return false;
      const undirected = this.store.registry.getLinkType(e.linkType)?.directional === false;
      return undirected || direction === "both" || e.direction === direction;
    });
  }

  private start(type: string, key: Key, principal?: Principal): StoredObject {
    this.requirePrincipal(principal);
    this.describe(type);
    const o = this.readable(principal, this.store.get(type, key));
    if (!o) throw new OntologyError("not_found", `${type} ${key} does not exist`);
    return o;
  }

  /** Directly linked objects the principal may read. */
  neighbours(type: string, key: Key, options: { linkTypes?: string[]; direction?: Direction } = {}, principal?: Principal): Neighbour[] {
    if (options === null || typeof options !== "object" || Array.isArray(options)) throw new OntologyError("invalid_query", "traversal is invalid", ["options must be an object"]);
    const { linkTypes, direction } = this.checkTraverse({ ...options, maxDepth: 1 }, 1);
    this.start(type, key, principal);
    const out: Neighbour[] = [];
    for (const e of this.edges({ type, key }, linkTypes, direction)) {
      const object = this.readable(principal, this.store.get(e.to.type, e.to.key));
      if (object) out.push({ linkType: e.linkType, direction: e.direction, link: e.link, object });
    }
    return out.sort((a, b) => compareValues(a.linkType, b.linkType) || compareValues(a.object.type, b.object.type) || compareValues(a.object.key, b.object.key));
  }

  /** Breadth-first reachability up to maxDepth (default 2). Unreadable objects are neither returned nor walked through. */
  traverse(type: string, key: Key, options: TraverseOptions = {}, principal?: Principal): Array<{ object: StoredObject; depth: number; via: Path }> {
    const { linkTypes, direction, maxDepth } = this.checkTraverse(options, 2);
    const limit = options.limit ?? DEFAULT_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new OntologyError("invalid_query", `limit must be an integer 1..${MAX_LIMIT}`);
    this.start(type, key, principal);
    const seen = new Set([nodeId(type, key)]);
    const out: Array<{ object: StoredObject; depth: number; via: Path }> = [];
    let frontier: Path[] = [{ length: 0, nodes: [{ type, key }], steps: [] }];
    for (let depth = 1; depth <= maxDepth && frontier.length && out.length < limit; depth++) {
      const next: Path[] = [];
      for (const path of frontier) {
        const edges = this.edges(path.nodes[path.nodes.length - 1], linkTypes, direction).sort(
          (a, b) => compareValues(a.linkType, b.linkType) || compareValues(a.to.type, b.to.type) || compareValues(a.to.key, b.to.key),
        );
        for (const e of edges) {
          const id = nodeId(e.to.type, e.to.key);
          if (seen.has(id)) continue;
          const object = this.readable(principal, this.store.get(e.to.type, e.to.key));
          if (!object) continue;
          seen.add(id);
          const via: Path = { length: depth, nodes: [...path.nodes, e.to], steps: [...path.steps, { linkType: e.linkType, direction: e.direction }] };
          if (out.length < limit) out.push({ object, depth, via });
          next.push(via);
        }
      }
      frontier = next;
    }
    return out;
  }

  /**
   * Simple paths (no repeated object) from one object to another, up to maxDepth hops (default 3),
   * shortest first. Stops at maxPaths (default 10) or after a fixed expansion budget.
   */
  paths(from: NodeRef, to: NodeRef, options: TraverseOptions & { maxPaths?: number } = {}, principal?: Principal): { paths: Path[]; truncated: boolean } {
    for (const [label, ref] of [["from", from], ["to", to]] as const) {
      if (ref === null || typeof ref !== "object" || typeof ref.type !== "string") throw new OntologyError("invalid_query", "paths is invalid", [`${label} must be an object with a type and key`]);
    }
    const { linkTypes, direction, maxDepth } = this.checkTraverse(options, 3);
    const maxPaths = options.maxPaths ?? 10;
    if (!Number.isInteger(maxPaths) || maxPaths < 1 || maxPaths > MAX_LIMIT) throw new OntologyError("invalid_query", `maxPaths must be an integer 1..${MAX_LIMIT}`);
    this.start(from.type, from.key, principal);
    this.start(to.type, to.key, principal);
    const target = nodeId(to.type, to.key);
    const found: Path[] = [];
    let expansions = 0;
    let truncated = false;
    // Iterative deepening keeps results shortest-first and deterministic.
    for (let depth = 1; depth <= maxDepth && !truncated; depth++) {
      const walk = (path: Path, onPath: Set<string>) => {
        if (truncated) return;
        if (++expansions > MAX_EXPANSIONS) {
          truncated = true;
          return;
        }
        const here = path.nodes[path.nodes.length - 1];
        const edges = this.edges(here, linkTypes, direction).sort(
          (a, b) => compareValues(a.linkType, b.linkType) || compareValues(a.to.type, b.to.type) || compareValues(a.to.key, b.to.key),
        );
        for (const e of edges) {
          const id = nodeId(e.to.type, e.to.key);
          if (onPath.has(id) || !this.readable(principal, this.store.get(e.to.type, e.to.key))) continue;
          const next: Path = { length: path.length + 1, nodes: [...path.nodes, e.to], steps: [...path.steps, { linkType: e.linkType, direction: e.direction }] };
          if (next.length === depth) {
            if (id === target) {
              if (found.length >= maxPaths) {
                truncated = true;
                return;
              }
              found.push(next);
            }
          } else if (id !== target) {
            onPath.add(id);
            walk(next, onPath);
            onPath.delete(id);
          }
          if (truncated) return;
        }
      };
      walk({ length: 0, nodes: [from], steps: [] }, new Set([nodeId(from.type, from.key)]));
    }
    return { paths: found, truncated };
  }

  // ---------- Metric aggregation ----------

  /** Computes a governed metric, optionally grouped by properties of its object type(s). */
  aggregate(metricId: string, query: AggregateQuery = {}, principal?: Principal): AggregateResult {
    this.requirePrincipal(principal);
    const metric = this.store.registry.getMetric(metricId);
    if (!metric) throw new OntologyError("unknown_metric", `metric "${metricId}" is not registered`);
    if (query === null || typeof query !== "object" || Array.isArray(query)) throw new OntologyError("invalid_query", `aggregate of ${metric.id} is invalid`, ["query must be an object"]);
    const groupBy = query.groupBy === undefined ? [] : query.groupBy;
    if (!Array.isArray(groupBy) || groupBy.some((g) => typeof g !== "string")) throw new OntologyError("invalid_query", "groupBy must be a list of property names");
    const where = query.where === undefined ? [] : query.where;
    const groups = this.metricGroups(metric, groupBy, where, principal, new Set());
    const rows = [...groups.values()].sort((a, b) => {
      for (const g of groupBy) {
        const c = compareValues(a.group[g], b.group[g]);
        if (c) return c;
      }
      return 0;
    });
    const result: AggregateResult = { metric: metric.id, version: String(metric.version), groupBy, rows };
    if (metric.unit) result.unit = metric.unit;
    return result;
  }

  private metricGroups(metric: MetricDefinition, groupBy: string[], where: Filter[], principal: Principal | undefined, seen: Set<string>): Map<string, AggregateRow> {
    if (seen.has(metric.id)) throw new OntologyError("invalid_metric", `metric "${metric.id}" depends on itself`);
    seen.add(metric.id);
    try {
      if (metric.kind === "aggregate") return this.aggregateGroups(metric, groupBy, where, principal);
      const registry = this.store.registry;
      const [a, b] = metric.inputs.map((id) => {
        const m = registry.getMetric(id);
        if (!m) throw new OntologyError("unknown_metric", `input metric "${id}" is not registered`);
        return { m, groups: this.metricGroups(m, groupBy, where, principal, new Set(seen)) };
      });
      const keys = [...new Set([...a.groups.keys(), ...b.groups.keys()])];
      const out = new Map<string, AggregateRow>();
      for (const k of keys) {
        const ra = a.groups.get(k);
        const rb = b.groups.get(k);
        const va = ra ? ra.value : this.emptyValue(a.m);
        const vb = rb ? rb.value : this.emptyValue(b.m);
        out.set(k, { group: (ra ?? rb)!.group, value: combine(metric.op, va, vb) });
      }
      if (!groupBy.length && !out.size) out.set("[]", { group: {}, value: this.emptyValue(metric) });
      return out;
    } finally {
      seen.delete(metric.id);
    }
  }

  private emptyValue(metric: MetricDefinition): number | null {
    if (metric.kind === "aggregate") return ["count", "countDistinct", "sum"].includes(metric.aggregation) ? 0 : null;
    const [a, b] = metric.inputs.map((id) => this.store.registry.getMetric(id));
    return combine(metric.op, a ? this.emptyValue(a) : null, b ? this.emptyValue(b) : null);
  }

  private aggregateGroups(metric: AggregateMetric, groupBy: string[], where: Filter[], principal: Principal | undefined): Map<string, AggregateRow> {
    const type = this.describe(metric.objectType);
    const errors: string[] = [];
    for (const g of groupBy) if (!Object.hasOwn(type.properties, g)) errors.push(`groupBy property "${g}" is not on ${type.id}`);
    this.checkFilters(type, where, errors);
    if (errors.length) throw new OntologyError("invalid_query", `aggregate of ${metric.id} is invalid`, errors);
    this.checkColumns(
      principal,
      type.id,
      [...groupBy, ...where.map((f) => f.property), ...(metric.filters ?? []).map((f) => f.property), ...(metric.property ? [metric.property] : [])],
      `compute ${metric.id}`,
    );
    const rows = this.readableAll(
      principal,
      this.store.list(type.id).filter((o) => matchesFilters(o.properties, metric.filters ?? []) && matchesFilters(o.properties, where)),
    );
    const buckets = new Map<string, { group: Record<string, unknown>; rows: StoredObject[] }>();
    for (const o of rows) {
      const group = Object.fromEntries(groupBy.map((g) => [g, o.properties[g] ?? null]));
      const k = JSON.stringify(groupBy.map((g) => valueId(group[g])));
      const bucket = buckets.get(k);
      if (bucket) bucket.rows.push(o);
      else buckets.set(k, { group, rows: [o] });
    }
    if (!groupBy.length && !buckets.size) buckets.set("[]", { group: {}, rows: [] });
    const out = new Map<string, AggregateRow>();
    for (const [k, b] of buckets) out.set(k, { group: b.group, value: computeAggregate(metric, b.rows), count: b.rows.length });
    return out;
  }
}

function computeAggregate(metric: AggregateMetric, rows: StoredObject[]): number | string | null {
  if (metric.aggregation === "count") return rows.length;
  const values = rows.map((o) => o.properties[metric.property!]).filter((v) => v !== undefined && v !== null);
  switch (metric.aggregation) {
    case "countDistinct":
      return new Set(values.map(valueId)).size;
    case "sum":
      return (values as number[]).reduce((s, v) => s + v, 0);
    case "avg":
      return values.length ? (values as number[]).reduce((s, v) => s + v, 0) / values.length : null;
    case "min":
    case "max": {
      if (!values.length) return null;
      const sorted = [...values].sort(compareValues);
      return (metric.aggregation === "min" ? sorted[0] : sorted[sorted.length - 1]) as number | string;
    }
    default:
      return null;
  }
}

function combine(op: "ratio" | "difference" | "sum" | "product", a: unknown, b: unknown): number | null {
  if (typeof a !== "number" || typeof b !== "number") return null;
  switch (op) {
    case "ratio":
      return b === 0 ? null : a / b;
    case "difference":
      return a - b;
    case "sum":
      return a + b;
    case "product":
      return a * b;
    default:
      return null;
  }
}
