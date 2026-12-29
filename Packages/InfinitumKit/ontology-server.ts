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
  const { tokens, port, host, ...seed } = options;
  const ontology = seedAppOntology(seed);
  const server = createOntologyHttpServer(ontology.api, { resolvePrincipal: bearerResolver(tokens) });
  const listening = await listenOntologyServer(server, { port, host });
  let closing: Promise<void> | undefined;
  return {
    ontology,
    server,
    url: listening.url,
    close: () => {
      closing ??= (async () => {
        await new Promise<void>((res, rej) => server.close((e) => (e ? rej(e) : res())));
        if (seed.dataDir) ontology.persist();
      })();
      return closing;
    },
  };
}

function tokensFromEnv(raw: string | undefined): Record<string, Principal> {
  if (!raw) throw new Error("ONTOLOGY_TOKENS is required (JSON map of bearer token -> principal)");
  const parsed = JSON.parse(raw) as Record<string, Principal>;
  return parsed;
}

if (import.meta.main) {
  const running = await startAppOntologyServer({
    tokens: tokensFromEnv(process.env.ONTOLOGY_TOKENS),
    dataDir: process.env.ONTOLOGY_DATA_DIR,
    port: Number(process.env.ONTOLOGY_PORT ?? 8787),
    host: process.env.ONTOLOGY_HOST,
    appsDir: new URL("../../Apps", import.meta.url).pathname,
  });
  console.log(`ontology listening on ${running.url}`);
  const stop = () => running.close().finally(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
