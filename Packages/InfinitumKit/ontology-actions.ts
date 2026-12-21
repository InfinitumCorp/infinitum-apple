// Infinitum Ontology: governed Action Types, access policies and the audit log.
//
// An Action Type is a declarative, typed write bound to one Object Type ("create", "modify" or
// "delete"). Running an action validates its parameters, loads the target object, checks
// preconditions, asks the PolicyEngine (RBAC roles + ABAC attribute row filters + column rules),
// builds the planned change, validates the result against the Registry and then either commits it
// to the ObjectStore or, for a dry run, returns the plan without touching the store.
// Every attempt (committed, dry run, denied or failed) is appended to a hash-chained AuditLog:
// each entry carries the SHA-256 of the previous entry, so editing or dropping a line breaks verify().
// Runs directly on Node >= 22.6 (type stripping): erasable TypeScript only.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { OntologyError, checkValue } from "./ontology.ts";
import type { Filter, PropertyDef, Registry } from "./ontology.ts";
import type { Key, ObjectStore, StoredObject } from "./ontology-store.ts";

// ---------- Principals and policies ----------

export interface Principal {
  id: string;
  roles: string[];
  /** ABAC attributes, referenced from policy filters as "$principal.<name>". */
  attributes?: Record<string, unknown>;
}

/** "read", "action:<actionId>", "action:*" or "*". */
export type Operation = string;

export interface PolicyRule {
  id: string;
  effect: "allow" | "deny";
  /** Roles the rule applies to; omitted or "*" means every principal. */
  roles?: string[];
  operations?: Operation[];
  objectTypes?: string[];
  /** Row-level condition on the object; values may be "$principal.<attr>" or "$principal.id". */
  where?: Filter[];
  /** Column-level rules: these properties / tagged properties are hidden from reads and may not be written. */
  hideProperties?: string[];
  hideTags?: string[];
  description?: string;
}

export interface Decision {
  allowed: boolean;
  /** Rule ids that decided the outcome (the allow rule used, or the deny rules that matched). */
  rules: string[];
  reason: string;
  hiddenColumns: string[];
}

const ID = /^[a-z][a-zA-Z0-9_]{0,63}$/;

function resolveValue(v: unknown, principal: Principal): unknown {
  if (typeof v !== "string" || !v.startsWith("$principal.")) return v;
  const name = v.slice("$principal.".length);
  if (name === "id") return principal.id;
  return principal.attributes?.[name];
}

/** Evaluates registry-style filters against an object's properties. */
export function matchesFilters(props: Record<string, unknown>, filters: Filter[] = [], principal?: Principal): boolean {
  return filters.every((f) => {
    const actual = props[f.property];
    const want = principal ? resolveValue(f.value, principal) : f.value;
    switch (f.op) {
      case "eq":
        return want !== undefined && actual === want;
      case "ne":
        return actual !== want;
      case "gt":
      case "gte":
      case "lt":
      case "lte": {
        if (actual === undefined || actual === null || want === undefined || want === null) return false;
        if (typeof actual !== typeof want) return false;
        const a = actual as number | string;
        const b = want as number | string;
        return f.op === "gt" ? a > b : f.op === "gte" ? a >= b : f.op === "lt" ? a < b : a <= b;
      }
      case "in":
        return Array.isArray(want) && want.includes(actual);
      case "exists":
        return (actual !== undefined && actual !== null) === (want === undefined ? true : Boolean(want));
      default:
        return false;
    }
  });
}

export class PolicyEngine {
  private rules: PolicyRule[] = [];
  private registry: Registry;

  constructor(registry: Registry, rules: PolicyRule[] = []) {
    this.registry = registry;
    for (const r of rules) this.addRule(r);
  }

  addRule(rule: PolicyRule): PolicyRule {
    const errors: string[] = [];
    if (!rule || typeof rule.id !== "string" || !ID.test(rule.id)) errors.push("id must match [a-z][a-zA-Z0-9_]*");
    else if (this.rules.some((r) => r.id === rule.id)) errors.push(`policy "${rule.id}" already exists`);
    if (rule?.effect !== "allow" && rule?.effect !== "deny") errors.push('effect must be "allow" or "deny"');
    for (const t of rule?.objectTypes ?? []) if (!this.registry.describeObjectType(t)) errors.push(`unknown object type "${t}"`);
    for (const op of rule?.operations ?? []) {
      if (op !== "*" && op !== "read" && !/^action:(\*|[a-z][a-zA-Z0-9_]*)$/.test(op)) errors.push(`bad operation "${op}"`);
    }
    if (errors.length) throw new OntologyError("invalid_policy", `policy "${rule?.id}" is invalid`, errors);
    const frozen = Object.freeze(JSON.parse(JSON.stringify(rule))) as PolicyRule;
    this.rules.push(frozen);
    return frozen;
  }

