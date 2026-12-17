// Cumulus ID sign-in (cid.js), run against a fake chrome.* and a fake fetch (no browser, no network).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";

const REDIRECT = "https://ext-id.chromiumapp.org/cid";
const store = {};
const unsent = {};
let answer = () => `${REDIRECT}?error=access_denied`;
let lastAuthorize = null;

globalThis.chrome = {
  identity: {
    getRedirectURL: (path) => `https://ext-id.chromiumapp.org/${path}`,
    launchWebAuthFlow: async ({ url }) => {
      lastAuthorize = new URL(url);
      return answer(lastAuthorize);
    },
  },
  storage: {
    session: {
      remove: async (keys) => void [keys].flat().forEach((key) => delete unsent[key]),
    },
    local: {
      get: async (key) => ({ [key]: store[key] }),
      set: async (values) => void Object.assign(store, values),
      remove: async (key) => void delete store[key],
    },
  },
};

const cid = await import("../Extensions/Architect/Resources/src/cid.js");

const calls = [];
const fakeFetch = (status, body) => async (url, init) => {
  calls.push({ url: String(url), init });
  return { ok: status >= 200 && status < 300, status, json: async () => body };
};
const echoState = (code) => (u) => `${REDIRECT}?code=${code}&state=${u.searchParams.get("state")}`;

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  calls.length = 0;
  lastAuthorize = null;
});

test("issuer override must be a plain https origin", async () => {
  assert.equal(cid.issuerOrigin("https://id.mirror.example/"), "https://id.mirror.example");
  assert.equal(cid.issuerOrigin("  https://id.mirror.example/some/path?x=1 "), "https://id.mirror.example");
  for (const bad of ["", "   ", "http://id.mirror.example", "https://user:pw@id.mirror.example", "javascript:alert(1)", "https://", "not a url", null, 42]) {
    assert.equal(cid.issuerOrigin(bad), "", String(bad));
  }
  assert.equal(await cid.issuer(), cid.CID_ISSUER);
  store.cidIssuer = "https://evil:secret@id.mirror.example";
  assert.equal(await cid.issuer(), cid.CID_ISSUER);
  store.cidIssuer = "https://id.mirror.example/";
  assert.equal(await cid.issuer(), "https://id.mirror.example");
});

test("signs in with PKCE S256 and stores the session", async () => {
  answer = echoState("one-time");
  const s = await cid.signIn({ fetchImpl: fakeFetch(200, { access_token: "tok", expires_in: 60, profile: { email: "a@b.c" } }) });
  const q = lastAuthorize.searchParams;
  assert.equal(lastAuthorize.origin + lastAuthorize.pathname, `${cid.CID_ISSUER}/api/id/authorize`);
  assert.equal(q.get("client_id"), cid.CID_CLIENT);
  assert.equal(q.get("redirect_uri"), REDIRECT);
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.ok(q.get("state").length >= 16);
  assert.equal(q.get("prompt"), null);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${cid.CID_ISSUER}/api/id/token`);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.code, "one-time");
  assert.equal(body.redirect_uri, REDIRECT);
  const challenge = createHash("sha256").update(body.code_verifier).digest("base64url");
  assert.equal(q.get("code_challenge"), challenge);

  assert.equal(s.token, "tok");
  assert.equal(cid.who(s), "a@b.c");
  assert.deepEqual(await cid.session(), s);
});

test("create asks Cumulus ID for its create page", async () => {
  answer = echoState("c");
  await cid.signIn({ create: true, fetchImpl: fakeFetch(200, { access_token: "t" }) });
  assert.equal(lastAuthorize.searchParams.get("prompt"), "create");
});

test("each sign-in uses a fresh state and verifier", async () => {
  answer = echoState("x");
  await cid.signIn({ fetchImpl: fakeFetch(200, { access_token: "t" }) });
  const first = [lastAuthorize.searchParams.get("state"), JSON.parse(calls[0].init.body).code_verifier];
  await cid.signIn({ fetchImpl: fakeFetch(200, { access_token: "t" }) });
  const second = [lastAuthorize.searchParams.get("state"), JSON.parse(calls[1].init.body).code_verifier];
  assert.notEqual(first[0], second[0]);
  assert.notEqual(first[1], second[1]);
});

for (const [name, make] of [
  ["a mismatched state", () => `${REDIRECT}?code=abc&state=forged`],
  ["a missing state", () => `${REDIRECT}?code=abc`],
  ["an empty state", () => `${REDIRECT}?code=abc&state=`],
]) {
  test(`rejects ${name} without trading the code`, async () => {
    answer = make;
    await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(200, { access_token: "t" }) }), /didn't match/);
    assert.equal(calls.length, 0);
    assert.equal(await cid.session(), null);
  });
}

test("an error= return maps to a fixed message, never the raw text", async () => {
  answer = (u) => `${REDIRECT}?error=access_denied&state=${u.searchParams.get("state")}`;
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(200, {}) }), { message: "Sign-in was cancelled." });
  answer = (u) => `${REDIRECT}?error=${encodeURIComponent("Call +1-555 to unlock your account")}&state=${u.searchParams.get("state")}`;
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(200, {}) }), { message: "Sign-in didn't finish. Please try again." });
  answer = (u) => `${REDIRECT}?state=${u.searchParams.get("state")}`;
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(200, {}) }), { message: "Sign-in was cancelled." });
  assert.equal(calls.length, 0);
});

test("a failed token exchange stores nothing", async () => {
  answer = echoState("abc");
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(400, { error: "invalid_grant" }) }), /invalid_grant/);
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(200, {}) }), /answered 200/);
  assert.equal(await cid.session(), null);
});

test("expired sessions are dropped; sign-out clears and revokes", async () => {
  store.cid = { token: "old", until: Date.now() + 1000 };
  assert.equal(await cid.session(), null);
  assert.equal(store.cid, undefined);

  store.cid = { token: "live", until: Date.now() + 3_600_000 };
  await cid.signOut({ fetchImpl: fakeFetch(200, {}) });
  assert.equal(store.cid, undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${cid.CID_ISSUER}/api/id/signout`);
  assert.equal(calls[0].init.headers.authorization, "Bearer live");

  calls.length = 0;
  await cid.signOut({ fetchImpl: fakeFetch(200, {}) });
  assert.equal(calls.length, 0);
});

