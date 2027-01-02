// Infinitum Ontology: the HTTP and agent surface.
//
// Exposes the ontology read/query engine, governed actions, lineage and audit log over a small,
// transport-neutral JSON API (`createOntologyApi`), a node:http adapter (`createOntologyHttpServer`,
// `listenOntologyServer`) and MCP-style tool descriptors (`tools()` and POST /tools/call) so AI
// agents can discover where data lives and which governed actions they may call instead of guessing.
//
// Every response has the same envelope: `{ ok: true, data }` or `{ ok: false, error: { code, message, details? } }`.
// A failed action call also carries the full ActionResult in `data` (plan and audit entry included).
// The caller's Principal comes from the transport (in-process: ApiRequest.principal; HTTP: the
// resolvePrincipal hook, e.g. a verified bearer token), never from the request body. Actions reached
// over this surface always run with `viaAgent: true`, so `agentCallable: false` actions are denied.
// Runs on Node >= 22.6 (type stripping): erasable TypeScript only.

import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { OntologyError } from "./ontology.ts";
import type { Filter, NormalizedObjectType } from "./ontology.ts";
import type { Key, StoredObject } from "./ontology-store.ts";
import { MAX_DEPTH } from "./ontology-query.ts";
import type { AggregateQuery, Direction, NodeRef, QueryEngine, SearchQuery, TraverseOptions } from "./ontology-query.ts";
import type { ActionRegistry, ActionResult, Principal } from "./ontology-actions.ts";
import { lineageId } from "./ontology-lineage.ts";
import type { LineageGraph } from "./ontology-lineage.ts";

export const ACTION_TOOL_PREFIX = "ontology_action_";
export const DEFAULT_BASE_PATH = "/ontology";
const DEFAULT_AUDIT_LIMIT = 50;
const MAX_AUDIT_LIMIT = 500;
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

export interface OntologyApiDeps {
  query: QueryEngine;
  actions: ActionRegistry;
  /** Optional lineage graph: enables the /lineage routes and the ontology_impact tool. */
  lineage?: LineageGraph;
  /** URL prefix for the HTTP routes (default "/ontology"). */
  basePath?: string;
}

export type ApiQuery = Record<string, string | string[] | undefined>;

export interface ApiRequest {
  method: string;
  /** Path including the base path, e.g. "/ontology/query/search". */
  path: string;
  /** Parsed query string parameters. */
  query?: ApiQuery;
  /** Parsed JSON body (POST routes). */
  body?: unknown;
  /** The authenticated caller, supplied by the transport. */
  principal?: Principal;
}

export interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface OntologyApi {
  handle(request: ApiRequest): ApiResponse;
  tools(): ToolDescriptor[];
  readonly basePath: string;
}

// ---------- Helpers ----------

const STATUS_BY_CODE: Record<string, number> = {
  not_found: 404,
  unknown_type: 404,
  unknown_metric: 404,
  unknown_tool: 404,
  route_not_found: 404,
  forbidden: 403,
  forbidden_column: 403,
  denied: 403,
  unauthenticated: 401,
  rate_limited: 429,
  conflict: 409,
  method_not_allowed: 405,
  payload_too_large: 413,
  unsupported_media_type: 415,
  invalid_json: 400,
  invalid_query: 400,
  invalid_metric: 400,
  invalid_object: 400,
  invalid_parameter: 400,
  rejected: 422,
  lineage_unavailable: 501,
};

/** HTTP status for an OntologyError code (400 for other ontology errors, 500 for anything else). */
export function errorStatus(code: string): number {
  return STATUS_BY_CODE[code] ?? 400;
}

export function errorResponse(err: unknown): ApiResponse {
  if (err instanceof OntologyError) {
    const error: { code: string; message: string; details?: string[] } = { code: err.code, message: err.message };
    if (err.details?.length) error.details = [...err.details];
    return { status: errorStatus(err.code), body: { ok: false, error } };
  }
  return { status: 500, body: { ok: false, error: { code: "internal_error", message: "internal error" } } };
}