  listRules(): PolicyRule[] {
    return [...this.rules];
  }

  private applies(rule: PolicyRule, principal: Principal, operation: Operation, typeId: string): boolean {
    const roleOk = !rule.roles || rule.roles.includes("*") || rule.roles.some((r) => principal.roles.includes(r));
    const opOk =
      !rule.operations ||
      rule.operations.some((op) => op === "*" || op === operation || (op === "action:*" && operation.startsWith("action:")));
    const typeOk = !rule.objectTypes || rule.objectTypes.includes(typeId);
    return roleOk && opOk && typeOk;
  }

  /** Columns of `typeId` hidden from this principal by any applicable rule. */
  hiddenColumns(principal: Principal, operation: Operation, typeId: string): string[] {
    const type = this.registry.describeObjectType(typeId);
    if (!type) return [];
    const hidden = new Set<string>();
    for (const rule of this.rules) {
      if (!this.applies(rule, principal, operation, typeId)) continue;
      for (const p of rule.hideProperties ?? []) if (p !== type.primaryKey) hidden.add(p);
      for (const [name, def] of Object.entries(type.properties)) {
        if (name !== type.primaryKey && (def.tags ?? []).some((t) => (rule.hideTags ?? []).includes(t))) hidden.add(name);
      }
    }
    return [...hidden].sort();
  }

  /**
   * Decides whether `principal` may perform `operation` on one object (row) of `typeId`.
   * Default deny; any matching deny rule wins over allow rules.
   */
  decide(principal: Principal, operation: Operation, typeId: string, row: Record<string, unknown>): Decision {
    const hiddenColumns = this.hiddenColumns(principal, operation, typeId);
    const applicable = this.rules.filter((r) => this.applies(r, principal, operation, typeId));
    const denies = applicable.filter((r) => r.effect === "deny" && matchesFilters(row, r.where, principal));
    if (denies.length) {
      return { allowed: false, rules: denies.map((r) => r.id), reason: `denied by ${denies.map((r) => r.id).join(", ")}`, hiddenColumns };
    }
    const allow = applicable.find((r) => r.effect === "allow" && matchesFilters(row, r.where, principal));
    if (allow) return { allowed: true, rules: [allow.id], reason: `allowed by ${allow.id}`, hiddenColumns };
    return { allowed: false, rules: [], reason: `no policy allows ${operation} on ${typeId}`, hiddenColumns };
  }

  /** Row- and column-filtered read: objects the principal may read, with hidden columns removed. */
  filterRead(principal: Principal, objects: StoredObject[]): StoredObject[] {
    const out: StoredObject[] = [];
    for (const o of objects) {
      const d = this.decide(principal, "read", o.type, o.properties);
      if (!d.allowed) continue;
      const props: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(o.properties)) if (!d.hiddenColumns.includes(k)) props[k] = v;
      out.push({ ...o, properties: props });
    }
    return out;
  }
}

// ---------- Hash-chained audit log ----------

export interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  roles: string[];
  action: string;
  objectType: string;
  key: Key | null;
  outcome: "committed" | "dry_run" | "denied" | "rejected";
  reason?: string;
  policyRules?: string[];
  params: Record<string, unknown>;
  changes?: Record<string, { before: unknown; after: unknown }>;
  objectVersion?: number;
  prevHash: string;
  hash: string;
}

export const GENESIS_HASH = "0".repeat(64);

/** JSON with object keys sorted at every level, so hashes do not depend on key order. */
export function canonicalJSON(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJSON(v)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJSON(obj[k])}`).join(",")}}`;
}

