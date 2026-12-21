// Infinitum Ontology: the object and link store.
//
// Holds ontology object instances and links between them. Every write is validated against the
// Registry (types, required fields, deprecation, link source/target types and cardinality).
// Persistence is a single JSON file written atomically (temp file + rename), re-validated on load.
// Runs directly on Node >= 22.6 (type stripping): erasable TypeScript only.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { OntologyError, Registry } from "./ontology.ts";
import type { RegistrySnapshot } from "./ontology.ts";

export type Key = string | number;

export interface StoredObject {
  type: string;
  key: Key;
  version: number;
  createdAt: string;
  updatedAt: string;
  properties: Record<string, unknown>;
}

export interface StoredLink {
  linkType: string;
  source: Key;
  target: Key;
  createdAt: string;
  properties?: Record<string, unknown>;
}

export interface StoreSnapshot {
  format: "infinitum-ontology/store";
  formatVersion: 1;
  registry: RegistrySnapshot;
  objects: StoredObject[];
  links: StoredLink[];
}

export interface StoreOptions {
  now?: () => Date;
}

const keyId = (type: string, key: Key) => `${type}\u0000${typeof key}\u0000${key}`;
const linkId = (l: { linkType: string; source: Key; target: Key }) => `${l.linkType}\u0000${typeof l.source}:${l.source}\u0000${typeof l.target}:${l.target}`;

function clone<T>(v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v));
}

function freezeObject(o: StoredObject): StoredObject {
  return Object.freeze({ ...o, properties: Object.freeze(clone(o.properties)) }) as StoredObject;
}

export class ObjectStore {
  readonly registry: Registry;
  private objects = new Map<string, StoredObject>();
  private links = new Map<string, StoredLink>();
  private now: () => Date;
  private rev = 0;

  /** Increases on every successful write (put/patch/delete/link/unlink); query indexes use it to know when to rebuild. */
  get revision(): number {
    return this.rev;
  }

  constructor(registry: Registry, options: StoreOptions = {}) {
    this.registry = registry;
    this.now = options.now ?? (() => new Date());
  }

  // ---------- Objects ----------

  /** Creates or fully replaces an object. Returns the stored (frozen) copy. */
  put(typeId: string, properties: Record<string, unknown>, options: { expectedVersion?: number } = {}): StoredObject {
    this.registry.assertValidObject(typeId, properties);
    const key = this.registry.primaryKeyOf(typeId, properties);
    const id = keyId(typeId, key);
    const prev = this.objects.get(id);
    if (options.expectedVersion !== undefined && (prev?.version ?? 0) !== options.expectedVersion) {
      throw new OntologyError("conflict", `${typeId} ${key} is at version ${prev?.version ?? 0}, not ${options.expectedVersion}`);
    }
    const at = this.now().toISOString();
    const next = freezeObject({
      type: typeId,
      key,
      version: (prev?.version ?? 0) + 1,
      createdAt: prev?.createdAt ?? at,
      updatedAt: at,
      properties,
    });
    this.objects.set(id, next);
    this.rev++;
    return next;
  }

  /** Changes some properties of an existing object; null clears a nullable/optional property. */
  patch(typeId: string, key: Key, changes: Record<string, unknown>, options: { expectedVersion?: number } = {}): StoredObject {
    const prev = this.requireObject(typeId, key);
    const type = this.registry.describeObjectType(typeId)!;
    if (type.primaryKey in changes && changes[type.primaryKey] !== key) {
      throw new OntologyError("invalid_object", `the primary key "${type.primaryKey}" of ${typeId} cannot change`);
    }
    this.registry.assertValidObject(typeId, changes, { partial: true });
    const merged: Record<string, unknown> = { ...clone(prev.properties) };
    for (const [k, v] of Object.entries(changes)) {
      if (v === null && !type.properties[k]?.required) delete merged[k];
      else merged[k] = v;
    }
    return this.put(typeId, merged, options);
  }

