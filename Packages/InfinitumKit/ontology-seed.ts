// Infinitum Ontology: seed for this product's real domain.
//
// Mirrors the app's local data model (ProductConfig, CumulusSession, AuthRequest and the web
// endpoints / Cumulus ID issuers they reference) as ontology object types, links, governed metrics,
// lineage and governed actions. Product instances are loaded from the real Apps/<name>/Product.json
// files. No session token is ever stored in the ontology: only non-secret session facts.
// Runs directly on Node >= 22.6 (type stripping): erasable TypeScript only.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Registry } from "./ontology.ts";
import { ObjectStore } from "./ontology-store.ts";
import { ActionRegistry, AuditLog, PolicyEngine } from "./ontology-actions.ts";
import type { PolicyRule } from "./ontology-actions.ts";
import { LineageGraph, lineageId } from "./ontology-lineage.ts";
import { QueryEngine } from "./ontology-query.ts";
import { createOntologyApi } from "./ontology-api.ts";

/** The shape of Apps/<name>/Product.json (Swift ProductConfig, Codable). */
export interface ProductJson {
  id: string;
  name: string;
  tagline?: string;
  clientId: string;
  home: string;
  mirrors?: string[];
  issuers?: string[];
  inAppHosts?: string[];
  signIn?: "embedded" | "system";
  analytics?: boolean;
  handoffFragment?: boolean;
  safariExtension?: string;
  signInOptional?: boolean;
  browser?: boolean;
}

export interface SeedOptions {
  /** Product configs to load; defaults to every Apps/<name>/Product.json under `appsDir`. */
  products?: ProductJson[];
  appsDir?: string;
  now?: () => Date;
  /** Audit log JSONL path; in-memory when omitted. */
  auditPath?: string;
  /** Extra policy rules appended after the defaults (deny still wins). */
  rules?: PolicyRule[];
  /**
   * Directory for persistence (store.json, lineage.json, audit.jsonl). When store.json exists the
   * ontology is restored from it instead of re-seeded, so sessions and edits survive restarts;
   * call persist() to write it. The audit log is appended per entry when this is set.
   */
  dataDir?: string;
}

/** Read every Apps/<name>/Product.json in a stable (sorted) order. */
export function loadProductConfigs(appsDir: string): ProductJson[] {
  if (!existsSync(appsDir)) return [];
  const out: ProductJson[] = [];
  for (const name of readdirSync(appsDir).sort()) {
    const file = join(appsDir, name, "Product.json");
    if (!existsSync(file)) continue;
    out.push(JSON.parse(readFileSync(file, "utf8")) as ProductJson);
  }
  return out;
}

const hostOf = (url: string): string => new URL(url).host;

