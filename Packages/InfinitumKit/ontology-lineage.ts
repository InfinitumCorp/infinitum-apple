// Infinitum Ontology: the lineage and provenance graph.
//
// A directed acyclic graph from upstream sources, through transformations, into ontology object
// types and their fields (column-level), on to governed metrics and downstream consumers/agents/actions.
// Object, field and metric nodes are derived from the Registry by syncFromRegistry(); everything else
// is declared with addNode()/addEdge(). Every change is stamped and appended to an event log.
// impact() answers "what breaks if this object/field/source changes?".
// Persistence: one JSON file written atomically (temp file + rename), re-validated on load.
// Runs directly on Node >= 22.6 (type stripping): erasable TypeScript only.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { OntologyError, Registry } from "./ontology.ts";

export type LineageNodeKind = "source" | "transform" | "object" | "field" | "metric" | "consumer" | "agent" | "action";

/** feeds: data flows from -> to. partOf: a field belongs to its object. computes: a metric reads its input. */
export type LineageEdgeKind = "feeds" | "partOf" | "computes" | "reads" | "writes";

export interface LineageNode {
  id: string;
  kind: LineageNodeKind;
  name: string;
  description?: string;
  owner?: string;
  metadata: Record<string, string>;
  /** "registry" for nodes derived from the Registry; "declared" otherwise. */
  origin: "registry" | "declared";
  createdAt: string;
  updatedAt: string;
}

export interface LineageEdge {
  from: string;
  to: string;
  kind: LineageEdgeKind;
  /** Human-readable transformation, e.g. "SUM(costUsd) WHERE status = done". */
  transform?: string;
  origin: "registry" | "declared";
  createdAt: string;
}

export interface LineageEvent {
  seq: number;
  at: string;
  op: "addNode" | "updateNode" | "removeNode" | "addEdge" | "removeEdge" | "sync";
  id: string;
  actor?: string;
}

export interface LineageHit {
  node: LineageNode;
  /** Hops from the start node (1 = direct). */
  distance: number;
  /** One shortest path, start node first. */
  path: string[];
}

export interface ImpactReport {
  root: string;
  total: number;
  byKind: Partial<Record<LineageNodeKind, string[]>>;
  hits: LineageHit[];
}

export interface LineageSnapshot {
  format: "infinitum-ontology/lineage";
  formatVersion: 1;
  nodes: LineageNode[];
  edges: LineageEdge[];
  events: LineageEvent[];
}

export interface LineageOptions {
  now?: () => Date;
  /** When set, object/field/metric node ids must exist in this registry. */
  registry?: Registry;
}

const KINDS: LineageNodeKind[] = ["source", "transform", "object", "field", "metric", "consumer", "agent", "action"];
const EDGE_KINDS: LineageEdgeKind[] = ["feeds", "partOf", "computes", "reads", "writes"];
const NAME = /^[A-Za-z][A-Za-z0-9_.\-]{0,127}$/;

/** Canonical node ids. */
export const lineageId = {
  object: (type: string) => `object:${type}`,
  field: (type: string, property: string) => `field:${type}.${property}`,
  metric: (id: string) => `metric:${id}`,
  of: (kind: LineageNodeKind, name: string) => `${kind}:${name}`,
};

function parseId(id: string): { kind: LineageNodeKind; name: string } | null {
  const i = typeof id === "string" ? id.indexOf(":") : -1;
  if (i <= 0) return null;
  const kind = id.slice(0, i) as LineageNodeKind;
  const name = id.slice(i + 1);
  if (!KINDS.includes(kind) || !NAME.test(name)) return null;
  return { kind, name };
}

const edgeKey = (e: { from: string; to: string; kind: string }) => `${e.from}\u0000${e.to}\u0000${e.kind}`;

function freeze<T extends object>(o: T): T {
  if ((o as any).metadata) Object.freeze((o as any).metadata);
  return Object.freeze(o);
}

export class LineageGraph {
  private nodes = new Map<string, LineageNode>();
  private edges = new Map<string, LineageEdge>();
  private out = new Map<string, Set<string>>();
  private inc = new Map<string, Set<string>>();
  private events: LineageEvent[] = [];
  private now: () => Date;
  private registry?: Registry;