function ok(data: unknown): ApiResponse {
  return { status: 200, body: { ok: true, data } };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function requireBody(body: unknown, label = "request body"): Record<string, unknown> {
  if (!isPlainObject(body)) throw new OntologyError("invalid_query", `${label} must be a JSON object`);
  return body;
}

function requireString(obj: Record<string, unknown>, name: string): string {
  const v = obj[name];
  if (typeof v !== "string" || !v) throw new OntologyError("invalid_query", `"${name}" is required and must be a string`);
  return v;
}

function optionalInt(obj: Record<string, unknown>, name: string): number | undefined {
  const v = obj[name];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v)) throw new OntologyError("invalid_query", `"${name}" must be an integer`);
  return v;
}

function optionalInts(obj: Record<string, unknown>, names: string[]): Record<string, number | undefined> {
  const out: Record<string, number | undefined> = {};
  for (const n of names) {
    const v = optionalInt(obj, n);
    if (v !== undefined) out[n] = v;
  }
  return out;
}

function qFirst(query: ApiQuery, name: string): string | undefined {
  const v = query[name];
  return Array.isArray(v) ? v[0] : v;
}

/** Parses a query string embedded in the request path ("?a=1&b=2"), for in-process callers. */
function queryFromPath(path: string): ApiQuery {
  const i = typeof path === "string" ? path.indexOf("?") : -1;
  const out: ApiQuery = {};
  if (i < 0) return out;
  for (const [k, v] of new URLSearchParams(path.slice(i + 1))) {
    const cur = out[k];
    if (cur === undefined) out[k] = v;
    else if (Array.isArray(cur)) cur.push(v);
    else out[k] = [cur, v];
  }
  return out;
}

function mergeQuery(a: ApiQuery, b: ApiQuery): ApiQuery {
  const out: ApiQuery = { ...a };
  for (const [k, v] of Object.entries(b)) if (v !== undefined) out[k] = v;
  return out;
}

/** A list query parameter: repeated (`?linkTypes=a&linkTypes=b`) or comma-separated. */
function qList(query: ApiQuery, name: string): string[] | undefined {
  const v = query[name];
  if (v === undefined) return undefined;
  const raw = Array.isArray(v) ? v : [v];
  const out = raw.flatMap((s) => String(s).split(",")).map((s) => s.trim()).filter((s) => s.length > 0);
  return out.length ? out : undefined;
}

function qInt(query: ApiQuery, name: string): number | undefined {
  const raw = qFirst(query, name);
  if (raw === undefined || raw === "") return undefined;
  if (!/^-?\d+$/.test(raw)) throw new OntologyError("invalid_query", `"${name}" must be an integer`);
  return Number(raw);
}

function normalizeBasePath(base: string): string {
  let b = typeof base === "string" && base.length ? base : DEFAULT_BASE_PATH;
  if (!b.startsWith("/")) b = `/${b}`;
  while (b.length > 1 && b.endsWith("/")) b = b.slice(0, -1);
  return b;
}

/** Splits "/ontology/objects/session/s-1" into ["objects","session","s-1"]; null when outside the base path. */
function parsePath(path: string, basePath: string): string[] | null {
  if (typeof path !== "string") return null;
  const clean = path.split("?")[0].split("#")[0];
  if (clean !== basePath && !clean.startsWith(`${basePath}/`)) return null;
  const parts = clean.slice(basePath.length).split("/").filter((s) => s.length > 0);
  try {
    return parts.map((p) => decodeURIComponent(p));
  } catch {
    throw new OntologyError("invalid_query", "path contains an invalid percent-encoding");
  }
}

