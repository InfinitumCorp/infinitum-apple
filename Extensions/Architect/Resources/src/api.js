// :\ARCHITECT\ API client for the extension. No keys live here: people sign in with
// Cumulus ID (cid.js) and every call carries that session as its Bearer. If rchtch.app is
// also behind Cloudflare Access, the browser's sign-in cookie there is reused.

import { validToken } from "./cid.js";

export const DEFAULT_BASE = "https://rchtch.app";
export const AUTONOMY = ["rehearsal", "accompaniment", "autopilot"];
export const REVIEW = ["agent_decides", "request_review", "always_proceed"];
export const FINAL = new Set(["succeeded", "failed", "rehearsed", "handed_off"]);
const MAX_GOAL = 8000;

const MAX_ID = 200;
const MAX_NOTE = 2000;

// How long a call may take before it is given up, so a stalled server can't leave the panel
// busy for good. Actions get longer than reads.
export const READ_TIMEOUT_MS = 20_000;
export const WRITE_TIMEOUT_MS = 60_000;

/**
 * True when id can name one run or approval in a request path. "." and ".." are not names: they
 * survive encoding, and fetch resolves them, so the request would reach a different address.
 */
export function usableId(id) {
  if (typeof id === "number") return Number.isSafeInteger(id) && id >= 0;
  return typeof id === "string" && Boolean(id.trim()) && id.length <= MAX_ID && id !== "." && id !== "..";
}

/**
 * A run or approval id as one encoded path segment. A missing, empty, non-string/number or
 * overlong id (a misbehaving server, a tampered list) is refused instead of calling /undefined.
 */
export function pathId(id) {
  if (!usableId(id)) throw new ApiError("http", "This item has no usable id; refresh and try again.");
  return encodeURIComponent(id);
}

/** An approval note: trimmed, capped, and left out entirely when empty or not text. */
export const noteText = (note) => (typeof note === "string" && note.trim() ? note.trim().slice(0, MAX_NOTE) : undefined);