export function hashEntry(entry: Omit<AuditEntry, "hash">): string {
  const { hash: _ignored, ...rest } = entry as AuditEntry;
  return createHash("sha256").update(canonicalJSON(rest)).digest("hex");
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object") {
    for (const k of Object.keys(v as object)) deepFreeze((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

export class AuditLog {
  private entries: AuditEntry[] = [];
  private path?: string;
  private now: () => Date;

  /** With `path`, existing entries are loaded (and verified) and every new entry is appended as one JSON line. */
  constructor(options: { path?: string; now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
    this.path = options.path;
    if (this.path && existsSync(this.path)) {
      const lines = readFileSync(this.path, "utf8").split("\n").filter((l) => l.trim());
      const loaded: AuditEntry[] = [];
      lines.forEach((line, i) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          throw new OntologyError("audit_corrupt", `audit log line ${i + 1} is not valid JSON`);
        }
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new OntologyError("audit_corrupt", `audit log line ${i + 1} is not an audit entry object`);
        }
        loaded.push(parsed as AuditEntry);
      });
      const problems = AuditLog.verifyEntries(loaded);
      if (problems.length) throw new OntologyError("audit_corrupt", `audit log at ${this.path} failed verification`, problems);
      this.entries = loaded.map((e) => deepFreeze(e));
    }
  }

  append(entry: Omit<AuditEntry, "seq" | "at" | "prevHash" | "hash">): AuditEntry {
    const prev = this.entries[this.entries.length - 1];
    const base: Omit<AuditEntry, "hash"> = JSON.parse(
      JSON.stringify({ ...entry, seq: this.entries.length + 1, at: this.now().toISOString(), prevHash: prev?.hash ?? GENESIS_HASH }),
    );
    const full = deepFreeze({ ...base, hash: hashEntry(base) }) as AuditEntry;
    if (this.path) {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, JSON.stringify(full) + "\n", { mode: 0o600 });
    }
    this.entries.push(full);
    return full;
  }

  /** Entries are frozen; the returned array is a copy, so callers cannot reorder or drop entries. */
  list(filter: { objectType?: string; key?: Key; actor?: string; action?: string } = {}): AuditEntry[] {
    return this.entries.filter(
      (e) =>
        (filter.objectType === undefined || e.objectType === filter.objectType) &&
        (filter.key === undefined || e.key === filter.key) &&
        (filter.actor === undefined || e.actor === filter.actor) &&
        (filter.action === undefined || e.action === filter.action),
    );
  }

  get length(): number {
    return this.entries.length;
  }

  head(): string {
    return this.entries[this.entries.length - 1]?.hash ?? GENESIS_HASH;
  }

  verify(): string[] {
    return AuditLog.verifyEntries(this.entries);
  }

  static verifyEntries(entries: AuditEntry[]): string[] {
    const problems: string[] = [];
    let prev = GENESIS_HASH;
    entries.forEach((e, i) => {
      if (e.seq !== i + 1) problems.push(`entry ${i + 1}: seq is ${e.seq}`);
      if (e.prevHash !== prev) problems.push(`entry ${i + 1}: prevHash does not match the previous entry`);
      if (hashEntry(e) !== e.hash) problems.push(`entry ${i + 1}: hash does not match its contents`);
      prev = e.hash;
    });
    return problems;
  }
}

// ---------- Action Types ----------

export interface ActionParameter extends PropertyDef {}

export interface ActionType {
  id: string;
  displayName?: string;
  description?: string;
  objectType: string;
  kind: "create" | "modify" | "delete";
  /**
   * Typed parameters. For "modify" and "delete" a parameter named after the object type's primary
   * key identifies the target object (added automatically when missing).
   */
  parameters: Record<string, ActionParameter>;
  /** Property <- parameter name ("$param") or a literal value. Defaults to same-named parameters. */
  edits?: Record<string, { param: string } | { value: unknown }>;
  /** Conditions the current object must satisfy (modify/delete); values may be "$param.<name>". */
  preconditions?: Filter[];
  /** Agents may only call actions marked agentCallable (default true). */
  agentCallable?: boolean;
  deprecated?: { reason: string };
}

export interface ActionPlan {
  action: string;
  kind: ActionType["kind"];
  objectType: string;
  key: Key;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changes: Record<string, { before: unknown; after: unknown }>;
}

export interface ActionResult {
  ok: boolean;
  dryRun: boolean;
  outcome: AuditEntry["outcome"];
  plan?: ActionPlan;
  object?: StoredObject;
  errors: string[];
  audit: AuditEntry;
}

export interface ActionRunOptions {
  dryRun?: boolean;
  /** Optimistic concurrency: the object version the caller last saw. */
  expectedVersion?: number;
  /** Set by agent surfaces; refuses actions with agentCallable: false. */
  viaAgent?: boolean;
}

const KINDS = ["create", "modify", "delete"];
const PARAM_KINDS = ["string", "number", "integer", "boolean", "timestamp", "json", "enum", "array"];

