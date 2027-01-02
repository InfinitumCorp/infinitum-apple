// Runnable entry for the app ontology: seeds (or restores) it, serves the HTTP/agent surface with
// bearer-token authentication and persists on shutdown.
// Library use: startAppOntologyServer({ tokens, dataDir }). CLI: `node Packages/InfinitumKit/ontology-server.ts`
// with ONTOLOGY_TOKENS (JSON {"<token>": {"id": "...", "roles": ["agent"]}}), optional ONTOLOGY_DATA_DIR,
// ONTOLOGY_PORT (default 8787) and ONTOLOGY_HOST (default 127.0.0.1). Tokens are never logged.
// Runs on Node >= 22.6 (type stripping): erasable TypeScript only.

import { timingSafeEqual, createHash } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { OntologyError } from "./ontology.ts";
import type { Principal } from "./ontology-actions.ts";
import { createOntologyHttpServer, listenOntologyServer } from "./ontology-api.ts";
import { seedAppOntology } from "./ontology-seed.ts";
import type { AppOntology, SeedOptions } from "./ontology-seed.ts";

export interface ServerOptions extends SeedOptions {
  /** Bearer token -> Principal. Requests without a known token get 401. Required. */
  tokens: Record<string, Principal>;
  port?: number;
  host?: string;
  /** Failed-auth throttle per client address (default 20 failures / 60s -> 429). */
  authThrottle?: { maxFailures?: number; windowMs?: number };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time bearer-token check over every configured token (no early exit on match). */
export function bearerResolver(tokens: Record<string, Principal>): (req: IncomingMessage) => Principal | undefined {
  const entries = Object.entries(tokens).map(([t, p]) => [digest(t), p] as const);
  return (req) => {
    const header = req.headers.authorization;
    const m = typeof header === "string" ? /^Bearer\s+(\S+)$/i.exec(header) : null;
    if (!m) throw new OntologyError("unauthenticated", "missing bearer token");
    const given = digest(m[1]);
    let found: Principal | undefined;
    for (const [d, p] of entries) if (timingSafeEqual(d, given) && !found) found = p;
    if (!found) throw new OntologyError("unauthenticated", "invalid bearer token");
    return found;
  };
}

/**
 * Wrap a resolver so repeated authentication failures from one client address are throttled:
 * after `maxFailures` failures inside `windowMs`, that address gets 429 (even with a valid token)
 * until the window passes. Successful auth does not reset the counter, so it cannot be used to
 * launder a guessing run. Tracking is bounded in memory.
 */
export function throttleFailedAuth(
  resolve: (req: IncomingMessage) => Principal | undefined,
  opts: { maxFailures?: number; windowMs?: number; now?: () => number; maxTracked?: number } = {},
): (req: IncomingMessage) => Principal | undefined {
  const maxFailures = opts.maxFailures ?? 20;
  const windowMs = opts.windowMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const maxTracked = opts.maxTracked ?? 10_000;
  const failures = new Map<string, number[]>();
  return (req) => {
    const key = req.socket?.remoteAddress ?? "unknown";
    const t = now();
    const recent = (failures.get(key) ?? []).filter((x) => t - x < windowMs);
    if (recent.length >= maxFailures) {
      failures.set(key, recent);
      throw new OntologyError("rate_limited", "too many failed authentication attempts; retry later");
    }
    try {
      return resolve(req);
    } catch (e) {
      recent.push(t);
      failures.delete(key);
      failures.set(key, recent);
      if (failures.size > maxTracked) failures.delete(failures.keys().next().value as string);
      throw e;
    }
  };
}

export interface RunningOntology {
  ontology: AppOntology;
  server: Server;
  url: string;
  /** Persist (when a dataDir is set) and close the server. */
  close(): Promise<void>;
}

export async function startAppOntologyServer(options: ServerOptions): Promise<RunningOntology> {
  if (!options.tokens || Object.keys(options.tokens).length === 0) {
    throw new OntologyError("invalid_config", "at least one bearer token is required");
  }
  const { tokens, port, host, authThrottle: _t, ...seed } = options;
  // Exposing the surface beyond loopback demands high-entropy-looking tokens (>= 24 chars).
  const loopback = host === undefined || host === "127.0.0.1" || host === "::1" || host === "localhost";
  if (!loopback && Object.keys(tokens).some((t) => t.length < 24)) {
    throw new OntologyError("invalid_config", "bearer tokens must be at least 24 characters when binding a non-loopback host");
  }
  const ontology = seedAppOntology(seed);
  const server = createOntologyHttpServer(ontology.api, { resolvePrincipal: throttleFailedAuth(bearerResolver(tokens), options.authThrottle) });
  // Slow-client (slowloris) hardening: bound header/body time and idle keep-alive.
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  const listening = await listenOntologyServer(server, { port, host });
  let closing: Promise<void> | undefined;
  return {
    ontology,
    server,
    url: listening.url,
    close: () => {
      closing ??= (async () => {
        const done = new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res())));
        server.closeIdleConnections();
        await done;
        if (seed.dataDir) ontology.persist();
      })();
      return closing;
    },
  };
}

export function tokensFromEnv(raw: string | undefined): Record<string, Principal> {
  if (!raw) throw new OntologyError("invalid_config", "ONTOLOGY_TOKENS is required (JSON map of bearer token -> principal)");
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new OntologyError("invalid_config", "ONTOLOGY_TOKENS is not valid JSON"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OntologyError("invalid_config", "ONTOLOGY_TOKENS must be a JSON object");
  }
  for (const [token, p] of Object.entries(parsed as Record<string, unknown>)) {
    const pr = p as Partial<Principal> | null;
    if (!token.trim() || !pr || typeof pr.id !== "string" || !pr.id || !Array.isArray(pr.roles) || !pr.roles.every((r) => typeof r === "string")) {
      throw new OntologyError("invalid_config", "each ONTOLOGY_TOKENS entry needs a non-empty token and a principal with id and roles[]");
    }
  }
  return parsed as Record<string, Principal>;
}

/** Validate ONTOLOGY_PORT: unset -> 8787; otherwise an integer 0-65535 (0 = ephemeral). */
export function portFromEnv(raw: string | undefined): number {
  if (raw === undefined || raw === "") return 8787;
  if (!/^\d{1,5}$/.test(raw.trim()) || Number(raw) > 65535) {
    throw new OntologyError("invalid_config", "ONTOLOGY_PORT must be an integer between 0 and 65535");
  }
  return Number(raw);
}

if (import.meta.main) {
  const running = await startAppOntologyServer({
    tokens: tokensFromEnv(process.env.ONTOLOGY_TOKENS),
    dataDir: process.env.ONTOLOGY_DATA_DIR,
    port: portFromEnv(process.env.ONTOLOGY_PORT),
    host: process.env.ONTOLOGY_HOST,
    appsDir: new URL("../../Apps", import.meta.url).pathname,
  });
  console.log(`ontology listening on ${running.url}`);
  const stop = () => running.close().finally(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
