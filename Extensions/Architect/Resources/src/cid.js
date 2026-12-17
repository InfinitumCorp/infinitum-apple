// Cumulus ID for the extension. People sign in with Cumulus ID (id.cumuluscloud.app), never with a
// pasted token: chrome.identity opens the Cumulus ID page (OAuth 2.0 code + PKCE S256), which comes
// back to https://<extension-id>.chromiumapp.org/cid with a one-time code, traded here for a session.
// The session (token, profile, expiry) stays in chrome.storage.local in this profile.

export const CID_ISSUER = "https://id.cumuluscloud.app";
// The issuers the extension may talk to, in order of preference (the same list as the apps; the
// second is the mirror reachable from Russia without a VPN). The manifest must allow each one.
export const CID_ISSUERS = [CID_ISSUER, "https://ru.id.cumuluscloud.app"];
const PROBE_MS = 5000;
// The same limits as the apps (CumulusID.swift).
const TOKEN_MS = 20_000;
const SIGNOUT_MS = 10_000;
export const CID_CLIENT = "architect";
const KEY = "cid";

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));

/**
 * A usable issuer override, reduced to its origin, or "" when it isn't one: it must be a plain
 * https:// address with no user name or password (the session token is sent there).
 */
export function issuerOrigin(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  let u;
  try {
    u = new URL(value.trim());
  } catch {
    return "";
  }
  if (u.protocol !== "https:" || u.username || u.password || !u.hostname) return "";
  return u.origin;
}

/** The Cumulus ID issuer: a mirror (e.g. reachable from Russia without a VPN) can be set in Options. */
export async function issuer() {
  const { cidIssuer = "" } = await chrome.storage.local.get("cidIssuer");
  return issuerOrigin(cidIssuer) || CID_ISSUER;
}