/** Register the app-domain object types, links and governed metrics. */
export function registerAppDomain(r: Registry): void {
  r.registerObjectType({
    id: "product", primaryKey: "productId", version: "1.0.0", tags: ["app"],
    description: "An Infinitum product app (Swift ProductConfig).",
    properties: {
      productId: { type: "string", description: "ProductConfig.id" },
      name: { type: "string", required: true },
      tagline: { type: "string" },
      clientId: { type: "string", required: true, description: "Cumulus ID client id" },
      signIn: { type: "enum", values: ["embedded", "system"], required: true },
      analytics: { type: "boolean", required: true },
      handoffFragment: { type: "boolean", required: true },
      signInOptional: { type: "boolean" },
      browser: { type: "boolean" },
      safariExtension: { type: "string" },
    },
  });
  r.registerObjectType({
    id: "endpoint", primaryKey: "endpointId", version: "1.0.0", tags: ["app"],
    description: "A web host a product loads: its home, a mirror, or an extra in-app host.",
    properties: {
      endpointId: { type: "string" },
      productId: { type: "string", required: true },
      host: { type: "string", required: true },
      url: { type: "string" },
      role: { type: "enum", values: ["home", "mirror", "inApp"], required: true },
    },
  });
  r.registerObjectType({
    id: "issuer", primaryKey: "host", version: "1.0.0", tags: ["app", "identity"],
    description: "A Cumulus ID issuer (primary or mirror).",
    properties: { host: { type: "string" }, url: { type: "string", required: true } },
  });
  r.registerObjectType({
    id: "appSession", primaryKey: "sessionId", version: "1.0.0", tags: ["identity"],
    description: "A signed-in Cumulus ID session (CumulusSession). The bearer token is never stored here.",
    properties: {
      sessionId: { type: "string" },
      productId: { type: "string", required: true },
      issuerHost: { type: "string", required: true },
      status: { type: "enum", values: ["active", "signedOut"], required: true },
      signedInAt: { type: "timestamp" },
      until: { type: "timestamp", required: true },
      displayName: { type: "string", tags: ["pii"] },
      profileJSON: { type: "json", tags: ["pii"] },
      tokenFingerprint: { type: "string", tags: ["secret"], description: "Optional short hash, never the token." },
    },
  });

  r.registerLinkType({ id: "endpointOf", sourceType: "endpoint", targetType: "product", cardinality: "many-to-one", inverseName: "endpoints" });
  r.registerLinkType({ id: "trustsIssuer", sourceType: "product", targetType: "issuer", cardinality: "many-to-many", inverseName: "trustedBy" });
  r.registerLinkType({ id: "sessionFor", sourceType: "appSession", targetType: "product", cardinality: "many-to-one", inverseName: "sessions" });
  r.registerLinkType({ id: "issuedBy", sourceType: "appSession", targetType: "issuer", cardinality: "many-to-one", inverseName: "issued" });

  r.registerMetric({ id: "productCount", kind: "aggregate", objectType: "product", aggregation: "count", version: "1.0.0" });
  r.registerMetric({ id: "analyticsProducts", kind: "aggregate", objectType: "product", aggregation: "count", filters: [{ property: "analytics", op: "eq", value: true }], version: "1.0.0", description: "Products that send Amplitude page views." });
  r.registerMetric({ id: "analyticsShare", kind: "derived", op: "ratio", inputs: ["analyticsProducts", "productCount"], version: "1.0.0" });
  r.registerMetric({ id: "endpointCount", kind: "aggregate", objectType: "endpoint", aggregation: "count", version: "1.0.0" });
  r.registerMetric({ id: "mirrorCount", kind: "aggregate", objectType: "endpoint", aggregation: "count", filters: [{ property: "role", op: "eq", value: "mirror" }], version: "1.0.0", description: "Mirrors reachable when a home host is blocked." });
  r.registerMetric({ id: "mirrorsPerProduct", kind: "derived", op: "ratio", inputs: ["mirrorCount", "productCount"], version: "1.0.0" });
  r.registerMetric({ id: "activeSessions", kind: "aggregate", objectType: "appSession", aggregation: "count", filters: [{ property: "status", op: "eq", value: "active" }], version: "1.0.0" });
}

/** Default governance: admins everything; the app and agents read, with identity columns hidden. */
export function defaultRules(): PolicyRule[] {
  return [
    { id: "adminAll", effect: "allow", roles: ["admin"], operations: ["*"] },
    { id: "appReadAll", effect: "allow", roles: ["app", "agent"], operations: ["read"], hideTags: ["secret"] },
    { id: "agentNoPii", effect: "allow", roles: ["agent"], operations: ["read"], objectTypes: ["appSession"], hideTags: ["pii", "secret"] },
    { id: "appSessionActions", effect: "allow", roles: ["app"], operations: ["action:signInSession", "action:signOutSession"], objectTypes: ["appSession"] },
    { id: "agentDisableAnalytics", effect: "allow", roles: ["agent"], operations: ["action:disableProductAnalytics"], objectTypes: ["product"] },
  ];
}

export interface AppOntology {
  registry: Registry;
  store: ObjectStore;
  policies: PolicyEngine;
  audit: AuditLog;
  actions: ActionRegistry;
  lineage: LineageGraph;
  query: QueryEngine;
  api: ReturnType<typeof createOntologyApi>;
  /** Link every appSession to its product and issuer from its properties. Returns links created. */
  syncSessionLinks(): number;
  /** Write store.json and lineage.json under dataDir (atomic). Throws if no dataDir was given. */
  persist(): void;
  /** True when this ontology was restored from dataDir rather than freshly seeded. */
  restored: boolean;
}