export class ActionRegistry {
  readonly store: ObjectStore;
  readonly policies: PolicyEngine;
  readonly audit: AuditLog;
  private actions = new Map<string, ActionType>();

  constructor(store: ObjectStore, policies: PolicyEngine, audit: AuditLog) {
    this.store = store;
    this.policies = policies;
    this.audit = audit;
  }

  register(action: ActionType): ActionType {
    const registry = this.store.registry;
    const errors: string[] = [];
    if (!action || typeof action.id !== "string" || !ID.test(action.id)) errors.push("id must match [a-z][a-zA-Z0-9_]*");
    else if (this.actions.has(action.id)) errors.push(`action "${action.id}" already exists`);
    if (!KINDS.includes(action?.kind)) errors.push(`kind must be one of ${KINDS.join(", ")}`);
    const type = registry.describeObjectType(action?.objectType);
    if (!type) errors.push(`unknown object type "${action?.objectType}"`);
    const parameters: Record<string, ActionParameter> = { ...(action?.parameters ?? {}) };
    if (type) {
      if ((action.kind === "modify" || action.kind === "delete") && !parameters[type.primaryKey]) {
        parameters[type.primaryKey] = { ...type.properties[type.primaryKey], required: true };
      }
      for (const [name, def] of Object.entries(parameters)) {
        if (!ID.test(name)) errors.push(`parameter "${name}" has a bad name`);
        if (!def || !PARAM_KINDS.includes(def.type)) errors.push(`parameter "${name}" needs a valid type`);
        else if (def.type === "enum" && !(def.values ?? []).length) errors.push(`parameter "${name}" needs enum values`);
      }
      const edits = action.edits ?? {};
      for (const [prop, src] of Object.entries(edits)) {
        if (!type.properties[prop]) errors.push(`edit target "${prop}" is not a property of ${type.id}`);
        if (prop === type.primaryKey && action.kind === "modify") errors.push("a modify action cannot change the primary key");
        if ("param" in src && !parameters[src.param]) errors.push(`edit "${prop}" uses unknown parameter "${src.param}"`);
        if ("value" in src && type.properties[prop]) {
          const err = checkValue(prop, type.properties[prop], src.value);
          if (err) errors.push(`edit "${prop}": ${err}`);
        }
      }
      if (!action.edits && action.kind !== "delete") {
        for (const p of Object.keys(parameters)) if (!type.properties[p]) errors.push(`parameter "${p}" is not a property of ${type.id}; map it with edits`);
      }
      for (const f of action.preconditions ?? []) {
        if (!type.properties[f.property]) errors.push(`precondition on unknown property "${f.property}"`);
        if (action.kind === "create") errors.push("create actions cannot have preconditions on an existing object");
      }
    }
    if (errors.length) throw new OntologyError("invalid_action", `action "${action?.id}" is invalid`, errors);
    const normalized = deepFreeze(JSON.parse(JSON.stringify({ agentCallable: true, ...action, parameters }))) as ActionType;
    this.actions.set(normalized.id, normalized);
    return normalized;
  }

  get(id: string): ActionType | undefined {
    return this.actions.get(id);
  }

  list(options: { objectType?: string; agentCallable?: boolean } = {}): ActionType[] {
    return [...this.actions.values()].filter(
      (a) => (!options.objectType || a.objectType === options.objectType) && (options.agentCallable === undefined || a.agentCallable === options.agentCallable),
    );
  }

