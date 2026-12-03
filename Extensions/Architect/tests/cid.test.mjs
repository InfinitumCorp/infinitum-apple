// Tests for the :\ARCHITECT\ Cumulus ID module (Resources/src/cid.js).
// Run from the repo root with: node --test Extensions/Architect/tests/cid.test.mjs
// No network and no browser: chrome.storage and chrome.identity are small in-memory fakes,
// and fetch is injected into signIn and signOut.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { CID_ISSUER, CID_CLIENT, issuer, session, signIn, signOut, who } from "../Resources/src/cid.js";

const REDIRECT = "https://testext.chromiumapp.org/cid";
let store;
let authCalls;
let launch;

beforeEach(() => {
  store = new Map();
  authCalls = [];
  launch = null;
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          const keys = typeof key === "string" ? [key] : Object.keys(key ?? {});
          return Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, store.get(k)]));
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) store.set(k, v);
        },
        async remove(key) {
          for (const k of [].concat(key)) store.delete(k);
        },
      },
    },
    identity: {
      getRedirectURL: (path) => `${REDIRECT.replace(/\/cid$/, "")}/${path}`,
      async launchWebAuthFlow(opts) {
        authCalls.push(opts);
        return launch(new URL(opts.url));
      },
    },
  };
});

const sha256B64url = (text) =>
  createHash("sha256").update(text).digest("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

// Returns the state the authorize URL carried, so the fake browser can echo it back.
const returnWith = (extra) => (authUrl) => {
  const back = new URL(REDIRECT);
  back.searchParams.set("state", authUrl.searchParams.get("state"));
  for (const [k, v] of Object.entries(extra)) back.searchParams.set(k, v);
  return back;
};

test("issuer is the default Cumulus ID host when nothing is set", async () => {
  assert.equal(await issuer(), CID_ISSUER);
});

test("issuer accepts an https mirror and strips trailing slashes", async () => {
  store.set("cidIssuer", "https://mirror.example.test///");
  assert.equal(await issuer(), "https://mirror.example.test");
});

test("issuer ignores a non-https mirror and uses the default", async () => {
  store.set("cidIssuer", "http://mirror.example.test");
  assert.equal(await issuer(), CID_ISSUER);
  store.set("cidIssuer", "mirror.example.test");
  assert.equal(await issuer(), CID_ISSUER);
});

test("session is null when signed out", async () => {
  assert.equal(await session(), null);
});

test("session returns a stored session that is valid for more than 30 seconds", async () => {
  const s = { token: "t", profile: { email: "a@b.test" }, until: Date.now() + 120_000 };
  store.set("cid", s);
  assert.deepEqual(await session(), s);
  assert.ok(store.has("cid"), "a valid session stays stored");
});

test("session removes and drops a session that expires within 30 seconds", async () => {
  store.set("cid", { token: "t", until: Date.now() + 10_000 });
  assert.equal(await session(), null);
  assert.equal(store.has("cid"), false);
});

test("session removes a stored entry that has no token", async () => {
  store.set("cid", { until: Date.now() + 120_000 });
  assert.equal(await session(), null);
  assert.equal(store.has("cid"), false);
});

test("signIn runs PKCE S256 with the architect client and stores the session", async () => {
  launch = returnWith({ code: "one-time-code" });
  let tokenCall;
  const fetchImpl = async (url, init) => {
    tokenCall = { url: String(url), init };
    return jsonRes({
      access_token: "tok-123",
      expires_in: 600,
      profile: { email: "user@example.test" },
    });
  };

  const s = await signIn({ fetchImpl });

  const authUrl = new URL(authCalls[0].url);
  assert.equal(authCalls[0].interactive, true);
  assert.equal(authUrl.origin, CID_ISSUER);
  assert.equal(authUrl.pathname, "/api/id/authorize");
  assert.equal(authUrl.searchParams.get("client_id"), CID_CLIENT);
  assert.equal(authUrl.searchParams.get("redirect_uri"), REDIRECT);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authUrl.searchParams.has("prompt"), false, "a plain sign-in does not ask for create");

  const body = JSON.parse(tokenCall.init.body);
  assert.equal(tokenCall.url, `${CID_ISSUER}/api/id/token`);
  assert.equal(tokenCall.init.method, "POST");
  assert.equal(body.code, "one-time-code");
  assert.equal(body.client_id, CID_CLIENT);
  assert.equal(body.redirect_uri, REDIRECT);
  assert.equal(authUrl.searchParams.get("code_challenge"), sha256B64url(body.code_verifier),
    "the challenge must be the S256 hash of the verifier sent to the token endpoint");
  assert.ok(body.code_verifier.length >= 43, "verifier is at least 43 characters (RFC 7636)");

  assert.equal(s.token, "tok-123");
  assert.equal(s.profile.email, "user@example.test");
  assert.ok(s.until > Date.now() + 500_000 && s.until <= Date.now() + 600_000);
  assert.deepEqual(store.get("cid"), s, "the session is saved under the cid key");
});