/** URL path segments are strings; numeric primary keys are coerced back to numbers. */
function coerceKey(type: NormalizedObjectType, raw: unknown): Key {
  if (typeof raw === "number") return raw;
  if (typeof raw !== "string") throw new OntologyError("invalid_query", `a key for ${type.id} must be a string or number`);
  const def = type.properties[type.primaryKey];
  if (def?.type === "integer" && /^-?\d+$/.test(raw)) return Number(raw);
  if (def?.type === "number" && raw.trim() !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

function traverseOptionsFromArgs(args: Record<string, unknown>): { linkTypes?: string[]; direction?: Direction } {
  const out: { linkTypes?: string[]; direction?: Direction } = {};
  if (args.linkTypes !== undefined) {
    if (!Array.isArray(args.linkTypes) || args.linkTypes.some((s) => typeof s !== "string")) {
      throw new OntologyError("invalid_query", '"linkTypes" must be an array of link type ids');
    }
    out.linkTypes = args.linkTypes as string[];
  }
  if (args.direction !== undefined) {
    if (typeof args.direction !== "string") throw new OntologyError("invalid_query", '"direction" must be out, in or both');
    out.direction = args.direction as Direction;
  }
  return out;
}

function actionResponse(result: ActionResult): ApiResponse {
  if (result.ok) return { status: 200, body: { ok: true, data: result } };
  const status = result.outcome === "denied" ? 403 : 422;
  return {
    status,
    body: {
      ok: false,
      error: { code: result.outcome, message: result.errors.join("; "), details: result.errors },
      data: result,
    },
  };
}

// ---------- MCP-style read tools ----------

const KEY_SCHEMA = { type: ["string", "number"], description: "Primary key of the object" };
const FILTER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    property: { type: "string" },
    op: { type: "string", enum: ["eq", "ne", "gt", "gte", "lt", "lte", "in", "exists"] },
    value: {},
  },
  required: ["property", "op"],
};
const DIRECTION_SCHEMA = { type: "string", enum: ["out", "in", "both"] };
const NODE_REF_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: { type: { type: "string" }, key: KEY_SCHEMA },
  required: ["type", "key"],
};

const READ_TOOLS: ToolDescriptor[] = [
  {
    name: "ontology_list_types",
    description: "List the ontology's object types (id, primary key, version, tags, deprecation).",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "ontology_describe_type",
    description: "Describe one object type: its primary key, typed properties (with tags) and metadata.",
    inputSchema: { type: "object", additionalProperties: false, properties: { type: { type: "string" } }, required: ["type"] },
  },
  {
    name: "ontology_search",
    description: "Filtered, sorted, paginated search over one object type. Rows the caller may not read are omitted.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        type: { type: "string" },
        where: { type: "array", items: FILTER_SCHEMA },
        orderBy: {
          type: "array",
          items: { type: "object", additionalProperties: false, properties: { property: { type: "string" }, direction: { type: "string", enum: ["asc", "desc"] } }, required: ["property"] },
        },
        limit: { type: "integer", minimum: 1, maximum: 1000 },
        offset: { type: "integer", minimum: 0 },
        select: { type: "array", items: { type: "string" } },
      },
      required: ["type"],
    },
  },
  {
    name: "ontology_get",
    description: "Fetch one object by type and primary key (policy-filtered).",
    inputSchema: { type: "object", additionalProperties: false, properties: { type: { type: "string" }, key: KEY_SCHEMA }, required: ["type", "key"] },
  },
  {
    name: "ontology_neighbours",
    description: "Objects directly linked to one object, with link type and direction.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { type: { type: "string" }, key: KEY_SCHEMA, linkTypes: { type: "array", items: { type: "string" } }, direction: DIRECTION_SCHEMA },
      required: ["type", "key"],
    },
  },
  {
    name: "ontology_traverse",
    description: "Breadth-first reachability from one object up to maxDepth hops (default 2, max 6).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        type: { type: "string" },
        key: KEY_SCHEMA,
        linkTypes: { type: "array", items: { type: "string" } },
        direction: DIRECTION_SCHEMA,
        maxDepth: { type: "integer", minimum: 1, maximum: MAX_DEPTH },
        limit: { type: "integer", minimum: 1, maximum: 1000 },
      },
      required: ["type", "key"],
    },
  },
  {
    name: "ontology_paths",
    description: "Simple paths between two objects, shortest first, with depth and path-count limits.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        from: NODE_REF_SCHEMA,
        to: NODE_REF_SCHEMA,
        linkTypes: { type: "array", items: { type: "string" } },
        direction: DIRECTION_SCHEMA,
        maxDepth: { type: "integer", minimum: 1, maximum: MAX_DEPTH },
        maxPaths: { type: "integer", minimum: 1, maximum: 1000 },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "ontology_aggregate",
    description: "Compute a governed metric from its single canonical definition, optionally grouped by properties.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { metric: { type: "string" }, groupBy: { type: "array", items: { type: "string" } }, where: { type: "array", items: FILTER_SCHEMA } },
      required: ["metric"],
    },
  },
];