test("sign-out forgets the unsent message and draft; an expired session keeps them", async () => {
  Object.assign(unsent, { typed: { goal: "Pay the invoice" }, draft: { goal: "selected text" } });
  store.cid = { token: "old", until: Date.now() + 1000 };
  assert.equal(await cid.session(), null);
  assert.deepEqual(Object.keys(unsent), ["typed", "draft"]);
  assert.equal(store[cid.SIGNED_OUT], undefined);

  store.cid = { token: "live", until: Date.now() + 3_600_000 };
  await cid.signOut({ fetchImpl: fakeFetch(200, {}) });
  assert.deepEqual(unsent, {});
  assert.equal(typeof store[cid.SIGNED_OUT], "number");
});

test("a damaged stored session is treated as signed out and cleared", async () => {
  const later = Date.now() + 3_600_000;
  for (const bad of [
    "tok",
    42,
    ["tok", later],
    { token: 123, until: later },
    { token: "", until: later },
    { token: "two words", until: later },
    { token: "tok\r\nX-Evil: 1", until: later },
    { token: "x".repeat(5000), until: later },
    { token: "tok", until: String(later) },
    { token: "tok", until: Infinity },
    { token: "tok", until: NaN },
    { token: "tok" },
  ]) {
    store.cid = bad;
    assert.equal(await cid.session(), null, JSON.stringify(bad));
    assert.equal(store.cid, undefined, JSON.stringify(bad));
  }
  store.cid = { token: "tok", until: later, profile: "not an object", extra: "dropped" };
  assert.deepEqual(await cid.session(), { token: "tok", profile: null, until: later });
});

test("sign-out never sends a damaged token", async () => {
  store.cid = { token: "tok\nX-Evil: 1", until: Date.now() + 3_600_000 };
  await cid.signOut({ fetchImpl: fakeFetch(200, {}) });
  assert.equal(calls.length, 0);
  assert.equal(store.cid, undefined);
});

test("token exchange: odd expires_in falls back or is capped; unusable tokens are refused", async () => {
  assert.equal(cid.lifetime(60), 60);
  assert.equal(cid.lifetime("120"), 120);
  for (const odd of [undefined, null, 0, -5, "soon", NaN, {}, [], true]) assert.equal(cid.lifetime(odd), 3600, String(odd));
  assert.equal(cid.lifetime(10 ** 12), 30 * 24 * 3600);

  answer = echoState("abc");
  const before = Date.now();
  const s = await cid.signIn({ fetchImpl: fakeFetch(200, { access_token: "t", expires_in: "never", profile: ["x"] }) });
  assert.ok(s.until >= before + 3600_000 && s.until <= Date.now() + 3600_000);
  assert.equal(s.profile, null);

  for (const token of [42, { a: 1 }, "has space", "line\nbreak"]) {
    delete store.cid;
    await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(200, { access_token: token }) }), /answered 200/);
    assert.equal(store.cid, undefined);
  }
});