  /** Runs (or with dryRun, plans) an action for `principal`. Never throws for validation/policy failures; see result.errors. */
  run(actionId: string, params: Record<string, unknown>, principal: Principal, options: ActionRunOptions = {}): ActionResult {
    const dryRun = Boolean(options.dryRun);
    const action = this.actions.get(actionId);
    const objectType = action?.objectType ?? "";
    const registry = this.store.registry;
    const type = action ? registry.describeObjectType(action.objectType) : undefined;
    const safeParams = this.redactParams(action, params ?? {});
    const reject = (outcome: "denied" | "rejected", errors: string[], extra: Partial<AuditEntry> = {}, key: Key | null = null): ActionResult => {
      const audit = this.audit.append({
        actor: typeof principal?.id === "string" ? principal.id : "unknown",
        roles: Array.isArray(principal?.roles) ? principal.roles.filter((r) => typeof r === "string") : [],
        action: actionId,
        objectType,
        key,
        outcome,
        reason: errors.join("; "),
        params: safeParams,
        ...extra,
      });
      return { ok: false, dryRun, outcome, errors, audit };
    };

    if (!principal || typeof principal.id !== "string" || !Array.isArray(principal.roles)) return reject("denied", ["a principal with an id and roles is required"]);
    if (!action || !type) return reject("rejected", [`unknown action "${actionId}"`]);
    if (action.deprecated) return reject("rejected", [`action "${actionId}" is deprecated: ${action.deprecated.reason}`]);
    if (options.viaAgent && action.agentCallable === false) return reject("denied", [`action "${actionId}" is not callable by agents`]);

    // 1. Parameters.
    const paramErrors: string[] = [];
    if (!params || typeof params !== "object" || Array.isArray(params)) paramErrors.push("params must be an object");
    else {
      for (const name of Object.keys(params)) if (!action.parameters[name]) paramErrors.push(`unknown parameter "${name}"`);
      for (const [name, def] of Object.entries(action.parameters)) {
        const err = checkValue(name, def, params[name]);
        if (err) paramErrors.push(err);
      }
    }
    if (paramErrors.length) return reject("rejected", paramErrors);

    // 2. Target object.
    let before: StoredObject | undefined;
    let key: Key;
    if (action.kind === "create") {
      key = (params[type.primaryKey] ?? (action.edits?.[type.primaryKey] && "param" in action.edits[type.primaryKey] ? params[(action.edits[type.primaryKey] as { param: string }).param] : undefined)) as Key;
    } else {
      key = params[type.primaryKey] as Key;
      before = this.store.get(type.id, key);
      if (!before) return reject("rejected", [`${type.id} ${key} does not exist`], {}, key ?? null);
    }
    if (action.kind === "create" && key !== undefined && this.store.get(type.id, key)) {
      return reject("rejected", [`${type.id} ${key} already exists`], {}, key);
    }

    // 3. Preconditions (values may reference "$param.<name>").
    if (before && action.preconditions?.length) {
      const resolved = action.preconditions.map((f) =>
        typeof f.value === "string" && f.value.startsWith("$param.") ? { ...f, value: params[f.value.slice(7)] } : f,
      );
      const failed = resolved.filter((f) => !matchesFilters(before!.properties, [f], principal));
      if (failed.length) return reject("rejected", failed.map((f) => `precondition failed: ${f.property} ${f.op} ${JSON.stringify(f.value)}`), {}, key);
    }

    // 4. Planned state.
    let after: Record<string, unknown> | null = null;
    if (action.kind !== "delete") {
      const edits = action.edits ?? Object.fromEntries(Object.keys(action.parameters).map((p) => [p, { param: p }]));
      const changes: Record<string, unknown> = {};
      for (const [prop, src] of Object.entries(edits)) {
        const v = "param" in src ? params[src.param] : src.value;
        if (v !== undefined) changes[prop] = v;
      }
      if (action.kind === "create") after = changes;
      else {
        after = { ...before!.properties };
        for (const [k, v] of Object.entries(changes)) {
          if (k === type.primaryKey) continue;
          if (v === null && !type.properties[k]?.required) delete after[k];
          else after[k] = v;
        }
      }
      const errs = registry.validateObject(type.id, after);
      if (errs.length) return reject("rejected", errs, {}, key ?? null);
      if (action.kind === "create") key = registry.primaryKeyOf(type.id, after);
    }
    const diff = this.diff(before?.properties ?? null, after);

    // 5. Policy: row-level on the current row (or the new row for create) and, for modify,
    //    also on the resulting row so nobody can move a row out of their own scope.
    const operation = `action:${action.id}`;
    const rows = [before?.properties, after].filter(Boolean) as Record<string, unknown>[];
    for (const row of rows) {
      const d = this.policies.decide(principal, operation, type.id, row);
      if (!d.allowed) return reject("denied", [d.reason], { policyRules: d.rules }, key);
    }
    const hidden = this.policies.hiddenColumns(principal, operation, type.id);
    const blocked = Object.keys(diff).filter((c) => hidden.includes(c));
    if (blocked.length && action.kind !== "delete") return reject("denied", [`column policy forbids writing ${blocked.join(", ")}`], {}, key);
    const decision = this.policies.decide(principal, operation, type.id, rows[0]);

    const plan: ActionPlan = { action: action.id, kind: action.kind, objectType: type.id, key, before: before ? { ...before.properties } : null, after, changes: diff };
    const auditBase = {
      actor: principal.id,
      roles: [...principal.roles],
      action: action.id,
      objectType: type.id,
      key,
      policyRules: decision.rules,
      params: safeParams,
      changes: this.redactChanges(type.id, diff),
    };

    // 6. Dry run stops here.
    if (dryRun) {
      const audit = this.audit.append({ ...auditBase, outcome: "dry_run" });
      return { ok: true, dryRun, outcome: "dry_run", plan, errors: [], audit };
    }

    // 7. Commit.
    let object: StoredObject | undefined;
    try {
      if (action.kind === "delete") this.store.delete(type.id, key, { cascade: false });
      else object = this.store.put(type.id, after!, { expectedVersion: options.expectedVersion ?? (before ? before.version : 0) });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return reject("rejected", [msg], { policyRules: decision.rules }, key);
    }
    const audit = this.audit.append({ ...auditBase, outcome: "committed", objectVersion: object?.version });
    return { ok: true, dryRun, outcome: "committed", plan, object, errors: [], audit };
  }