  get(typeId: string, key: Key): StoredObject | undefined {
    return this.objects.get(keyId(typeId, key));
  }

  /** All objects of a type (or of every type), in insertion order. */
  list(typeId?: string): StoredObject[] {
    return [...this.objects.values()].filter((o) => !typeId || o.type === typeId);
  }

  count(typeId?: string): number {
    return typeId ? this.list(typeId).length : this.objects.size;
  }

  /**
   * Deletes an object. Refuses while links point at it unless cascade is set, in which case
   * those links are removed too. Returns the removed links.
   */
  delete(typeId: string, key: Key, options: { cascade?: boolean } = {}): StoredLink[] {
    this.requireObject(typeId, key);
    const attached = this.linksOfObject(typeId, key);
    if (attached.length && !options.cascade) {
      throw new OntologyError("has_links", `${typeId} ${key} still has ${attached.length} link(s)`, attached.map((l) => `${l.linkType} ${l.source} -> ${l.target}`));
    }
    for (const l of attached) this.links.delete(linkId(l));
    this.objects.delete(keyId(typeId, key));
    this.rev++;
    return attached;
  }

  // ---------- Links ----------

  /** Adds a link; both ends must exist and the link type's cardinality must hold. Idempotent. */
  link(linkTypeId: string, source: Key, target: Key, properties?: Record<string, unknown>): StoredLink {
    const type = this.registry.getLinkType(linkTypeId);
    if (!type) throw new OntologyError("unknown_link_type", `link type "${linkTypeId}" is not registered`);
    for (const t of [type.sourceType, type.targetType]) {
      if (this.registry.describeObjectType(t)?.deprecated) throw new OntologyError("deprecated", `object type "${t}" is deprecated`);
    }
    if (!this.get(type.sourceType, source)) throw new OntologyError("not_found", `${type.sourceType} ${source} does not exist`);
    if (!this.get(type.targetType, target)) throw new OntologyError("not_found", `${type.targetType} ${target} does not exist`);
    let s = source;
    let t = target;
    // Undirected links between the same type are stored once, in a canonical order.
    if (type.directional === false && type.sourceType === type.targetType && String(t) < String(s)) [s, t] = [t, s];
    const existing = this.links.get(linkId({ linkType: linkTypeId, source: s, target: t }));
    if (existing) return existing;
    const problem = this.registry.checkLinkCardinality(linkTypeId, s, t, this.linksOfType(linkTypeId));
    if (problem) throw new OntologyError("cardinality", problem);
    if (properties !== undefined && (typeof properties !== "object" || properties === null || Array.isArray(properties))) {
      throw new OntologyError("invalid_link", "link properties must be a plain object");
    }
    const stored: StoredLink = Object.freeze({
      linkType: linkTypeId,
      source: s,
      target: t,
      createdAt: this.now().toISOString(),
      ...(properties ? { properties: Object.freeze(clone(properties)) } : {}),
    }) as StoredLink;
    this.links.set(linkId(stored), stored);
    this.rev++;
    return stored;
  }

  unlink(linkTypeId: string, source: Key, target: Key): boolean {
    const type = this.registry.getLinkType(linkTypeId);
    let s = source;
    let t = target;
    if (type && type.directional === false && type.sourceType === type.targetType && String(t) < String(s)) [s, t] = [t, s];
    const removed = this.links.delete(linkId({ linkType: linkTypeId, source: s, target: t }));
    if (removed) this.rev++;
    return removed;
  }

  linksOfType(linkTypeId: string): StoredLink[] {
    return [...this.links.values()].filter((l) => l.linkType === linkTypeId);
  }

  /** Every link touching this object, as source or target. */
  linksOfObject(typeId: string, key: Key): StoredLink[] {
    return [...this.links.values()].filter((l) => {
      const lt = this.registry.getLinkType(l.linkType);
      if (!lt) return false;
      return (lt.sourceType === typeId && l.source === key) || (lt.targetType === typeId && l.target === key);
    });
  }