test("token exchange errors show only a short code, never server free text", async () => {
  answer = echoState("abc");
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(400, { error: "Call +1-555 to unlock your account" }) }), { message: "Cumulus ID answered 400." });
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(400, { error: { nested: true } }) }), { message: "Cumulus ID answered 400." });
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(500, null) }), { message: "Cumulus ID answered 500." });
  await assert.rejects(cid.signIn({ fetchImpl: fakeFetch(400, { error: "invalid_grant" }) }), { message: "Cumulus ID said invalid_grant. Please try again." });
});

test("an unreachable token exchange says so in plain words and stores nothing", async () => {
  answer = echoState("abc");
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(cid.signIn({ fetchImpl: offline }), { message: "Couldn't reach Cumulus ID. Check your connection." });
  assert.equal(store.cid, undefined);
});

test("who shows only a string email or user name", () => {
  assert.equal(cid.who(null), "");
  assert.equal(cid.who({ profile: null }), "");
  assert.equal(cid.who({ profile: { email: { x: 1 }, username: "will" } }), "will");
  assert.equal(cid.who({ profile: { email: "  a@b.c  " } }), "a@b.c");
  assert.equal(cid.who({ profile: { email: 7, username: ["x"] } }), "");
  assert.equal(cid.who({ profile: "a@b.c" }), "");
});

const [MAIN, MIRROR] = cid.CID_ISSUERS;
// A network where only the listed issuers answer the probe.
const network = (up) => async (url, init) => {
  calls.push({ url: String(url), init });
  if (!(url in up)) throw new TypeError("unreachable");
  return { status: up[url] };
};

test("the mirror is used only when the main issuer does not answer", async () => {
  assert.equal(await cid.reachableIssuer({ fetchImpl: network({ [MAIN]: 404, [MIRROR]: 200 }) }), MAIN);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, "HEAD");
  assert.equal(calls[0].init.credentials, "omit");
  assert.equal(await cid.reachableIssuer({ fetchImpl: network({ [MIRROR]: 200 }) }), MIRROR);
  assert.equal(await cid.reachableIssuer({ fetchImpl: network({ [MAIN]: 503, [MIRROR]: 200 }) }), MIRROR);
  assert.equal(await cid.reachableIssuer({ fetchImpl: network({}) }), MAIN);
});

test("an Options override is used without probing", async () => {
  store.cidIssuer = "https://id.mirror.example/";
  assert.equal(await cid.reachableIssuer({ fetchImpl: network({}) }), "https://id.mirror.example");
  assert.equal(calls.length, 0);
});

test("a mirror sign-in trades the code and signs out at the mirror", async () => {
  answer = echoState("abc");
  const s = await cid.signIn({ findIssuer: async () => MIRROR, fetchImpl: fakeFetch(200, { access_token: "t" }) });
  assert.equal(lastAuthorize.origin, MIRROR);
  assert.equal(calls[0].url, `${MIRROR}/api/id/token`);
  assert.equal(s.issuer, MIRROR);
  assert.deepEqual(await cid.session(), s);
  await cid.signOut({ fetchImpl: fakeFetch(200, {}) });
  assert.equal(calls[1].url, `${MIRROR}/api/id/signout`);
});

test("sign-out never sends the token to an unknown stored issuer", async () => {
  store.cid = { token: "live", until: Date.now() + 3_600_000, issuer: "https://evil.example" };
  await cid.signOut({ fetchImpl: fakeFetch(200, {}) });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${MAIN}/api/id/signout`);
});

test("the manifest and the apps allow exactly the extension's issuers", () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const manifest = JSON.parse(read("Extensions/Architect/Resources/manifest.json"));
  const connect = manifest.content_security_policy.extension_pages.match(/connect-src ([^;]+)/)[1].split(" ");
  for (const issuer of cid.CID_ISSUERS) {
    assert.ok(manifest.host_permissions.includes(`${issuer}/*`), issuer);
    assert.ok(connect.includes(issuer), issuer);
  }
  assert.deepEqual(JSON.parse(read("Apps/Architect/Product.json")).issuers, cid.CID_ISSUERS);
});

test("a page probes for the mirror, but the Safari popup leaves that to the background", async () => {
  const fetchImpl = network({ [MIRROR]: 200 });
  assert.equal(await cid.signInIssuer({ fetchImpl }), MIRROR); // Chrome: no stand-in
  calls.length = 0;
  chrome.identity.handsOff = () => true;
  try {
    assert.equal(await cid.signInIssuer({ fetchImpl }), MAIN);
    assert.equal(calls.length, 0);
    chrome.identity.handsOff = () => false; // the Safari Options page finishes sign-in itself
    assert.equal(await cid.signInIssuer({ fetchImpl }), MIRROR);
  } finally {
    delete chrome.identity.handsOff;
  }
});