const IMPACT_TOOL: ToolDescriptor = {
  name: "ontology_impact",
  description: "Impact analysis: everything downstream that depends on an object type (or one of its properties).",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { type: { type: "string" }, property: { type: "string" }, depth: { type: "integer", minimum: 1 } },
    required: ["type"],
  },
};

// ---------- API ----------

export function createOntologyApi(deps: OntologyApiDeps): OntologyApi {
  if (!deps?.query || !deps?.actions) throw new Error("createOntologyApi needs query and actions");
  const basePath = normalizeBasePath(deps.basePath ?? DEFAULT_BASE_PATH);
  const registry = deps.query.store.registry;
  const readTools: ToolDescriptor[] = deps.lineage ? [...READ_TOOLS, IMPACT_TOOL] : [...READ_TOOLS];

  const describe = (typeId: unknown): NormalizedObjectType => {
    if (typeof typeId !== "string" || !typeId) throw new OntologyError("unknown_type", "an object type id is required");
    const t = registry.describeObjectType(typeId);
    if (!t) throw new OntologyError("unknown_type", `object type "${typeId}" is not registered`);
    return t;
  };

  const getObject = (typeId: unknown, rawKey: unknown, principal?: Principal): StoredObject => {
    const t = describe(typeId);
    const key = coerceKey(t, rawKey);
    const o = deps.query.get(t.id, key, principal);
    if (!o) throw new OntologyError("not_found", `${t.id} ${String(key)} does not exist`);
    return o;
  };

  const nodeRef = (raw: unknown, label: string): NodeRef => {
    if (!isPlainObject(raw) || typeof raw.type !== "string" || (typeof raw.key !== "string" && typeof raw.key !== "number")) {
      throw new OntologyError("invalid_query", `"${label}" must be { type: string, key: string | number }`);
    }
    const t = registry.describeObjectType(raw.type);
    return { type: raw.type, key: t ? coerceKey(t, raw.key) : raw.key };
  };

  const only = (method: string, allowed: string) => {
    if (method !== allowed) throw new OntologyError("method_not_allowed", `use ${allowed} for this route`);
  };

  const toolList = (): ToolDescriptor[] => [...readTools, ...deps.actions.toolDescriptors()];

  const schemaPayload = () => ({
    objectTypes: registry.listObjectTypes(),
    linkTypes: registry.listLinkTypes(),
    metrics: registry.listMetrics(),
    actions: deps.actions.list(),
    tools: toolList(),
  });

  const aggregateQueryFrom = (body: Record<string, unknown>): AggregateQuery => {
    const out: AggregateQuery = {};
    if (body.groupBy !== undefined) out.groupBy = body.groupBy as string[];
    if (body.where !== undefined) out.where = body.where as Filter[];
    return out;
  };

  const queryTraverseOptions = (query: ApiQuery): { linkTypes?: string[]; direction?: Direction } => {
    const out: { linkTypes?: string[]; direction?: Direction } = {};
    const linkTypes = qList(query, "linkTypes");
    if (linkTypes) out.linkTypes = linkTypes;
    const direction = qFirst(query, "direction");
    if (direction !== undefined) out.direction = direction as Direction;
    return out;
  };

  const runActionRoute = (actionId: string, rawBody: unknown, principal?: Principal): ApiResponse => {
    const body = rawBody === undefined ? {} : requireBody(rawBody);
    const params = body.params === undefined ? {} : body.params;
    if (!isPlainObject(params)) throw new OntologyError("invalid_query", '"params" must be an object');
    let dryRun = false;
    if (body.dryRun !== undefined) {
      if (typeof body.dryRun !== "boolean") throw new OntologyError("invalid_query", '"dryRun" must be a boolean');
      dryRun = body.dryRun;
    }
    const expectedVersion = optionalInt(body, "expectedVersion");
    const result = deps.actions.run(actionId, params as Record<string, unknown>, principal as Principal, { dryRun, expectedVersion, viaAgent: true });
    return actionResponse(result);
  };

  const runReadTool = (name: string, args: Record<string, unknown>, principal?: Principal): unknown => {
    switch (name) {
      case "ontology_list_types":
        return { objectTypes: registry.listObjectTypes() };
      case "ontology_describe_type":
        return { objectType: describe(args.type) };
      case "ontology_search": {
        const type = requireString(args, "type");
        return deps.query.search({ ...(args as unknown as SearchQuery), type }, principal);
      }
      case "ontology_get":
        return { object: getObject(args.type, args.key, principal) };
      case "ontology_neighbours": {
        const t = describe(args.type);
        const key = coerceKey(t, args.key);
        return { neighbours: deps.query.neighbours(t.id, key, traverseOptionsFromArgs(args), principal) };
      }
      case "ontology_traverse": {
        const t = describe(args.type);
        const key = coerceKey(t, args.key);
        const options = { ...traverseOptionsFromArgs(args), ...optionalInts(args, ["maxDepth", "limit"]) };
        return { results: deps.query.traverse(t.id, key, options, principal) };
      }
      case "ontology_paths": {
        const from = nodeRef(args.from, "from");
        const to = nodeRef(args.to, "to");
        const options = { ...traverseOptionsFromArgs(args), ...optionalInts(args, ["maxDepth", "maxPaths"]) };
        const r = deps.query.paths(from, to, options, principal);
        return { paths: r.paths, truncated: r.truncated };
      }
      case "ontology_aggregate":
        return deps.query.aggregate(requireString(args, "metric"), aggregateQueryFrom(args), principal);
      case "ontology_impact": {
        if (!deps.lineage) throw new OntologyError("lineage_unavailable", "this ontology has no lineage graph attached");
        const typeId = requireString(args, "type");
        const property = args.property;
        if (property !== undefined && typeof property !== "string") throw new OntologyError("invalid_query", '"property" must be a string');
        const id = property ? lineageId.field(typeId, property) : lineageId.object(typeId);
        const depth = optionalInt(args, "depth");
        return deps.lineage.impact(id, depth === undefined ? {} : { depth });
      }
      default:
        throw new OntologyError("unknown_tool", `no tool named "${name}"`);
    }
  };

  const callTool = (name: unknown, rawArgs: unknown, principal?: Principal): ApiResponse => {
    if (typeof name !== "string" || !name) throw new OntologyError("invalid_query", '"name" must be a tool name');
    const args = rawArgs === undefined || rawArgs === null ? {} : requireBody(rawArgs, "tool arguments");
    if (name.startsWith(ACTION_TOOL_PREFIX)) {
      const actionId = name.slice(ACTION_TOOL_PREFIX.length);
      if (!deps.actions.get(actionId)) throw new OntologyError("unknown_tool", `no tool named "${name}"`);
      return actionResponse(deps.actions.run(actionId, args, principal as Principal, { viaAgent: true }));
    }
    if (!readTools.some((t) => t.name === name)) throw new OntologyError("unknown_tool", `no tool named "${name}"`);
    return ok(runReadTool(name, args, principal));
  };

  const dispatch = (request: ApiRequest): ApiResponse => {
    const method = String(request?.method ?? "").toUpperCase();
    const parts = parsePath(request?.path ?? "", basePath);
    if (!parts) throw new OntologyError("route_not_found", `no route for ${request?.path}`);
    const query = mergeQuery(queryFromPath(request?.path ?? ""), request?.query ?? {});
    const principal = request?.principal;
    const [head, a, b, c] = parts;
    const len = parts.length;

    if (head === "schema" && len === 1) {
      only(method, "GET");
      return ok(schemaPayload());
    }

    if (head === "types") {
      only(method, "GET");
      if (len === 1) return ok({ objectTypes: registry.listObjectTypes() });
      if (len === 2) return ok({ objectType: describe(a) });
    }

    if (head === "links" && len === 1) {
      only(method, "GET");
      return ok({ linkTypes: registry.listLinkTypes() });
    }

    if (head === "metrics") {
      if (len === 1) {
        only(method, "GET");
        return ok({ metrics: registry.listMetrics() });
      }
      if (len === 3 && b === "aggregate") {
        only(method, "POST");
        const body = request?.body === undefined ? {} : requireBody(request?.body);
        return ok(deps.query.aggregate(a, aggregateQueryFrom(body), principal));
      }
    }

    if (head === "query" && len === 2 && a === "search") {
      only(method, "POST");
      return ok(deps.query.search(requireBody(request?.body) as unknown as SearchQuery, principal));
    }

    if (head === "objects") {
      if (len === 3) {
        only(method, "GET");
        return ok({ object: getObject(a, b, principal) });
      }
      if (len === 4 && c === "neighbours") {
        only(method, "GET");
        const t = describe(a);
        return ok({ neighbours: deps.query.neighbours(t.id, coerceKey(t, b), queryTraverseOptions(query), principal) });
      }
      if (len === 4 && c === "traverse") {
        only(method, "GET");
        const t = describe(a);
        const maxDepth = qInt(query, "maxDepth");
        const limit = qInt(query, "limit");
        const options: TraverseOptions = { ...queryTraverseOptions(query), ...(maxDepth !== undefined ? { maxDepth } : {}), ...(limit !== undefined ? { limit } : {}) };
        return ok({ results: deps.query.traverse(t.id, coerceKey(t, b), options, principal) });
      }
    }

    if (head === "paths" && len === 1) {
      only(method, "POST");
      const body = requireBody(request?.body);
      const from = nodeRef(body.from, "from");
      const to = nodeRef(body.to, "to");
      const options = { ...traverseOptionsFromArgs(body), ...optionalInts(body, ["maxDepth", "maxPaths"]) };
      const r = deps.query.paths(from, to, options, principal);
      return ok({ paths: r.paths, truncated: r.truncated });
    }

    if (head === "actions") {
      if (len === 1) {
        only(method, "GET");
        return ok({ actions: deps.actions.list() });
      }
      if (len === 3 && b === "run") {
        only(method, "POST");
        return runActionRoute(a, request?.body, principal);
      }
    }

    if (head === "tools") {
      if (len === 1) {
        only(method, "GET");
        return ok({ tools: toolList() });
      }
      if (len === 2 && a === "call") {
        only(method, "POST");
        const body = requireBody(request?.body);
        return callTool(body.name, body.arguments, principal);
      }
    }

    if (head === "audit" && len === 1) {
      only(method, "GET");
      const limit = qInt(query, "limit") ?? DEFAULT_AUDIT_LIMIT;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_AUDIT_LIMIT) {
        throw new OntologyError("invalid_query", `limit must be an integer 1..${MAX_AUDIT_LIMIT}`);
      }
      const filter: { objectType?: string; key?: Key; actor?: string; action?: string } = {};
      const objectType = qFirst(query, "objectType");
      if (objectType !== undefined) filter.objectType = objectType;
      const actor = qFirst(query, "actor");
      if (actor !== undefined) filter.actor = actor;
      const action = qFirst(query, "action");
      if (action !== undefined) filter.action = action;
      const keyRaw = qFirst(query, "key");
      if (keyRaw !== undefined) {
        const t = objectType ? registry.describeObjectType(objectType) : undefined;
        filter.key = t ? coerceKey(t, keyRaw) : keyRaw;
      }
      const entries = deps.actions.audit.list(filter);
      return ok({ entries: entries.slice(-limit), total: entries.length, head: deps.actions.audit.head() });
    }

    if (head === "lineage") {
      only(method, "GET");
      if (!deps.lineage) throw new OntologyError("lineage_unavailable", "this ontology has no lineage graph attached");
      const depth = qInt(query, "depth");
      const options = depth === undefined ? {} : { depth };
      if (len === 2 && a === "impact") {
        const typeId = qFirst(query, "type");
        if (!typeId) throw new OntologyError("invalid_query", '"type" is required');
        const property = qFirst(query, "property");
        const id = property ? lineageId.field(typeId, property) : lineageId.object(typeId);
        return ok(deps.lineage.impact(id, options));
      }
      if (len === 2 && (a === "upstream" || a === "downstream")) {
        const id = qFirst(query, "id");
        if (!id) throw new OntologyError("invalid_query", '"id" is required');
        const hits = a === "upstream" ? deps.lineage.upstream(id, options) : deps.lineage.downstream(id, options);
        return ok({ id, direction: a, hits });
      }
      if (len === 2 && a === "history") {
        return ok({ events: deps.lineage.history(qFirst(query, "id")) });
      }
    }

    throw new OntologyError("route_not_found", `no route for ${request?.path}`);
  };

  return {
    basePath,
    tools: toolList,
    handle(request: ApiRequest): ApiResponse {
      try {
        return dispatch(request);
      } catch (e) {
        return errorResponse(e);
      }
    },
  };
}