  allLinks(): StoredLink[] {
    return [...this.links.values()];
  }

  // ---------- Persistence ----------

  toJSON(): StoreSnapshot {
    return {
      format: "infinitum-ontology/store",
      formatVersion: 1,
      registry: this.registry.toJSON(),
      objects: this.list().map((o) => clone(o)),
      links: this.allLinks().map((l) => clone(l)),
    };
  }

  /** Rebuilds a store from toJSON() output; every object and link is re-validated. */
  static fromJSON(snapshot: StoreSnapshot, options: StoreOptions = {}): ObjectStore {
    if (!snapshot || snapshot.format !== "infinitum-ontology/store" || snapshot.formatVersion !== 1) {
      throw new OntologyError("invalid_snapshot", "not an infinitum-ontology/store v1 snapshot");
    }
    for (const key of ["objects", "links"] as const) {
      const list = (snapshot as any)[key];
      if (list !== undefined && (!Array.isArray(list) || list.some((x: unknown) => !x || typeof x !== "object" || Array.isArray(x)))) {
        throw new OntologyError("invalid_snapshot", `store snapshot ${key} must be an array of objects`);
      }
    }
    if ((snapshot.objects ?? []).some((o) => !o.properties || typeof o.properties !== "object" || Array.isArray(o.properties))) {
      throw new OntologyError("invalid_snapshot", "store snapshot objects must have a properties object");
    }
    const registry = Registry.fromJSON(snapshot.registry, { now: options.now });
    const store = new ObjectStore(registry, options);
    const problems: string[] = [];
    for (const o of snapshot.objects ?? []) {
      const errors = registry.describeObjectType(o.type) ? registry.validateObject(o.type, o.properties) : [`unknown object type "${o.type}"`];
      if (!errors.length && registry.primaryKeyOf(o.type, o.properties) !== o.key) errors.push("key does not match the primary key");
      if (errors.length) {
        problems.push(`${o.type} ${o.key}: ${errors.join(", ")}`);
        continue;
      }
      // Loaded as-is (deprecated types keep their existing objects; only new writes are refused).
      store.objects.set(keyId(o.type, o.key), freezeObject(o));
    }
    for (const l of snapshot.links ?? []) {
      const lt = registry.getLinkType(l.linkType);
      if (!lt) problems.push(`link ${l.linkType}: unknown link type`);
      else if (!store.get(lt.sourceType, l.source) || !store.get(lt.targetType, l.target)) problems.push(`link ${l.linkType} ${l.source} -> ${l.target}: missing end`);
      else {
        const card = registry.checkLinkCardinality(l.linkType, l.source, l.target, store.linksOfType(l.linkType));
        if (card) problems.push(`link ${l.linkType} ${l.source} -> ${l.target}: ${card}`);
        else store.links.set(linkId(l), Object.freeze(clone(l)) as StoredLink);
      }
    }
    if (problems.length) throw new OntologyError("invalid_snapshot", "store snapshot failed validation", problems);
    return store;
  }

  /** Writes the store to `path` atomically (temp file then rename), creating the directory. */
  save(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.toJSON(), null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, path);
  }

  /** Loads a store saved with save(). A missing file gives an empty store over `registry` when one is given. */
  static load(path: string, options: StoreOptions & { registry?: Registry } = {}): ObjectStore {
    if (!existsSync(path)) {
      if (options.registry) return new ObjectStore(options.registry, options);
      throw new OntologyError("not_found", `no ontology store at ${path}`);
    }
    let parsed: StoreSnapshot;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      throw new OntologyError("invalid_snapshot", `ontology store at ${path} is not valid JSON`);
    }
    return ObjectStore.fromJSON(parsed, options);
  }

  private requireObject(typeId: string, key: Key): StoredObject {
    const o = this.get(typeId, key);
    if (!o) throw new OntologyError("not_found", `${typeId} ${key} does not exist`);
    return o;
  }
}
