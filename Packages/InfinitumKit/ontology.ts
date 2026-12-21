// Infinitum Ontology: a Databricks Unity Ontology / Palantir-style semantic layer.
//
// This file is the registry: Object Types, Link Types and governed Metric Definitions,
// validated on registration and on every write, with semver version history.
// Runs directly on Node >= 22.6 (type stripping): only erasable TypeScript syntax is used
// (no enums, no parameter properties, no namespaces).

export type PropertyKind = "string" | "number" | "integer" | "boolean" | "timestamp" | "json" | "enum" | "array";

export interface PropertyDef {
  type: PropertyKind;
  required?: boolean;
  nullable?: boolean;
  /** Allowed values when type is "enum". */
  values?: string[];
  /** Element type when type is "array". */
  items?: Exclude<PropertyKind, "array" | "enum">;
  description?: string;
  /** Governance tags, e.g. "pii", "secret", "internal". Column policies key off these. */
  tags?: string[];
}

export interface Deprecation {
  reason: string;
  since: string;
  replacedBy?: string;
}

export interface ObjectType<T = any> {
  id: string;
  /** Display name; `displayName` is accepted as an alias. */
  name?: string;
  displayName?: string;
  /** Property name -> definition. */
  properties?: Record<string, PropertyDef>;
  /** Legacy shorthand: property name -> kind string ("string", "number", ...). */
  schema?: Record<string, any>;
  /** Defaults to "id"; added as a required string property if not declared. */
  primaryKey?: string;
  /** Semver "MAJOR.MINOR.PATCH" (a bare integer N is read as "N.0.0"). */
  version: string | number;
  description?: string;
  tags?: string[];
  metadata?: Record<string, string>;
  deprecated?: Deprecation;
}

export interface NormalizedObjectType {
  id: string;
  displayName: string;
  primaryKey: string;
  properties: Record<string, PropertyDef>;
  version: string;
  description?: string;
  tags: string[];
  metadata: Record<string, string>;
  deprecated?: Deprecation;
}

export type Cardinality = "one-to-one" | "one-to-many" | "many-to-one" | "many-to-many";

export interface LinkType {
  id: string;
  displayName?: string;
  sourceType: string;
  targetType: string;
  cardinality: Cardinality;
  /** Directional links are traversed source -> target only unless asked for the inverse. Default true. */
  directional?: boolean;
  /** Name of the reverse direction, e.g. "runs" for "session". */
  inverseName?: string;
  description?: string;
  deprecated?: Deprecation;
}

export type Aggregation = "count" | "countDistinct" | "sum" | "avg" | "min" | "max";

export type FilterOp = "eq" | "ne" | "gt" | "gte" | "lt" | "lte" | "in" | "exists";

export interface Filter {
  property: string;
  op: FilterOp;
  value?: unknown;
}

export interface AggregateMetric {
  id: string;
  displayName?: string;
  kind: "aggregate";
  objectType: string;
  aggregation: Aggregation;
  /** Required for every aggregation except "count". */
  property?: string;
  filters?: Filter[];
  unit?: string;
  owner?: string;
  description?: string;
  version?: string | number;
}

export interface DerivedMetric {
  id: string;
  displayName?: string;
  kind: "derived";
  op: "ratio" | "difference" | "sum" | "product";
  inputs: [string, string];
  unit?: string;
  owner?: string;
  description?: string;
  version?: string | number;
}

export type MetricDefinition = AggregateMetric | DerivedMetric;

export interface VersionRecord {
  kind: "objectType" | "linkType" | "metric";
  id: string;
  version: string;
  previous?: string;
  at: string;
  change: "created" | "major" | "minor" | "patch" | "deprecated";
  added: string[];
  removed: string[];
  changed: string[];
}

export class OntologyError extends Error {
  code: string;
  details: string[];
  constructor(code: string, message: string, details: string[] = []) {
    super(details.length ? `${message}: ${details.join("; ")}` : message);
    this.name = "OntologyError";
    this.code = code;
    this.details = details;
  }
}