// ---------- node:http adapter ----------

export interface HttpAdapterOptions {
  /**
   * Resolves the caller's Principal from the HTTP request, e.g. by verifying a bearer token.
   * Returning undefined makes the call anonymous (refused when policies are attached).
   * Throwing OntologyError("unauthenticated", ...) yields a 401.
   */
  resolvePrincipal?: (req: IncomingMessage) => Principal | undefined;
  /** Largest accepted JSON body in bytes (default 1 MiB). */
  maxBodyBytes?: number;
  /** Called on unexpected (non-ontology) errors; never receives the response body. */
  onError?: (err: unknown, req: IncomingMessage) => void;
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      reject(new OntologyError("payload_too_large", `request body exceeds ${maxBytes} bytes`));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) {
        reject(new OntologyError("payload_too_large", `request body exceeds ${maxBytes} bytes`));
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new OntologyError("invalid_json", "request body is not valid JSON"));
      }
    });
    req.on("error", (err) => reject(err));
  });
}

function queryFromUrl(url: URL): ApiQuery {
  const query: ApiQuery = {};
  for (const [k, v] of url.searchParams) {
    const cur = query[k];
    if (cur === undefined) query[k] = v;
    else if (Array.isArray(cur)) cur.push(v);
    else query[k] = [cur, v];
  }
  return query;
}