/** Build the complete app ontology: types, instances, lineage, actions, policies, query and API. */
export function seedAppOntology(options: SeedOptions = {}): AppOntology {
  const now = options.now;
  const storePath = options.dataDir ? join(options.dataDir, "store.json") : undefined;
  const lineagePath = options.dataDir ? join(options.dataDir, "lineage.json") : undefined;
  const restored = !!storePath && existsSync(storePath);
  let store: ObjectStore;
  let registry: Registry;
  if (restored) {
    store = ObjectStore.load(storePath!, now ? { now } : {});
    registry = store.registry;
  } else {
    registry = new Registry(now ? { now } : {});
    registerAppDomain(registry);
    store = new ObjectStore(registry, now ? { now } : {});
  }

  const products = restored ? [] : options.products ?? loadProductConfigs(options.appsDir ?? join(import.meta.dirname, "..", "..", "Apps"));
  for (const p of products) {
    const optional: Record<string, unknown> = {};
    for (const k of ["tagline", "signInOptional", "browser", "safariExtension"] as const) if (p[k] !== undefined) optional[k] = p[k];
    store.put("product", {
      productId: p.id, name: p.name, clientId: p.clientId,
      signIn: p.signIn ?? "embedded", analytics: p.analytics ?? false, handoffFragment: p.handoffFragment ?? false,
      ...optional,
    });
  }
  const addEndpoint = (p: ProductJson, role: "home" | "mirror" | "inApp", url: string, i: number) => {
    const host = role === "inApp" ? url : hostOf(url);
    const endpointId = `${p.id}:${role}:${i}`;
    store.put("endpoint", { endpointId, productId: p.id, host, ...(role === "inApp" ? {} : { url }), role });
    store.link("endpointOf", endpointId, p.id);
  };
  for (const p of products) {
    addEndpoint(p, "home", p.home, 0);
    (p.mirrors ?? []).forEach((u, i) => addEndpoint(p, "mirror", u, i));
    (p.inAppHosts ?? []).forEach((h, i) => addEndpoint(p, "inApp", h, i));
    for (const u of p.issuers ?? []) {
      const host = hostOf(u);
      if (!store.get("issuer", host)) store.put("issuer", { host, url: u });
      store.link("trustsIssuer", p.id, host);
    }
  }

  const policies = new PolicyEngine(registry, [...defaultRules(), ...(options.rules ?? [])]);
  const auditPath = options.auditPath ?? (options.dataDir ? join(options.dataDir, "audit.jsonl") : undefined);
  const audit = new AuditLog({ ...(now ? { now } : {}), ...(auditPath ? { path: auditPath } : {}) });
  const actions = new ActionRegistry(store, policies, audit);
  actions.register({
    id: "signInSession", objectType: "appSession", kind: "create",
    description: "Record a Cumulus ID sign-in for a product (no token is stored).",
    parameters: {
      sessionId: { type: "string", required: true },
      productId: { type: "string", required: true },
      issuerHost: { type: "string", required: true },
      until: { type: "timestamp", required: true },
      displayName: { type: "string", tags: ["pii"] },
    },
    edits: {
      sessionId: { param: "sessionId" }, productId: { param: "productId" }, issuerHost: { param: "issuerHost" },
      until: { param: "until" }, displayName: { param: "displayName" }, status: { value: "active" },
    },
    agentCallable: false,
  });
  actions.register({
    id: "signOutSession", objectType: "appSession", kind: "modify",
    description: "Mark a session signed out (mirrors AppModel.signOut).",
    parameters: {},
    edits: { status: { value: "signedOut" } },
    preconditions: [{ property: "status", op: "eq", value: "active" }],
    agentCallable: false,
  });
  actions.register({
    id: "disableProductAnalytics", objectType: "product", kind: "modify",
    description: "Turn Amplitude page-view analytics off for a product. There is deliberately no enable action: excluded products (VEIL, internal, defense) must stay off.",
    parameters: {},
    edits: { analytics: { value: false } },
    preconditions: [{ property: "analytics", op: "eq", value: true }],
  });

  const lineageRestored = restored && !!lineagePath && existsSync(lineagePath);
  const lineage = lineageRestored ? LineageGraph.load(lineagePath!, { registry, ...(now ? { now } : {}) }) : new LineageGraph({ registry, ...(now ? { now } : {}) });
  if (!lineageRestored) buildLineage();
  function buildLineage() {
  lineage.syncFromRegistry();
  const src = (n: string, description: string) => lineage.addNode(lineageId.of("source", n), { description });
  const tf = (n: string, description: string) => lineage.addNode(lineageId.of("transform", n), { description });
  const consumer = (n: string, description: string) => lineage.addNode(lineageId.of("consumer", n), { description });
  src("Product.json", "Apps/<name>/Product.json, decoded into ProductConfig");
  src("cumulus-id-token", "POST api/id/token response from the Cumulus ID issuer");
  tf("ProductConfig.decode", "Codable decoding of Product.json");
  tf("CumulusID.parseToken", "Token response -> CumulusSession (token, profileJSON, until)");
  consumer("AppModel", "AppModel.swift: sign-in, sign-out and web view routing");
  consumer("ProductAnalytics", "ProductAnalytics.swift: Amplitude only when product.analytics");
  consumer("Handoff", "Handoff.swift: web handoff of the session");
  consumer("SessionStore", "SessionStore.swift: Keychain session storage");
  lineage.addNode(lineageId.of("agent", "architect"), { description: "Architect agent reading the ontology" });
  const T = (k: Parameters<typeof lineageId.of>[0], n: string) => lineageId.of(k, n);
  lineage.addEdge(T("source", "Product.json"), T("transform", "ProductConfig.decode"), "feeds");
  lineage.addEdge(T("transform", "ProductConfig.decode"), lineageId.object("product"), "feeds", { transform: "decode" });
  lineage.addEdge(T("transform", "ProductConfig.decode"), lineageId.object("endpoint"), "feeds", { transform: "home + mirrors + inAppHosts" });
  lineage.addEdge(T("transform", "ProductConfig.decode"), lineageId.object("issuer"), "feeds", { transform: "issuers" });
  lineage.addEdge(T("source", "cumulus-id-token"), T("transform", "CumulusID.parseToken"), "feeds");
  lineage.addEdge(T("transform", "CumulusID.parseToken"), lineageId.object("appSession"), "feeds", { transform: "drop token, keep profile and expiry" });
  lineage.addEdge(lineageId.field("product", "analytics"), T("consumer", "ProductAnalytics"), "reads");
  lineage.addEdge(lineageId.object("product"), T("consumer", "AppModel"), "reads");
  lineage.addEdge(lineageId.object("endpoint"), T("consumer", "AppModel"), "reads");
  lineage.addEdge(lineageId.object("appSession"), T("consumer", "Handoff"), "reads");
  lineage.addEdge(lineageId.object("appSession"), T("consumer", "SessionStore"), "reads");
  lineage.addEdge(T("consumer", "AppModel"), lineageId.object("appSession"), "writes");
  for (const m of registry.listMetrics()) lineage.addEdge(lineageId.metric(m.id), T("agent", "architect"), "reads");
  }

  const query = new QueryEngine(store, { policies });
  const api = createOntologyApi({ query, actions, lineage });

  const syncSessionLinks = (): number => {
    let made = 0;
    for (const s of store.list("appSession")) {
      const p = s.properties as { productId: string; issuerHost: string };
      if (store.get("product", p.productId) && !store.linksOfObject("appSession", s.key).some((l) => l.linkType === "sessionFor")) {
        store.link("sessionFor", s.key, p.productId); made++;
      }
      if (store.get("issuer", p.issuerHost) && !store.linksOfObject("appSession", s.key).some((l) => l.linkType === "issuedBy")) {
        store.link("issuedBy", s.key, p.issuerHost); made++;
      }
    }
    return made;
  };

  const persist = (): void => {
    if (!storePath || !lineagePath) throw new Error("persist() needs the dataDir option");
    store.save(storePath);
    lineage.save(lineagePath);
  };

  return { registry, store, policies, audit, actions, lineage, query, api, syncSessionLinks, persist, restored };
}
