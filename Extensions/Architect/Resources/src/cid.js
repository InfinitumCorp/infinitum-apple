// Cumulus ID for the extension. People sign in with Cumulus ID (id.cumuluscloud.app), never with a
// pasted token: chrome.identity opens the Cumulus ID page (OAuth 2.0 code + PKCE S256), which comes
// back to https://<extension-id>.chromiumapp.org/cid with a one-time code, traded here for a session.
// The session (token, profile, expiry) stays in chrome.storage.local in this profile.

export const CID_ISSUER = "https://id.cumuluscloud.app";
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

/** The signed-in session, or null when signed out or expired. */
export async function session() {
  const { [KEY]: s } = await chrome.storage.local.get(KEY);
  if (s && s.token && s.until > Date.now() + 30_000) return s;
  if (s) await chrome.storage.local.remove(KEY);
  return null;
}

/** Signs in (or, with create, opens Cumulus ID's "create" page first) and returns the session. */
export async function signIn({ create = false, fetchImpl = globalThis.fetch } = {}) {
  const base = await issuer();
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
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(data.error || `Cumulus ID answered ${res.status}.`);
  const s = { token: data.access_token, profile: data.profile || null, until: Date.now() + Number(data.expires_in || 3600) * 1000 };
  await chrome.storage.local.set({ [KEY]: s });
  return s;
}

export async function signOut({ fetchImpl = globalThis.fetch } = {}) {
  const s = await session();
  await chrome.storage.local.remove(KEY);
  if (s) await fetchImpl(new URL("/api/id/signout", await issuer()), { method: "POST", headers: { authorization: `Bearer ${s.token}` } }).catch(() => {});
}

export const who = (s) => (s && s.profile && (s.profile.email || s.profile.username)) || "";