/** True when the server at base answers at all (anything below 500) within the time limit. */
async function answers(base, fetchImpl) {
  try {
    const res = await fetchImpl(base, {
      method: "HEAD",
      redirect: "manual",
      credentials: "omit",
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_MS),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

/**
 * The issuer to sign in with: the Options override when set, otherwise the first of CID_ISSUERS
 * that answers. When none answers, the main one, so the failure is reported against it.
 */
export async function reachableIssuer({ fetchImpl = globalThis.fetch } = {}) {
  const chosen = await issuer();
  if (chosen !== CID_ISSUER) return chosen;
  for (const base of CID_ISSUERS) if (await answers(base, fetchImpl)) return base;
  return CID_ISSUER;
}

/**
 * The issuer a page signs in with: reachableIssuer, so the mirror works from there too. The Safari
 * popup only hands the sign-in to the background (safari-shim.js), which does its own probing, and
 * a probe in the popup would give it time to close before the hand-off.
 */
export const signInIssuer = (options) => (chrome.identity.handsOff?.() ? issuer() : reachableIssuer(options));

// Standard OAuth 2.0 error codes (RFC 6749 4.1.2.1). Anything else in the return address is not
// shown as-is, so a crafted link can't put its own text in front of the person.
const SIGN_IN_ERRORS = {
  access_denied: "Sign-in was cancelled.",
  login_required: "Please sign in to Cumulus ID and try again.",
  interaction_required: "Please sign in to Cumulus ID and try again.",
  temporarily_unavailable: "Cumulus ID is busy right now. Please try again in a moment.",
  server_error: "Cumulus ID had a problem. Please try again in a moment.",
};

/** The message shown for an error= return (or a return with no code at all). */
export function signInError(code) {
  if (!code) return "Sign-in was cancelled.";
  return SIGN_IN_ERRORS[code] || "Sign-in didn't finish. Please try again.";
}

// A bearer token is sent in an Authorization header: it must be one printable-ASCII word, so a
// bad value can't break the header or smuggle in another line.
const TOKEN_RE = /^[\x21-\x7e]{1,4096}$/;
const MAX_LIFETIME_S = 30 * 24 * 3600;

/** True when value can be sent as a bearer token. */
export const validToken = (value) => typeof value === "string" && TOKEN_RE.test(value);

/**
 * Seconds the session lasts: Cumulus ID's expires_in when it is a positive number (or numeric
 * string), capped at 30 days; otherwise one hour.
 */
export function lifetime(expiresIn) {
  const n = typeof expiresIn === "number" || typeof expiresIn === "string" ? Number(expiresIn) : NaN;
  if (!Number.isFinite(n) || n <= 0) return 3600;
  return Math.min(n, MAX_LIFETIME_S);
}

/** The profile kept with the session: a plain object, or null. */
const profileOf = (p) => (p && typeof p === "object" && !Array.isArray(p) ? p : null);

/** A stored session that is well formed and still good for at least 30 seconds, else null. */
export function liveSession(s, now = Date.now()) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return null;
  if (!validToken(s.token)) return null;
  if (typeof s.until !== "number" || !Number.isFinite(s.until) || s.until <= now + 30_000) return null;
  const live = { token: s.token, profile: profileOf(s.profile), until: s.until };
  const from = issuerOrigin(s.issuer);
  if (from) live.issuer = from;
  return live;
}

/** The signed-in session, or null when signed out, expired or the stored value is damaged. */
export async function session() {
  const { [KEY]: s } = await chrome.storage.local.get(KEY);
  const live = liveSession(s);
  if (live) return live;
  if (s !== undefined && s !== null) await chrome.storage.local.remove(KEY);
  return null;
}

/** The message for a failed token exchange: a short OAuth error code, never free text. */
export function tokenError(data, status) {
  const code = data && typeof data === "object" ? data.error : undefined;
  if (typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code)) return `Cumulus ID said ${code}. Please try again.`;
  return `Cumulus ID answered ${Number(status) || "with an error"}.`;
}

/**
 * Signs in (or, with create, opens Cumulus ID's "create" page first) and returns the session.
 * findIssuer picks the server; pass reachableIssuer to fall back to the mirror.
 */
export async function signIn({ create = false, fetchImpl = globalThis.fetch, findIssuer = issuer, timeoutMs = TOKEN_MS } = {}) {
  const base = await findIssuer();
  const verifier = random(48);
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const state = random(16);
  const redirect = chrome.identity.getRedirectURL("cid");
  const url = new URL("/api/id/authorize", base);
  url.search = new URLSearchParams({
    client_id: CID_CLIENT,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
    ...(create ? { prompt: "create" } : {}),
  }).toString();
  const back = new URL(await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive: true }));
  if (back.searchParams.get("state") !== state) throw new Error("That sign-in didn't match. Please try again.");
  const code = back.searchParams.get("code");
  if (!code) throw new Error(signInError(back.searchParams.get("error")));
  const res = await fetchImpl(new URL("/api/id/token", base), {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ code, code_verifier: verifier, client_id: CID_CLIENT, redirect_uri: redirect }),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((error) => {
    if (error?.name === "TimeoutError") throw new Error("Cumulus ID took too long to answer. Please try again.");
    // Offline or blocked: the browser only says "Failed to fetch" or "Load failed".
    if (error instanceof TypeError) throw new Error("Couldn't reach Cumulus ID. Check your connection.");
    throw error;
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data || typeof data !== "object" || !validToken(data.access_token)) throw new Error(tokenError(data, res.status));
  const s = { token: data.access_token, profile: profileOf(data.profile), until: Date.now() + lifetime(data.expires_in) * 1000, issuer: base };
  await chrome.storage.local.set({ [KEY]: s });
  return s;
}

// Set on every sign-out, so an open panel empties its form; an expired session leaves it alone.
export const SIGNED_OUT = "signedOutAt";

/** What was typed or picked but not sent belongs to the person signing out. */
async function forgetUnsent() {
  try {
    await chrome.storage.session.remove(["typed", "draft"]);
    await chrome.storage.local.set({ [SIGNED_OUT]: Date.now() });
  } catch {
    // Storage unavailable: signing out still goes ahead.
  }
}

export async function signOut({ fetchImpl = globalThis.fetch, timeoutMs = SIGNOUT_MS } = {}) {
  const s = await session();
  await chrome.storage.local.remove(KEY);
  await forgetUnsent();
  if (!s) return;
  // Revoke where the session came from, but only send the token to a known or chosen issuer.
  const base = CID_ISSUERS.includes(s.issuer) ? s.issuer : await issuer();
  const request = { method: "POST", headers: { authorization: `Bearer ${s.token}` }, signal: AbortSignal.timeout(timeoutMs) };
  await fetchImpl(new URL("/api/id/signout", base), request).catch(() => {});
}

/** The account shown for a session: the profile email or user name when it is a non-empty string. */
export function who(s) {
  const p = s && typeof s === "object" ? profileOf(s.profile) : null;
  if (!p) return "";
  for (const v of [p.email, p.username]) if (typeof v === "string" && v.trim()) return v.trim();
  return "";
}