function sendJson(res: ServerResponse, response: ApiResponse): void {
  if (res.headersSent || res.writableEnded) return;
  const text = JSON.stringify(response.body);
  res.writeHead(response.status, {
    // RFC 9110 §15.5.6: a 405 must advertise the methods this server routes.
    ...(response.status === 405 ? { allow: "GET, HEAD, POST" } : {}),
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(text);
}

/**
 * Wraps an OntologyApi in a node:http Server (not listening yet; call listenOntologyServer or server.listen).
 * Only GET (read) and POST (JSON body) are routed; authentication is the resolvePrincipal hook's job.
 */
export function createOntologyHttpServer(api: OntologyApi, options: HttpAdapterOptions = {}): Server {
  const maxBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const method = String(req.method ?? "GET").toUpperCase();
      let body: unknown;
      if (method !== "GET" && method !== "HEAD") {
        try {
          const ct = req.headers["content-type"];
          if (ct !== undefined && !/^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i.test(String(ct))) {
            throw new OntologyError("unsupported_media_type", "content-type must be application/json");
          }
          body = await readJsonBody(req, maxBytes);
        } catch (e) {
          if (!(e instanceof OntologyError)) options.onError?.(e, req);
          sendJson(res, errorResponse(e));
          return;
        }
      }
      let principal: Principal | undefined;
      try {
        principal = options.resolvePrincipal?.(req);
      } catch (e) {
        if (!(e instanceof OntologyError)) options.onError?.(e, req);
        sendJson(res, errorResponse(e));
        return;
      }
      const url = new URL(req.url ?? "/", "http://ontology.local");
      const response = api.handle({ method, path: url.pathname, query: queryFromUrl(url), body, principal });
      sendJson(res, response);
    } catch (e) {
      options.onError?.(e, req);
      sendJson(res, errorResponse(e));
    }
  };
  return createServer((req, res) => {
    void handle(req, res);
  });
}

/** Starts listening (default 127.0.0.1, ephemeral port) and resolves with the bound URL. */
export function listenOntologyServer(
  server: Server,
  options: { port?: number; host?: string } = {},
): Promise<{ server: Server; host: string; port: number; url: string }> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      const addr = server.address();
      const actual = addr && typeof addr === "object" ? addr.port : port;
      const shown = host.includes(":") ? `[${host}]` : host;
      resolve({ server, host, port: actual, url: `http://${shown}:${actual}` });
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}