const ID = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const KINDS: PropertyKind[] = ["string", "number", "integer", "boolean", "timestamp", "json", "enum", "array"];
const NUMERIC: PropertyKind[] = ["number", "integer"];
const ORDERED: PropertyKind[] = ["number", "integer", "timestamp", "string"];
const AGGS: Aggregation[] = ["count", "countDistinct", "sum", "avg", "min", "max"];
const CARDS: Cardinality[] = ["one-to-one", "one-to-many", "many-to-one", "many-to-many"];
const OPS: FilterOp[] = ["eq", "ne", "gt", "gte", "lt", "lte", "in", "exists"];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

export function parseVersion(v: string | number | undefined): [number, number, number] | null {
  if (v === undefined) return [1, 0, 0];
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 ? [v, 0, 0] : null;
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

export function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

function bumpKind(prev: [number, number, number], next: [number, number, number]): "major" | "minor" | "patch" {
  if (next[0] > prev[0]) return "major";
  if (next[1] > prev[1]) return "minor";
  return "patch";
}

function vstr(v: [number, number, number]): string {
  return v.join(".");
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as object)
      .filter((k) => (value as any)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as any)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function checkPropertyDef(name: string, def: PropertyDef, errors: string[]) {
  if (!ID.test(name)) errors.push(`property "${name}" is not a valid identifier`);
  if (!def || typeof def !== "object") {
    errors.push(`property "${name}" has no definition`);
    return;
  }
  if (!KINDS.includes(def.type)) errors.push(`property "${name}" has unknown type "${(def as any).type}"`);
  if (def.type === "enum" && (!Array.isArray(def.values) || def.values.length === 0 || def.values.some((v) => typeof v !== "string"))) {
    errors.push(`enum property "${name}" needs a non-empty list of string values`);
  }
  if (def.type === "array" && def.items !== undefined && !KINDS.includes(def.items)) {
    errors.push(`array property "${name}" has unknown item type "${def.items}"`);
  }
  if (def.tags !== undefined && (!Array.isArray(def.tags) || def.tags.some((t) => typeof t !== "string"))) {
    errors.push(`property "${name}" tags must be strings`);
  }
}

/** Validates one value against a property definition; returns an error string or null. */
export function checkValue(name: string, def: PropertyDef, value: unknown): string | null {
  if (value === undefined) return def.required ? `"${name}" is required` : null;
  if (value === null) return def.nullable || !def.required ? null : `"${name}" may not be null`;
  const kind = def.type === "array" ? def.items : def.type;
  const one = (v: unknown, k: PropertyKind | undefined): boolean => {
    switch (k) {
      case undefined:
      case "json":
        return true;
      case "string":
        return typeof v === "string";
      case "number":
        return typeof v === "number" && Number.isFinite(v);
      case "integer":
        return typeof v === "number" && Number.isInteger(v);
      case "boolean":
        return typeof v === "boolean";
      case "timestamp":
        return typeof v === "string" && ISO.test(v) && !Number.isNaN(Date.parse(v));
      case "enum":
        return typeof v === "string" && (def.values ?? []).includes(v);
      default:
        return false;
    }
  };
  if (def.type === "array") {
    if (!Array.isArray(value)) return `"${name}" must be an array`;
    return value.every((v) => one(v, kind)) ? null : `"${name}" items must be ${kind}`;
  }
  if (!one(value, def.type)) {
    return def.type === "enum" ? `"${name}" must be one of ${(def.values ?? []).join(", ")}` : `"${name}" must be ${def.type}`;
  }
  return null;
}

export interface RegistryOptions {
  /** Clock for audit timestamps; tests inject a fixed one. */
  now?: () => Date;
}

export interface RegistrySnapshot {
  format: "infinitum-ontology/registry";
  formatVersion: 1;
  objectTypes: NormalizedObjectType[];
  linkTypes: LinkType[];
  metrics: MetricDefinition[];
  history: VersionRecord[];
}

export class Registry {
  private objectTypes = new Map<string, ObjectType>();
  private normalized = new Map<string, NormalizedObjectType>();
  private linkTypes = new Map<string, LinkType>();
  private metrics = new Map<string, MetricDefinition>();
  private history: VersionRecord[] = [];
  private now: () => Date;

  constructor(options: RegistryOptions = {}) {
    this.now = options.now ?? (() => new Date());
  }

  // ---------- Object Types ----------

  /** Normalizes and validates a definition without registering it. Throws OntologyError. */
  normalizeObjectType(type: ObjectType): NormalizedObjectType {
    const errors: string[] = [];
    if (!type || typeof type !== "object") throw new OntologyError("invalid_object_type", "object type must be an object");
    if (typeof type.id !== "string" || !ID.test(type.id)) errors.push(`id "${type.id}" is not a valid identifier`);
    const version = parseVersion(type.version);
    if (!version) errors.push(`version "${type.version}" is not MAJOR.MINOR.PATCH`);

    const properties: Record<string, PropertyDef> = {};
    if (type.properties && type.schema) errors.push("give either properties or schema, not both");
    if (type.properties) {
      for (const [name, def] of Object.entries(type.properties)) {
        checkPropertyDef(name, def, errors);
        properties[name] = { ...def };
      }
    } else if (type.schema) {
      for (const [name, kind] of Object.entries(type.schema)) {
        const def: PropertyDef = typeof kind === "string" ? { type: kind as PropertyKind } : (kind as PropertyDef);
        checkPropertyDef(name, def, errors);
        properties[name] = { ...def };
      }
    }
    const primaryKey = type.primaryKey ?? "id";
    if (!ID.test(primaryKey)) errors.push(`primary key "${primaryKey}" is not a valid identifier`);
    const pk = properties[primaryKey];
    if (!pk) {
      properties[primaryKey] = { type: "string", required: true };
    } else {
      if (pk.type !== "string" && pk.type !== "integer") errors.push(`primary key "${primaryKey}" must be string or integer`);
      if (pk.nullable) errors.push(`primary key "${primaryKey}" may not be nullable`);
      properties[primaryKey] = { ...pk, required: true };
    }
    if (type.tags !== undefined && (!Array.isArray(type.tags) || type.tags.some((t) => typeof t !== "string"))) {
      errors.push("tags must be strings");
    }
    if (type.metadata !== undefined && (typeof type.metadata !== "object" || Object.values(type.metadata).some((v) => typeof v !== "string"))) {
      errors.push("metadata values must be strings");
    }
    if (errors.length) throw new OntologyError("invalid_object_type", `object type "${type.id}" is invalid`, errors);
    return {
      id: type.id,
      displayName: type.displayName ?? type.name ?? type.id,
      primaryKey,
      properties,
      version: vstr(version!),
      description: type.description,
      tags: [...(type.tags ?? [])],
      metadata: { ...(type.metadata ?? {}) },
      deprecated: type.deprecated,
    };
  }

  /**
   * Registers an object type, or a new version of one.
   * Re-registering the same definition is a no-op. A changed definition needs a higher version:
   * breaking changes (removed property, changed type, new required property, changed primary key)
   * need a MAJOR bump; additive changes need at least a MINOR/PATCH bump.
   */
  registerObjectType(type: ObjectType): NormalizedObjectType {
    const next = this.normalizeObjectType(type);
    const prev = this.normalized.get(next.id);
    if (!prev) {
      this.store(type, next);
      this.record("objectType", next.id, next.version, undefined, "created", Object.keys(next.properties), [], []);
      return next;
    }
    if (stable({ ...prev, version: "" }) === stable({ ...next, version: "" })) {
      if (prev.version !== next.version) {
        throw new OntologyError("version_conflict", `object type "${next.id}" is unchanged; keep version ${prev.version}`);
      }
      return prev;
    }
    const pv = parseVersion(prev.version)!;
    const nv = parseVersion(next.version)!;
    if (compareVersions(nv, pv) <= 0) {
      throw new OntologyError("version_conflict", `object type "${next.id}" changed; version must be above ${prev.version}, got ${next.version}`);
    }
    const added = Object.keys(next.properties).filter((k) => !(k in prev.properties));
    const removed = Object.keys(prev.properties).filter((k) => !(k in next.properties));
    const changed = Object.keys(next.properties).filter((k) => k in prev.properties && stable(prev.properties[k]) !== stable(next.properties[k]));
    const breaking =
      removed.length > 0 ||
      prev.primaryKey !== next.primaryKey ||
      changed.some((k) => prev.properties[k].type !== next.properties[k].type || (!prev.properties[k].required && next.properties[k].required) ||
        (prev.properties[k].type === "enum" && (prev.properties[k].values ?? []).some((v) => !(next.properties[k].values ?? []).includes(v)))) ||
      added.some((k) => next.properties[k].required);
    const kind = bumpKind(pv, nv);
    if (breaking && kind !== "major") {
      throw new OntologyError("breaking_change", `object type "${next.id}" has a breaking change and needs a major version bump`, [
        ...removed.map((k) => `removed ${k}`),
        ...changed.map((k) => `changed ${k}`),
        ...added.filter((k) => next.properties[k].required).map((k) => `new required ${k}`),
      ]);
    }
    if (breaking) this.assertNoDependents(next.id, removed);
    this.store(type, next);
    this.record("objectType", next.id, next.version, prev.version, kind, added, removed, changed);
    return next;
  }

  private store(original: ObjectType, normalized: NormalizedObjectType) {
    this.objectTypes.set(normalized.id, original);
    this.normalized.set(normalized.id, Object.freeze(normalized) as NormalizedObjectType);
  }

  private assertNoDependents(typeId: string, removed: string[]) {
    const broken: string[] = [];
    for (const m of this.metrics.values()) {
      if (m.kind === "aggregate" && m.objectType === typeId) {
        const used = [m.property, ...(m.filters ?? []).map((f) => f.property)].filter(Boolean) as string[];
        for (const p of used) if (removed.includes(p)) broken.push(`metric ${m.id} uses ${p}`);
      }
    }
    if (broken.length) throw new OntologyError("dependency", `cannot remove properties of "${typeId}"`, broken);
  }

  /** The definition object as registered (same reference). */
  getObjectType(id: string): ObjectType | undefined {
    return this.objectTypes.get(id);
  }

  /** The validated, normalized definition. */
  describeObjectType(id: string): NormalizedObjectType | undefined {
    return this.normalized.get(id);
  }

  listObjectTypes(options: { includeDeprecated?: boolean; tag?: string } = {}): NormalizedObjectType[] {
    return [...this.normalized.values()].filter(
      (t) => (options.includeDeprecated || !t.deprecated) && (!options.tag || t.tags.includes(options.tag)),
    );
  }

  deprecateObjectType(id: string, reason: string, replacedBy?: string): NormalizedObjectType {
    const prev = this.requireType(id);
    if (!reason) throw new OntologyError("invalid_deprecation", "a deprecation needs a reason");
    if (replacedBy !== undefined && !this.normalized.has(replacedBy)) {
      throw new OntologyError("unknown_object_type", `replacement "${replacedBy}" is not registered`);
    }
    const next = { ...prev, deprecated: { reason, since: this.now().toISOString(), replacedBy } };
    this.normalized.set(id, Object.freeze(next) as NormalizedObjectType);
    this.record("objectType", id, prev.version, prev.version, "deprecated", [], [], []);
    return next;
  }

  private requireType(id: string): NormalizedObjectType {
    const t = this.normalized.get(id);
    if (!t) throw new OntologyError("unknown_object_type", `object type "${id}" is not registered`);
    return t;
  }

  /** Lists every problem with `object` as an instance of `typeId` (empty when valid). */
  validateObject(typeId: string, object: Record<string, unknown>, options: { partial?: boolean } = {}): string[] {
    const type = this.requireType(typeId);
    if (!object || typeof object !== "object" || Array.isArray(object)) return ["object must be a plain object"];
    const errors: string[] = [];
    for (const key of Object.keys(object)) {
      if (!(key in type.properties)) errors.push(`"${key}" is not a property of ${typeId}`);
    }
    for (const [name, def] of Object.entries(type.properties)) {
      if (options.partial && object[name] === undefined) continue;
      const problem = checkValue(name, def, object[name]);
      if (problem) errors.push(problem);
    }
    return errors;
  }

  /** Throws OntologyError("invalid_object") unless the write is valid. Deprecated types refuse new writes. */
  assertValidObject(typeId: string, object: Record<string, unknown>, options: { partial?: boolean } = {}) {
    const type = this.requireType(typeId);
    if (type.deprecated) {
      throw new OntologyError("deprecated", `object type "${typeId}" is deprecated${type.deprecated.replacedBy ? `; use ${type.deprecated.replacedBy}` : ""}`);
    }
    const errors = this.validateObject(typeId, object, options);
    if (errors.length) throw new OntologyError("invalid_object", `invalid ${typeId}`, errors);
  }

  primaryKeyOf(typeId: string, object: Record<string, unknown>): string | number {
    const type = this.requireType(typeId);
    const key = object[type.primaryKey];
    if (typeof key !== "string" && typeof key !== "number") {
      throw new OntologyError("invalid_object", `${typeId} has no primary key "${type.primaryKey}"`);
    }
    return key;
  }

  // ---------- Link Types ----------

  registerLinkType(link: LinkType): LinkType {
    const errors: string[] = [];
    if (!link || typeof link !== "object") throw new OntologyError("invalid_link_type", "link type must be an object");
    if (typeof link.id !== "string" || !ID.test(link.id)) errors.push(`id "${link.id}" is not a valid identifier`);
    if (!CARDS.includes(link.cardinality)) errors.push(`cardinality "${link.cardinality}" must be one of ${CARDS.join(", ")}`);
    for (const end of ["sourceType", "targetType"] as const) {
      const t = this.normalized.get(link[end]);
      if (!t) errors.push(`${end} "${link[end]}" is not a registered object type`);
      else if (t.deprecated) errors.push(`${end} "${link[end]}" is deprecated`);
    }
    if (link.inverseName !== undefined && !ID.test(link.inverseName)) errors.push(`inverseName "${link.inverseName}" is not a valid identifier`);
    if (link.directional === false && link.cardinality !== "many-to-many" && link.cardinality !== "one-to-one") {
      errors.push("an undirected link must be one-to-one or many-to-many");
    }
    if (errors.length) throw new OntologyError("invalid_link_type", `link type "${link.id}" is invalid`, errors);
    const next: LinkType = Object.freeze({ directional: true, displayName: link.id, ...link });
    const prev = this.linkTypes.get(link.id);
    if (prev) {
      if (stable(prev) === stable(next)) return prev;
      throw new OntologyError("version_conflict", `link type "${link.id}" is already registered with a different definition`);
    }
    this.linkTypes.set(link.id, next);
    this.record("linkType", link.id, "1.0.0", undefined, "created", [link.sourceType, link.targetType], [], []);
    return next;
  }

  getLinkType(id: string): LinkType | undefined {
    return this.linkTypes.get(id);
  }

  listLinkTypes(objectType?: string): LinkType[] {
    return [...this.linkTypes.values()].filter((l) => !objectType || l.sourceType === objectType || l.targetType === objectType);
  }

  /**
   * Checks that one more link (source -> target) keeps the cardinality, given the links that already exist.
   * Returns an error string or null. The store calls this before every link write.
   */
  checkLinkCardinality(linkTypeId: string, sourceKey: string | number, targetKey: string | number, existing: Array<{ source: string | number; target: string | number }>): string | null {
    const link = this.linkTypes.get(linkTypeId);
    if (!link) return `link type "${linkTypeId}" is not registered`;
    if (existing.some((e) => e.source === sourceKey && e.target === targetKey)) return null;
    const sourceTaken = existing.some((e) => e.source === sourceKey);
    const targetTaken = existing.some((e) => e.target === targetKey);
    switch (link.cardinality) {
      case "one-to-one":
        if (sourceTaken) return `${link.sourceType} ${sourceKey} already has a ${linkTypeId}`;
        if (targetTaken) return `${link.targetType} ${targetKey} already has a ${linkTypeId}`;
        return null;
      case "one-to-many":
        return targetTaken ? `${link.targetType} ${targetKey} already has a ${linkTypeId}` : null;
      case "many-to-one":
        return sourceTaken ? `${link.sourceType} ${sourceKey} already has a ${linkTypeId}` : null;
      default:
        return null;
    }
  }

  // ---------- Metrics ----------

  /** Registers a governed metric. Each id has exactly one canonical computation; changing it needs a higher version. */
  registerMetric(metric: MetricDefinition): MetricDefinition {
    const errors: string[] = [];
    if (!metric || typeof metric !== "object") throw new OntologyError("invalid_metric", "metric must be an object");
    if (typeof metric.id !== "string" || !ID.test(metric.id)) errors.push(`id "${metric.id}" is not a valid identifier`);
    const version = parseVersion(metric.version);
    if (!version) errors.push(`version "${metric.version}" is not MAJOR.MINOR.PATCH`);
    if (metric.kind === "aggregate") {
      const type = this.normalized.get(metric.objectType);
      if (!type) errors.push(`objectType "${metric.objectType}" is not registered`);
      if (!AGGS.includes(metric.aggregation)) errors.push(`aggregation "${metric.aggregation}" must be one of ${AGGS.join(", ")}`);
      if (metric.aggregation !== "count") {
        if (!metric.property) errors.push(`${metric.aggregation} needs a property`);
        else if (type) {
          const def = type.properties[metric.property];
          if (!def) errors.push(`property "${metric.property}" is not on ${metric.objectType}`);
          else if ((metric.aggregation === "sum" || metric.aggregation === "avg") && !NUMERIC.includes(def.type)) {
            errors.push(`${metric.aggregation} needs a numeric property, "${metric.property}" is ${def.type}`);
          } else if ((metric.aggregation === "min" || metric.aggregation === "max") && !ORDERED.includes(def.type)) {
            errors.push(`${metric.aggregation} needs an ordered property, "${metric.property}" is ${def.type}`);
          }
        }
      }
      for (const f of metric.filters ?? []) {
        if (!OPS.includes(f.op)) errors.push(`filter op "${f.op}" is unknown`);
        if (type && !(f.property in type.properties)) errors.push(`filter property "${f.property}" is not on ${metric.objectType}`);
        if (f.op === "in" && !Array.isArray(f.value)) errors.push(`filter "${f.property} in" needs an array`);
      }
    } else if (metric.kind === "derived") {
      if (!["ratio", "difference", "sum", "product"].includes(metric.op)) errors.push(`op "${metric.op}" is unknown`);
      if (!Array.isArray(metric.inputs) || metric.inputs.length !== 2) errors.push("a derived metric needs exactly two inputs");
      else {
        for (const input of metric.inputs) {
          if (input === metric.id) errors.push("a derived metric cannot use itself");
          else if (!this.metrics.has(input)) errors.push(`input metric "${input}" is not registered`);
        }
      }
    } else {
      errors.push(`kind "${(metric as any).kind}" must be aggregate or derived`);
    }
    if (errors.length) throw new OntologyError("invalid_metric", `metric "${metric.id}" is invalid`, errors);

    const next = Object.freeze({ ...metric, version: vstr(version!) }) as MetricDefinition;
    const prev = this.metrics.get(metric.id);
    if (prev) {
      if (stable(prev) === stable(next)) return prev;
      const pv = parseVersion(prev.version)!;
      if (compareVersions(version!, pv) <= 0) {
        throw new OntologyError("version_conflict", `metric "${metric.id}" already has a canonical definition (${prev.version}); bump the version to change it`);
      }
      this.metrics.set(metric.id, next);
      this.record("metric", metric.id, next.version as string, prev.version as string, bumpKind(pv, version!), [], [], ["computation"]);
      return next;
    }
    this.metrics.set(metric.id, next);
    this.record("metric", metric.id, next.version as string, undefined, "created", [], [], []);
    return next;
  }

  getMetric(id: string): MetricDefinition | undefined {
    return this.metrics.get(id);
  }

  listMetrics(objectType?: string): MetricDefinition[] {
    return [...this.metrics.values()].filter((m) => !objectType || (m.kind === "aggregate" && m.objectType === objectType) ||
      (m.kind === "derived" && m.inputs.some((i) => this.metricObjectTypes(i).includes(objectType))));
  }

  /** Object types a metric reads, following derived inputs. */
  metricObjectTypes(id: string, seen = new Set<string>()): string[] {
    const m = this.metrics.get(id);
    if (!m || seen.has(id)) return [];
    seen.add(id);
    if (m.kind === "aggregate") return [m.objectType];
    return [...new Set(m.inputs.flatMap((i) => this.metricObjectTypes(i, seen)))];
  }

  // ---------- History & persistence ----------

  private record(kind: VersionRecord["kind"], id: string, version: string, previous: string | undefined, change: VersionRecord["change"], added: string[], removed: string[], changed: string[]) {
    const entry: VersionRecord = { kind, id, version, at: this.now().toISOString(), change, added, removed, changed };
    if (previous !== undefined) entry.previous = previous;
    this.history.push(Object.freeze(entry));
  }

  /** Version history, oldest first. Optionally for one definition. */
  versionHistory(id?: string): VersionRecord[] {
    return this.history.filter((h) => !id || h.id === id);
  }

  toJSON(): RegistrySnapshot {
    return {
      format: "infinitum-ontology/registry",
      formatVersion: 1,
      objectTypes: [...this.normalized.values()],
      linkTypes: [...this.linkTypes.values()],
      metrics: [...this.metrics.values()],
      history: [...this.history],
    };
  }

  /** Rebuilds a registry from toJSON() output, re-validating every definition. */
  static fromJSON(snapshot: RegistrySnapshot, options: RegistryOptions = {}): Registry {
    if (!snapshot || snapshot.format !== "infinitum-ontology/registry" || snapshot.formatVersion !== 1) {
      throw new OntologyError("invalid_snapshot", "not an infinitum-ontology/registry v1 snapshot");
    }
    for (const key of ["objectTypes", "linkTypes", "metrics", "history"] as const) {
      const list = (snapshot as any)[key];
      if (!Array.isArray(list) || list.some((x: unknown) => !x || typeof x !== "object" || Array.isArray(x))) {
        throw new OntologyError("invalid_snapshot", `registry snapshot ${key} must be an array of objects`);
      }
    }
    if (snapshot.metrics.some((m) => m.kind !== "aggregate" && !Array.isArray((m as any).inputs))) {
      throw new OntologyError("invalid_snapshot", "registry snapshot derived metrics must list inputs");
    }
    const kinds = ["objectType", "linkType", "metric"];
    const changes = ["created", "major", "minor", "patch", "deprecated"];
    for (const h of snapshot.history) {
      if (!kinds.includes(h.kind) || !changes.includes(h.change) || typeof h.id !== "string" || typeof h.version !== "string" || typeof h.at !== "string" ||
        !["added", "removed", "changed"].every((k) => Array.isArray((h as any)[k]))) {
        throw new OntologyError("invalid_snapshot", "registry snapshot history contains a malformed version record");
      }
    }
    for (const t of snapshot.objectTypes) {
      const d = t.deprecated as unknown;
      if (d !== undefined && (!d || typeof d !== "object" || Array.isArray(d) || typeof (d as Deprecation).reason !== "string" || typeof (d as Deprecation).since !== "string")) {
        throw new OntologyError("invalid_snapshot", `object type "${t.id}" has a malformed deprecation`);
      }
    }
    const registry = new Registry(options);
    for (const t of snapshot.objectTypes) {
      const { deprecated, ...rest } = t;
      registry.registerObjectType(rest as ObjectType);
    }
    for (const l of snapshot.linkTypes) registry.registerLinkType(l);
    // Derived metrics may reference metrics listed later; register in dependency order.
    const pending = [...snapshot.metrics];
    while (pending.length) {
      const index = pending.findIndex((m) => m.kind === "aggregate" || m.inputs.every((i) => registry.metrics.has(i)));
      if (index < 0) throw new OntologyError("invalid_snapshot", "derived metrics have missing or circular inputs");
      registry.registerMetric(pending.splice(index, 1)[0]);
    }
    // Deprecations last: links and metrics that existed before the deprecation must still load.
    for (const t of snapshot.objectTypes) {
      if (t.deprecated) registry.normalized.set(t.id, Object.freeze({ ...registry.normalized.get(t.id)!, deprecated: { ...t.deprecated } }) as NormalizedObjectType);
    }
    registry.history = snapshot.history.map((h) => Object.freeze({ ...h }) as VersionRecord);
    return registry;
  }
}