/** Thrown for every failed call; `kind` tells the UI what to offer. */
export class ApiError extends Error {
  /** @param {"signin"|"token"|"server"|"network"|"http"} kind */
  constructor(kind, message, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

/**
 * Turn a fetch Response into data or an ApiError.
 * Cloudflare Access answers an unsigned request with a redirect to its login page;
 * with redirect:"manual" that arrives as an opaque redirect (status 0).
 */
export async function readResponse(res) {
  if (res.type === "opaqueredirect" || res.status === 0 || (res.status >= 300 && res.status < 400)) {
    throw new ApiError("signin", "Sign in to :\\ARCHITECT\\ at rchtch.app first.");
  }
  const type = res.headers.get("content-type") || "";
  if (!type.includes("application/json")) {
    // An Access login or block page served in place of the API.
    if (res.status === 200 || res.status === 401 || res.status === 403) {
      throw new ApiError("signin", "Sign in to :\\ARCHITECT\\ at rchtch.app first.", res.status);
    }
    throw new ApiError("http", `Unexpected response (${res.status}).`, res.status);
  }
  const data = await res.json().catch(() => null);
  if (res.ok) {
    // A garbled or cut-off body is not a success: it would read as an empty list or a done action.
    if (data && typeof data === "object") return data;
    throw new ApiError("http", "rchtch.app sent an answer that couldn't be read. Refresh before trying again.", res.status);
  }
  const message = typeof data?.error === "string" ? data.error : `Request failed (${res.status}).`;
  if (res.status === 401) throw new ApiError("token", "Sign in with Cumulus ID.", 401);
  if (res.status === 503) throw new ApiError("server", message, 503);
  throw new ApiError("http", message, res.status);
}

/**
 * A start URL must be a well-formed http(s) URL with a host and no embedded user name or
 * password (those would be forwarded to the run). Malformed input becomes an ApiError,
 * never a raw TypeError.
 */
export function parseStartUrl(url) {
  if (!/^https?:\/\//i.test(url)) throw new ApiError("http", "The start URL must begin with http:// or https://.");
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new ApiError("http", "The start URL is not a valid web address.");
  }
  if (!parsed.hostname) throw new ApiError("http", "The start URL is not a valid web address.");
  if (parsed.username || parsed.password) {
    throw new ApiError("http", "Remove the user name or password from the start URL.");
  }
  return parsed;
}

/** Clamp a list size to a whole number between 1 and 100 (default 20). */
export function listLimit(limit) {
  const n = Math.trunc(Number(limit));
  if (!Number.isFinite(n) || n < 1) return 20;
  return Math.min(n, 100);
}

/** Validate and shape the body for POST /v1/runs. */
export function runRequest({ goal, autonomy, startUrl, review, sameSite } = {}) {
  const g = String(goal ?? "").trim();
  if (!g) throw new ApiError("http", "Write a goal first.");
  const body = {
    goal: g.slice(0, MAX_GOAL),
    autonomy: AUTONOMY.includes(autonomy) ? autonomy : "accompaniment",
  };
  const url = String(startUrl ?? "").trim();
  if (url) {
    const parsed = parseStartUrl(url);
    body.startUrl = url;
    // "Stay on this site": the run may only reach the start URL's host (and its subdomains).
    if (sameSite) body.hosts = { allow: [parsed.hostname] };
  } else if (sameSite) {
    throw new ApiError("http", "Add a start URL to keep the run on one site.");
  }
  if (REVIEW.includes(review)) body.review = review;
  return body;
}

/**
 * The page address a context-menu draft may carry: a plain http(s) URL with no user name or
 * password, without its #fragment. Anything else (file:, chrome:, javascript:, data:, a URL with
 * credentials or junk) becomes "", so a draft never pre-fills a start URL the run should not use
 * or leaks a password into the goal text.
 */
export function draftUrl(pageUrl) {
  const url = String(pageUrl ?? "").trim();
  if (!url || url.length > 2048) return "";
  try {
    const parsed = parseStartUrl(url);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return "";
  }
}

/** Goal text for the context-menu actions. */
export function draftFrom({ selection, pageUrl, pageTitle } = {}) {
  const url = draftUrl(pageUrl);
  const title = String(pageTitle ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const text = String(selection ?? "").trim();
  if (text) {
    const source = url ? `\n\n(Selected on ${title ? `"${title}" ` : ""}${url})` : "";
    return { goal: text.slice(0, MAX_GOAL - source.length) + source, startUrl: url };
  }
  return { goal: title ? `Work on this page: "${title}".` : "Work on this page.", startUrl: url };
}

/** The error for a call that timed out. An action may still have reached the server. */
const tooSlow = (method) =>
  new ApiError(
    "network",
    method === "GET"
      ? "rchtch.app took too long to answer. Please try again."
      : "rchtch.app took too long to answer. It may still have gone through: refresh before trying again.",
  );

/** A small client; `fetchImpl` and `timeoutMs` are injectable for tests. */
export function createClient({ base = DEFAULT_BASE, token = "", fetchImpl = globalThis.fetch, timeoutMs } = {}) {
  const root = base.replace(/\/+$/, "");
  const call = async (path, { method = "GET", body } = {}) => {
    const signal = AbortSignal.timeout(timeoutMs ?? (method === "GET" ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS));
    let res;
    try {
      res = await fetchImpl(root + path, {
        method,
        credentials: "include",
        redirect: "manual",
        cache: "no-store",
        signal,
        headers: {
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(validToken(token) ? { authorization: `Bearer ${token}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      if (signal.aborted) throw tooSlow(method);
      throw new ApiError("network", "Cannot reach rchtch.app. Check your connection.");
    }
    const data = await readResponse(res).catch((error) => {
      throw signal.aborted ? tooSlow(method) : error;
    });
    // A body cut off by the time limit reads as empty: that is not a success.
    if (signal.aborted) throw tooSlow(method);
    return data;
  };
  return {
    health: () => call("/healthz"),
    runs: (limit = 20) => call(`/v1/runs?limit=${listLimit(limit)}`),
    run: async (id) => call(`/v1/runs/${pathId(id)}`),
    start: (draft) => call("/v1/runs", { method: "POST", body: runRequest(draft) }),
    perform: async (id) => call(`/v1/runs/${pathId(id)}/perform`, { method: "POST", body: { by: "chrome-extension" } }),
    comment: (id, text, target = "score") => {
      const t = String(text ?? "").trim();
      if (!t) throw new ApiError("http", "Write a comment first.");
      return call(`/v1/runs/${pathId(id)}/comments`, { method: "POST", body: { target, text: t.slice(0, 4000), by: "chrome-extension" } });
    },
    cancel: async (id) => call(`/v1/runs/${pathId(id)}/cancel`, { method: "POST", body: {} }),
    approvals: () => call("/v1/approvals"),
    decide: async (id, approved, note) =>
      call(`/v1/approvals/${pathId(id)}`, { method: "POST", body: { approved: approved === true, note: noteText(note), by: "chrome-extension" } }),
  };
}

/** One-line description of a run for lists. */
export function planWaiting(run) {
  return run?.status === "composed" && Boolean(run.planReview?.required) && !run.planReview?.approvedAt;
}

export function runLabel(run) {
  const pick = (v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
  const goal = pick(run?.score?.goal) || pick(run?.score?.summary) || "(no goal)";
  return goal.length > 90 ? goal.slice(0, 89) + "…" : goal;
}