test("signIn with create asks Cumulus ID to show its create page", async () => {
  launch = returnWith({ code: "c" });
  await signIn({ create: true, fetchImpl: async () => jsonRes({ access_token: "t" }) });
  assert.equal(new URL(authCalls[0].url).searchParams.get("prompt"), "create");
});

test("signIn uses the configured mirror for the authorize and token calls", async () => {
  store.set("cidIssuer", "https://mirror.example.test/");
  launch = returnWith({ code: "c" });
  let tokenUrl;
  await signIn({
    fetchImpl: async (url) => {
      tokenUrl = String(url);
      return jsonRes({ access_token: "t" });
    },
  });
  assert.equal(new URL(authCalls[0].url).origin, "https://mirror.example.test");
  assert.equal(tokenUrl, "https://mirror.example.test/api/id/token");
});

test("signIn defaults expires_in to one hour", async () => {
  launch = returnWith({ code: "c" });
  const before = Date.now();
  const s = await signIn({ fetchImpl: async () => jsonRes({ access_token: "t" }) });
  assert.ok(s.until >= before + 3_600_000 && s.until <= Date.now() + 3_600_000);
});

test("signIn refuses a callback whose state does not match and never calls the token endpoint", async () => {
  launch = () => new URL(`${REDIRECT}?state=forged&code=c`);
  let called = false;
  await assert.rejects(
    signIn({ fetchImpl: async () => ((called = true), jsonRes({ access_token: "t" })) }),
    { message: "That sign-in didn't match. Please try again." },
  );
  assert.equal(called, false);
  assert.equal(store.has("cid"), false);
});

test("signIn reports the error from the callback when there is no code", async () => {
  launch = returnWith({ error: "access_denied" });
  await assert.rejects(signIn({ fetchImpl: async () => jsonRes({}) }), { message: "access_denied" });
});

test("signIn says it was cancelled when the callback has neither code nor error", async () => {
  launch = returnWith({});
  await assert.rejects(signIn({ fetchImpl: async () => jsonRes({}) }), { message: "Sign-in was cancelled." });
});

test("signIn surfaces the server's error text when the token exchange is refused", async () => {
  launch = returnWith({ code: "expired" });
  await assert.rejects(
    signIn({ fetchImpl: async () => jsonRes({ error: "code expired" }, 400) }),
    { message: "code expired" },
  );
  assert.equal(store.has("cid"), false);
});

test("signIn falls back to the status code when a refused exchange has no error text", async () => {
  launch = returnWith({ code: "c" });
  await assert.rejects(signIn({ fetchImpl: async () => jsonRes({}, 503) }), { message: "Cumulus ID answered 503." });
});

test("signIn refuses a successful response that carries no access token", async () => {
  launch = returnWith({ code: "c" });
  await assert.rejects(signIn({ fetchImpl: async () => jsonRes({ profile: {} }) }), { message: "Cumulus ID answered 200." });
  assert.equal(store.has("cid"), false);
});

test("signOut clears the local session and tells the issuer with the bearer token", async () => {
  store.set("cid", { token: "live-token", until: Date.now() + 120_000 });
  let req;
  await signOut({
    fetchImpl: async (url, init) => {
      req = { url: String(url), init };
      return jsonRes({});
    },
  });
  assert.equal(store.has("cid"), false);
  assert.equal(req.url, `${CID_ISSUER}/api/id/signout`);
  assert.equal(req.init.method, "POST");
  assert.equal(req.init.headers.authorization, "Bearer live-token");
});

test("signOut with no session clears storage and sends nothing", async () => {
  let called = false;
  await signOut({ fetchImpl: async () => ((called = true), jsonRes({})) });
  assert.equal(called, false);
});

test("signOut completes quietly when the issuer cannot be reached", async () => {
  store.set("cid", { token: "t", until: Date.now() + 120_000 });
  await signOut({ fetchImpl: async () => { throw new TypeError("network down"); } });
  assert.equal(store.has("cid"), false);
});

test("who prefers email, then username, and is empty without a profile", () => {
  assert.equal(who({ profile: { email: "e@x.test", username: "u" } }), "e@x.test");
  assert.equal(who({ profile: { username: "u" } }), "u");
  assert.equal(who({ profile: {} }), "");
  assert.equal(who({ profile: null }), "");
  assert.equal(who(null), "");
});