  private diff(before: Record<string, unknown> | null, after: Record<string, unknown> | null): Record<string, { before: unknown; after: unknown }> {
    const out: Record<string, { before: unknown; after: unknown }> = {};
    const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
    for (const k of [...keys].sort()) {
      const b = before?.[k];
      const a = after?.[k];
      if (canonicalJSON(b) !== canonicalJSON(a)) out[k] = { before: b ?? null, after: a ?? null };
    }
    return out;
  }

  private secretColumns(typeId: string): Set<string> {
    const type = this.store.registry.describeObjectType(typeId);
    const out = new Set<string>();
    for (const [name, def] of Object.entries(type?.properties ?? {})) if ((def.tags ?? []).some((t) => t === "secret" || t === "pii")) out.add(name);
    return out;
  }

  /** Parameters mapped to secret/pii columns (or tagged so themselves) are not written to the audit log. */
  private redactParams(action: ActionType | undefined, params: Record<string, unknown>): Record<string, unknown> {
    if (!params || typeof params !== "object") return {};
    const secret = action ? this.secretColumns(action.objectType) : new Set<string>();
    const sensitiveParams = new Set<string>();
    if (action) {
      for (const [name, def] of Object.entries(action.parameters)) if ((def.tags ?? []).some((t) => t === "secret" || t === "pii")) sensitiveParams.add(name);
      const edits = action.edits ?? Object.fromEntries(Object.keys(action.parameters).map((p) => [p, { param: p }]));
      for (const [prop, src] of Object.entries(edits)) if (secret.has(prop) && "param" in src) sensitiveParams.add(src.param);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) out[k] = sensitiveParams.has(k) ? "[redacted]" : v;
    return out;
  }

  private redactChanges(typeId: string, diff: Record<string, { before: unknown; after: unknown }>): Record<string, { before: unknown; after: unknown }> {
    const secret = this.secretColumns(typeId);
    const out: Record<string, { before: unknown; after: unknown }> = {};
    for (const [k, v] of Object.entries(diff)) out[k] = secret.has(k) ? { before: "[redacted]", after: "[redacted]" } : v;
    return out;
  }

  /** MCP-style tool descriptors for agent-callable actions (JSON Schema input). */
  toolDescriptors(): Array<{ name: string; description: string; inputSchema: Record<string, unknown> }> {
    const toSchema = (def: ActionParameter): Record<string, unknown> => {
      const base = (k: string | undefined): Record<string, unknown> => {
        switch (k) {
          case "integer":
            return { type: "integer" };
          case "number":
            return { type: "number" };
          case "boolean":
            return { type: "boolean" };
          case "timestamp":
            return { type: "string", format: "date-time" };
          case "string":
            return { type: "string" };
          default:
            return {};
        }
      };
      if (def.type === "enum") return { type: "string", enum: def.values ?? [] };
      if (def.type === "array") return { type: "array", items: base(def.items) };
      return base(def.type);
    };
    return this.list({ agentCallable: true })
      .filter((a) => !a.deprecated)
      .map((a) => ({
        name: `ontology_action_${a.id}`,
        description: a.description ?? `${a.kind} ${a.objectType}`,
        inputSchema: {
          type: "object",
          additionalProperties: false,
          properties: Object.fromEntries(Object.entries(a.parameters).map(([n, d]) => [n, { ...toSchema(d), ...(d.description ? { description: d.description } : {}) }])),
          required: Object.entries(a.parameters).filter(([, d]) => d.required).map(([n]) => n),
        },
      }));
  }
}