  constructor(options: LineageOptions = {}) {
    this.now = options.now ?? (() => new Date());
    this.registry = options.registry;
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  private log(op: LineageEvent["op"], id: string, actor?: string) {
    const e: LineageEvent = { seq: this.events.length + 1, at: this.stamp(), op, id };
    if (actor) e.actor = actor;
    this.events.push(Object.freeze(e));
  }

  private checkRegistryRef(kind: LineageNodeKind, name: string): string | null {
    const r = this.registry;
    if (!r) return null;
    if (kind === "object" && !r.describeObjectType(name)) return `unknown object type "${name}"`;
    if (kind === "metric" && !r.getMetric(name)) return `unknown metric "${name}"`;
    if (kind === "field") {
      const dot = name.indexOf(".");
      const t = dot > 0 ? r.describeObjectType(name.slice(0, dot)) : undefined;
      if (!t) return `unknown object type for field "${name}"`;
      if (!t.properties[name.slice(dot + 1)]) return `unknown property "${name}"`;
    }
    return null;
  }

  /** Declare (or update) a node. Id is "<kind>:<name>", e.g. "source:SessionStore". */
  addNode(id: string, info: { description?: string; owner?: string; metadata?: Record<string, string>; actor?: string } = {}, origin: LineageNode["origin"] = "declared"): LineageNode {
    const p = parseId(id);
    if (!p) throw new OntologyError("invalid_lineage", `invalid lineage node id "${id}"`, [`expected <kind>:<name>, kind one of ${KINDS.join("/")}`]);
    const problem = this.checkRegistryRef(p.kind, p.name);
    if (problem) throw new OntologyError("invalid_lineage", `lineage node "${id}" does not match the registry`, [problem]);
    for (const f of ["description", "owner"] as const) {
      const v = (info as any)?.[f];
      if (v !== undefined && typeof v !== "string") throw new OntologyError("invalid_lineage", `lineage node "${id}" ${f} must be a string`);
    }
    if ((info as any).metadata === null) throw new OntologyError("invalid_lineage", `lineage node "${id}" metadata must be string -> string`);
    const metadata = info.metadata ?? {};
    if (typeof metadata !== "object" || Array.isArray(metadata) || Object.values(metadata).some((v) => typeof v !== "string")) {
      throw new OntologyError("invalid_lineage", `lineage node "${id}" metadata must be string -> string`);
    }
    const prev = this.nodes.get(id);
    const at = this.stamp();
    const node: LineageNode = {
      id, kind: p.kind, name: p.name, metadata: { ...metadata },
      origin: prev?.origin === "declared" ? "declared" : origin,
      createdAt: prev?.createdAt ?? at, updatedAt: at,
    };
    const description = info.description ?? prev?.description;
    const owner = info.owner ?? prev?.owner;
    if (description !== undefined) node.description = description;
    if (owner !== undefined) node.owner = owner;
    if (prev && !info.metadata) node.metadata = { ...prev.metadata };
    this.nodes.set(id, freeze(node));
    this.log(prev ? "updateNode" : "addNode", id, info.actor);
    return node;
  }

  getNode(id: string): LineageNode | undefined {
    return this.nodes.get(id);
  }

  listNodes(kind?: LineageNodeKind): LineageNode[] {
    return [...this.nodes.values()].filter((n) => !kind || n.kind === kind).sort((a, b) => a.id.localeCompare(b.id));
  }

  listEdges(): LineageEdge[] {
    return [...this.edges.values()].sort((a, b) => edgeKey(a).localeCompare(edgeKey(b)));
  }

  /** True when `to` can already reach `from`, i.e. adding from -> to would close a cycle. */
  private reaches(start: string, goal: string): boolean {
    const seen = new Set<string>([start]);
    const queue = [start];
    while (queue.length) {
      const cur = queue.shift()!;
      if (cur === goal) return true;
      for (const nxt of this.out.get(cur) ?? []) if (!seen.has(nxt)) { seen.add(nxt); queue.push(nxt); }
    }
    return false;
  }

  /** Add a directed edge. Both ends must exist; self-loops and cycles are refused. Idempotent. */
  addEdge(from: string, to: string, kind: LineageEdgeKind = "feeds", info: { transform?: string; actor?: string } = {}, origin: LineageEdge["origin"] = "declared"): LineageEdge {
    if (!EDGE_KINDS.includes(kind)) throw new OntologyError("invalid_lineage", `unknown lineage edge kind "${kind}"`);
    const missing = [from, to].filter((id) => !this.nodes.has(id));
    if (missing.length) throw new OntologyError("not_found", "lineage edge ends must exist", missing.map((m) => `no node "${m}"`));
    if (from === to) throw new OntologyError("invalid_lineage", `lineage edge "${from}" -> itself is a cycle`);
    const k = edgeKey({ from, to, kind });
    const existing = this.edges.get(k);
    if (existing) return existing;
    if (this.reaches(to, from)) throw new OntologyError("lineage_cycle", `lineage edge ${from} -> ${to} would create a cycle`);
    const edge: LineageEdge = { from, to, kind, origin, createdAt: this.stamp() };
    if (info.transform !== undefined) edge.transform = String(info.transform);
    this.edges.set(k, Object.freeze(edge));
    if (!this.out.has(from)) this.out.set(from, new Set());
    if (!this.inc.has(to)) this.inc.set(to, new Set());
    this.out.get(from)!.add(to);
    this.inc.get(to)!.add(from);
    this.log("addEdge", `${from} -> ${to}`, info.actor);
    return edge;
  }

  private dropAdjacency(from: string, to: string) {
    const stillLinked = [...this.edges.values()].some((e) => e.from === from && e.to === to);
    if (!stillLinked) {
      this.out.get(from)?.delete(to);
      this.inc.get(to)?.delete(from);
    }
  }

  removeEdge(from: string, to: string, kind: LineageEdgeKind = "feeds", actor?: string): boolean {
    const k = edgeKey({ from, to, kind });
    if (!this.edges.delete(k)) return false;
    this.dropAdjacency(from, to);
    this.log("removeEdge", `${from} -> ${to}`, actor);
    return true;
  }

  /** Remove a node and every edge touching it. */
  removeNode(id: string, actor?: string): boolean {
    if (!this.nodes.has(id)) return false;
    for (const e of [...this.edges.values()]) {
      if (e.from === id || e.to === id) {
        this.edges.delete(edgeKey(e));
        this.dropAdjacency(e.from, e.to);
      }
    }
    this.out.delete(id);
    this.inc.delete(id);
    this.nodes.delete(id);
    this.log("removeNode", id, actor);
    return true;
  }

  /**
   * Derive object, field and metric nodes plus field -> object (partOf) and input -> metric (computes)
   * edges from the registry. Idempotent; registry-derived nodes/edges that no longer exist are removed,
   * declared nodes/edges are never touched (but declared edges to a removed field go with it).
   */
  syncFromRegistry(registry: Registry | undefined = this.registry, actor?: string): { added: number; removed: number } {
    if (!registry) throw new OntologyError("invalid_lineage", "syncFromRegistry needs a registry");
    this.registry = registry;
    const wantNodes = new Set<string>();
    const wantEdges: Array<{ from: string; to: string; kind: LineageEdgeKind; transform?: string }> = [];
    for (const t of registry.listObjectTypes({ includeDeprecated: true })) {
      const o = lineageId.object(t.id);
      wantNodes.add(o);
      for (const p of Object.keys(t.properties)) {
        const f = lineageId.field(t.id, p);
        wantNodes.add(f);
        wantEdges.push({ from: f, to: o, kind: "partOf" });
      }
    }
    for (const m of registry.listMetrics()) {
      const mid = lineageId.metric(m.id);
      wantNodes.add(mid);
      if (m.kind === "aggregate") {
        const where = (m.filters ?? []).map((f) => `${f.property} ${f.op}${f.value === undefined ? "" : " " + JSON.stringify(f.value)}`).join(" AND ");
        const transform = `${m.aggregation.toUpperCase()}(${m.property ?? "*"})${where ? " WHERE " + where : ""}`;
        const inputs = new Set<string>();
        if (m.property) inputs.add(lineageId.field(m.objectType, m.property));
        for (const f of m.filters ?? []) inputs.add(lineageId.field(m.objectType, f.property));
        if (!inputs.size) inputs.add(lineageId.object(m.objectType));
        for (const i of inputs) wantEdges.push({ from: i, to: mid, kind: "computes", transform });
      } else {
        for (const i of m.inputs) wantEdges.push({ from: lineageId.metric(i), to: mid, kind: "computes", transform: `${m.op}(${m.inputs.join(", ")})` });
      }
    }
    let added = 0;
    let removed = 0;
    for (const e of [...this.edges.values()]) {
      if (e.origin !== "registry") continue;
      if (!wantEdges.some((w) => w.from === e.from && w.to === e.to && w.kind === e.kind)) { this.removeEdge(e.from, e.to, e.kind, actor); removed++; }
    }
    for (const n of [...this.nodes.values()]) {
      if (n.origin === "registry" && !wantNodes.has(n.id)) { this.removeNode(n.id, actor); removed++; }
    }
    for (const id of wantNodes) {
      if (!this.nodes.has(id)) { this.addNode(id, { actor }, "registry"); added++; }
    }
    for (const w of wantEdges) {
      if (!this.edges.has(edgeKey(w))) { this.addEdge(w.from, w.to, w.kind, { transform: w.transform, actor }, "registry"); added++; }
    }
    this.log("sync", "registry", actor);
    return { added, removed };
  }

  private walk(start: string, dir: "down" | "up", maxDepth: number): LineageHit[] {
    if (!this.nodes.has(start)) throw new OntologyError("not_found", `no lineage node "${start}"`);
    if (!Number.isInteger(maxDepth) || maxDepth < 1) throw new OntologyError("invalid_query", "depth must be a positive integer");
    const adj = dir === "down" ? this.out : this.inc;
    // Downstream, a field -> object "partOf" edge is containment, not data flow: the object is affected
    // but its object-level dependents (e.g. count(*)) are not, so the walk stops there.
    const containmentOnly = (from: string, to: string) =>
      dir === "down" && this.edges.has(edgeKey({ from, to, kind: "partOf" })) &&
      !EDGE_KINDS.some((k) => k !== "partOf" && this.edges.has(edgeKey({ from, to, kind: k })));
    const prev = new Map<string, string>();
    const dist = new Map<string, number>([[start, 0]]);
    const expanded = new Set<string>();
    const queue: string[] = [start];
    const hits: LineageHit[] = [];
    while (queue.length) {
      const cur = queue.shift()!;
      if (expanded.has(cur)) continue;
      expanded.add(cur);
      const d = dist.get(cur)!;
      if (d >= maxDepth) continue;
      for (const nxt of [...(adj.get(cur) ?? [])].sort()) {
        const flows = !containmentOnly(cur, nxt);
        if (!dist.has(nxt)) {
          dist.set(nxt, d + 1);
          prev.set(nxt, cur);
          const path = [nxt];
          for (let p = cur; ; p = prev.get(p)!) { path.unshift(p); if (p === start) break; }
          hits.push({ node: this.nodes.get(nxt)!, distance: d + 1, path });
        }
        if (flows && !expanded.has(nxt)) queue.push(nxt);
      }
    }
    return hits;
  }

  /** Everything that depends on `id` (transitively), nearest first. */
  downstream(id: string, options: { depth?: number } = {}): LineageHit[] {
    return this.walk(id, "down", options.depth ?? 64);
  }

  /** Everything `id` is derived from (transitively), nearest first. */
  upstream(id: string, options: { depth?: number } = {}): LineageHit[] {
    return this.walk(id, "up", options.depth ?? 64);
  }

  /**
   * Impact analysis: what is affected if `id` changes or disappears. For an object node, its fields'
   * dependents are included too (changing the type changes every column).
   */
  impact(id: string, options: { depth?: number } = {}): ImpactReport {
    const node = this.nodes.get(id);
    if (!node) throw new OntologyError("not_found", `no lineage node "${id}"`);
    const best = new Map<string, LineageHit>();
    const consider = (h: LineageHit) => {
      const cur = best.get(h.node.id);
      // Deterministic: shortest distance, then lexicographically smallest path (independent of insertion order).
      if (!cur || h.distance < cur.distance || (h.distance === cur.distance && h.path.join("\u0000") < cur.path.join("\u0000"))) best.set(h.node.id, h);
    };
    for (const h of this.downstream(id, options)) consider(h);
    if (node.kind === "object") {
      for (const f of [...(this.inc.get(id) ?? [])].sort()) {
        const fn = this.nodes.get(f);
        if (fn?.kind !== "field") continue;
        consider({ node: fn, distance: 1, path: [id, f] });
        for (const h of this.downstream(f, options)) if (h.node.id !== id) consider({ ...h, distance: h.distance + 1, path: [id, ...h.path] });
      }
    }
    best.delete(id);
    const hits = [...best.values()].sort((a, b) => a.distance - b.distance || a.node.id.localeCompare(b.node.id));
    const byKind: ImpactReport["byKind"] = {};
    for (const h of hits) (byKind[h.node.kind] ??= []).push(h.node.id);
    return { root: id, total: hits.length, byKind, hits };
  }

  /** Append-only change log (copies). */
  history(id?: string): LineageEvent[] {
    return this.events.filter((e) => !id || e.id === id || e.id.startsWith(`${id} -> `) || e.id.endsWith(` -> ${id}`)).map((e) => ({ ...e }));
  }

  toJSON(): LineageSnapshot {
    return {
      format: "infinitum-ontology/lineage",
      formatVersion: 1,
      nodes: this.listNodes().map((n) => ({ ...n, metadata: { ...n.metadata } })),
      edges: this.listEdges().map((e) => ({ ...e })),
      events: this.events.map((e) => ({ ...e })),
    };
  }

  /** Rebuild from a snapshot; every node and edge is re-validated (ids, registry refs, cycles). */
  static fromJSON(snapshot: LineageSnapshot, options: LineageOptions = {}): LineageGraph {
    if (!snapshot || snapshot.format !== "infinitum-ontology/lineage" || snapshot.formatVersion !== 1) {
      throw new OntologyError("invalid_snapshot", "not an infinitum-ontology/lineage v1 snapshot");
    }
    for (const key of ["nodes", "edges", "events"] as const) {
      const list = (snapshot as any)[key];
      if (list !== undefined && (!Array.isArray(list) || list.some((x: unknown) => !x || typeof x !== "object" || Array.isArray(x)))) {
        throw new OntologyError("invalid_snapshot", `lineage snapshot ${key} must be an array of objects`);
      }
    }
    const badStamp = (v: unknown) => typeof v !== "string" || Number.isNaN(Date.parse(v));
    for (const n of snapshot.nodes ?? []) {
      if (typeof n.id !== "string") throw new OntologyError("invalid_snapshot", "lineage snapshot node id must be a string");
      for (const f of ["description", "owner"] as const) {
        if (n[f] !== undefined && typeof n[f] !== "string") throw new OntologyError("invalid_snapshot", `lineage snapshot node "${n.id}" ${f} must be a string`);
      }
      if (n.metadata !== undefined && (!n.metadata || typeof n.metadata !== "object" || Array.isArray(n.metadata) || Object.values(n.metadata).some((v) => typeof v !== "string"))) {
        throw new OntologyError("invalid_snapshot", `lineage snapshot node "${n.id}" metadata must be an object of string values`);
      }
      if (badStamp(n.createdAt) || badStamp(n.updatedAt)) throw new OntologyError("invalid_snapshot", `lineage snapshot node "${String(n.id)}" needs ISO createdAt/updatedAt strings`);
    }
    for (const e of snapshot.edges ?? []) {
      if (typeof e.from !== "string" || typeof e.to !== "string") throw new OntologyError("invalid_snapshot", "lineage snapshot edge from/to must be strings");
      if (!EDGE_KINDS.includes(e.kind)) throw new OntologyError("invalid_snapshot", `lineage snapshot edge "${e.from}" -> "${e.to}" has unknown kind ${JSON.stringify(e.kind)}`);
      if (badStamp(e.createdAt)) throw new OntologyError("invalid_snapshot", `lineage snapshot edge "${String(e.from)}" -> "${String(e.to)}" needs an ISO createdAt string`);
      if (e.transform !== undefined && typeof e.transform !== "string") throw new OntologyError("invalid_snapshot", `lineage snapshot edge "${String(e.from)}" -> "${String(e.to)}" transform must be a string`);
    }
    for (const x of [...(snapshot.nodes ?? []), ...(snapshot.edges ?? [])]) {
      if (x.origin !== "registry" && x.origin !== "declared") throw new OntologyError("invalid_snapshot", `lineage snapshot entry has invalid origin ${JSON.stringify(x.origin)}; expected "registry" or "declared"`);
    }
    const OPS = ["addNode", "updateNode", "removeNode", "addEdge", "removeEdge", "sync"];
    for (const e of snapshot.events ?? []) {
      if (typeof e.id !== "string" || !OPS.includes(e.op as string) || badStamp(e.at) || (e.actor !== undefined && typeof e.actor !== "string")) {
        throw new OntologyError("invalid_snapshot", `lineage snapshot event seq ${String(e.seq)} needs string id, valid op, ISO at, and string actor`);
      }
    }
    const seenNodes = new Set<string>();
    for (const n of snapshot.nodes ?? []) {
      if (seenNodes.has(n.id)) throw new OntologyError("invalid_snapshot", `lineage snapshot has duplicate node "${String(n.id)}"`);
      seenNodes.add(n.id);
    }
    const seenEdges = new Set<string>();
    for (const e of snapshot.edges ?? []) {
      const k = JSON.stringify([e.from, e.to, e.kind]);
      if (seenEdges.has(k)) throw new OntologyError("invalid_snapshot", `lineage snapshot has duplicate edge "${String(e.from)}" -> "${String(e.to)}" (${String(e.kind)})`);
      seenEdges.add(k);
    }
    const g = new LineageGraph(options);
    for (const n of snapshot.nodes ?? []) {
      g.addNode(n.id, { description: n.description, owner: n.owner, metadata: n.metadata }, n.origin === "registry" ? "registry" : "declared");
      const restored = { ...g.nodes.get(n.id)!, metadata: { ...n.metadata }, createdAt: n.createdAt, updatedAt: n.updatedAt };
      g.nodes.set(n.id, freeze(restored));
    }
    for (const e of snapshot.edges ?? []) {
      g.addEdge(e.from, e.to, e.kind, { transform: e.transform }, e.origin === "registry" ? "registry" : "declared");
      g.edges.set(edgeKey(e), Object.freeze({ ...g.edges.get(edgeKey(e))!, createdAt: e.createdAt }));
    }
    const events = snapshot.events ?? [];
    events.forEach((e, i) => {
      if (e.seq !== i + 1) throw new OntologyError("invalid_snapshot", `lineage event log is not contiguous at seq ${e.seq}`);
    });
    g.events = events.map((e) => {
      // Copy only known fields so unvalidated extras in a snapshot never enter the audit log.
      const ev: LineageEvent = { seq: e.seq, at: e.at, op: e.op, id: e.id };
      if (e.actor !== undefined) ev.actor = e.actor;
      return Object.freeze(ev);
    });
    return g;
  }

  save(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.toJSON(), null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, path);
  }

  static load(path: string, options: LineageOptions = {}): LineageGraph {
    if (!existsSync(path)) return new LineageGraph(options);
    let parsed: LineageSnapshot;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      throw new OntologyError("invalid_snapshot", `lineage file is not valid JSON: ${(e as Error).message}`);
    }
    return LineageGraph.fromJSON(parsed, options);
  }
}
