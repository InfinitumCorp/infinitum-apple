// Tests for the :\ARCHITECT\ extension API client (Resources/src/api.js).
// Run from the repo root with: node --test Extensions/Architect/tests/api.test.mjs
// No network: responses are built in memory and fetch is injected into createClient.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError,
  readResponse,
  runRequest,
  draftFrom,
  planWaiting,
  runLabel,
  createClient,
  MODES,
  nextMode,
} from "../Resources/src/api.js";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const html = (status) =>
  new Response("<html>Access</html>", { status, headers: { "content-type": "text/html" } });

async function kindOf(promise) {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof ApiError, `expected ApiError, got ${err}`);
    return err;
  }
  assert.fail("expected the call to throw");
}

test("runRequest refuses an empty goal and trims a padded one", async () => {
  assert.throws(() => runRequest({ goal: "   " }), (e) => e instanceof ApiError && e.message === "Write a goal first.");
  assert.throws(() => runRequest({}), (e) => e instanceof ApiError);
  assert.equal(runRequest({ goal: "  ship it  " }).goal, "ship it");
});

test("runRequest caps the goal at 8000 characters", () => {
  const body = runRequest({ goal: "x".repeat(9000) });
  assert.equal(body.goal.length, 8000);
});

test("runRequest falls back to accompaniment for an unknown autonomy", () => {
  assert.equal(runRequest({ goal: "a", autonomy: "autopilot" }).autonomy, "autopilot");
  assert.equal(runRequest({ goal: "a", autonomy: "yolo" }).autonomy, "accompaniment");
  assert.equal(runRequest({ goal: "a" }).autonomy, "accompaniment");
});

test("runRequest keeps a known review mode and drops an unknown one", () => {
  assert.equal(runRequest({ goal: "a", review: "request_review" }).review, "request_review");
  assert.equal(runRequest({ goal: "a", review: "ask_mom" }).review, undefined);
});

test("runRequest needs an http(s) start URL and only adds one when given", () => {
  assert.throws(() => runRequest({ goal: "a", startUrl: "ftp://x.test/" }), (e) => e.kind === "http");
  assert.equal(runRequest({ goal: "a" }).startUrl, undefined);
  assert.equal(runRequest({ goal: "a", startUrl: "HTTPS://rchtch.app/x" }).startUrl, "HTTPS://rchtch.app/x");
});

test("runRequest limits the run to the start URL's host when sameSite is set", () => {
  const body = runRequest({ goal: "a", startUrl: "https://shop.example.test/cart", sameSite: true });
  assert.deepEqual(body.hosts, { allow: ["shop.example.test"] });
  assert.equal(runRequest({ goal: "a", startUrl: "https://x.test/", sameSite: false }).hosts, undefined);
});

test("runRequest refuses sameSite without a start URL", () => {
  assert.throws(() => runRequest({ goal: "a", sameSite: true }), (e) => e.kind === "http" && /start URL/.test(e.message));
});

test("draftFrom uses the selection and names the page it came from", () => {
  const d = draftFrom({ selection: "  buy milk ", pageUrl: "https://a.test/p", pageTitle: "Shop" });
  assert.equal(d.goal, 'buy milk\n\n(Selected on "Shop" https://a.test/p)');
  assert.equal(d.startUrl, "https://a.test/p");
});

test("draftFrom without a selection asks to work on the page", () => {
  assert.equal(draftFrom({ pageTitle: "Docs" }).goal, 'Work on this page: "Docs".');
  assert.equal(draftFrom({}).goal, "Work on this page.");
  assert.equal(draftFrom({}).startUrl, "");
});

test("draftFrom keeps the goal under the 8000 character cap, source note included", () => {
  const d = draftFrom({ selection: "y".repeat(9000), pageUrl: "https://a.test/", pageTitle: "T" });
  assert.ok(d.goal.length <= 8000);
  assert.ok(d.goal.endsWith('(Selected on "T" https://a.test/)'));
});

test("planWaiting is true only for a composed run whose plan still needs approval", () => {
  assert.equal(planWaiting({ status: "composed", planReview: { required: true } }), true);
  assert.equal(planWaiting({ status: "composed", planReview: { required: true, approvedAt: "2026-12-03" } }), false);
  assert.equal(planWaiting({ status: "composed", planReview: { required: false } }), false);
  assert.equal(planWaiting({ status: "running", planReview: { required: true } }), false);
  assert.equal(planWaiting(null), false);
});

test("runLabel prefers the goal, then the summary, then a placeholder", () => {
  assert.equal(runLabel({ score: { goal: "G", summary: "S" } }), "G");
  assert.equal(runLabel({ score: { summary: "S" } }), "S");
  assert.equal(runLabel({ score: {} }), "(no goal)");
  assert.equal(runLabel(undefined), "(no goal)");
});

test("runLabel truncates long text to 90 characters ending in an ellipsis", () => {
  const label = runLabel({ score: { goal: "z".repeat(200) } });
  assert.equal(label.length, 90);
  assert.ok(label.endsWith("…"));
  assert.equal(runLabel({ score: { goal: "z".repeat(90) } }).length, 90);
});

test("readResponse returns the JSON body of a successful call", async () => {
  assert.deepEqual(await readResponse(json({ ok: true, id: "r1" })), { ok: true, id: "r1" });
});

test("readResponse treats redirects and opaque redirects as a sign-in request", async () => {
  const opaque = { type: "opaqueredirect", status: 0, headers: new Headers() };
  assert.equal((await kindOf(readResponse(opaque))).kind, "signin");
  const redirect = new Response(null, { status: 302, headers: { location: "https://login.test/" } });
  assert.equal((await kindOf(readResponse(redirect))).kind, "signin");
});

test("readResponse turns a login or block page served in place of the API into a sign-in request", async () => {
  const err = await kindOf(readResponse(html(200)));
  assert.equal(err.kind, "signin");
  assert.equal((await kindOf(readResponse(html(403)))).kind, "signin");
  const other = await kindOf(readResponse(html(500)));
  assert.equal(other.kind, "http");
  assert.equal(other.status, 500);
});

test("readResponse maps 401 to a token problem and 503 to a server problem", async () => {
  const unauth = await kindOf(readResponse(json({ error: "nope" }, 401)));
  assert.equal(unauth.kind, "token");
  const busy = await kindOf(readResponse(json({ error: "Try later" }, 503)));
  assert.equal(busy.kind, "server");
  assert.equal(busy.message, "Try later");
});

test("readResponse uses the server's error text, or a generic one with the status", async () => {
  const named = await kindOf(readResponse(json({ error: "Run not found" }, 404)));
  assert.equal(named.kind, "http");
  assert.equal(named.message, "Run not found");
  assert.equal(named.status, 404);
  const unnamed = await kindOf(readResponse(json({}, 400)));
  assert.equal(unnamed.message, "Request failed (400).");
});

test("createClient sends the bearer token, cookies and no-store cache mode, and strips a trailing slash", async () => {
  const seen = [];
  const fetchImpl = async (url, opts) => {
    seen.push({ url, opts });
    return json({ id: "r1" });
  };
  const client = createClient({ base: "https://rchtch.test//", token: "tok-1", fetchImpl });
  const data = await client.run("a/b");
  assert.deepEqual(data, { id: "r1" });
  assert.equal(seen[0].url, "https://rchtch.test/v1/runs/a%2Fb");
  assert.equal(seen[0].opts.method, "GET");
  assert.equal(seen[0].opts.credentials, "include");
  assert.equal(seen[0].opts.redirect, "manual");
  assert.equal(seen[0].opts.cache, "no-store");
  assert.equal(seen[0].opts.headers.authorization, "Bearer tok-1");
});

test("createClient posts a validated run and omits the token header when there is none", async () => {
  const seen = [];
  const client = createClient({
    base: "https://rchtch.test",
    fetchImpl: async (url, opts) => {
      seen.push({ url, opts });
      return json({ id: "r2" });
    },
  });
  await client.start({ goal: "  find a cheap flight " });
  const { url, opts } = seen[0];
  assert.equal(url, "https://rchtch.test/v1/runs");
  assert.equal(opts.method, "POST");
  assert.equal(opts.headers["content-type"], "application/json");
  assert.equal(opts.headers.authorization, undefined);
  assert.equal(JSON.parse(opts.body).goal, "find a cheap flight");
});

test("createClient refuses an empty comment before sending anything", () => {
  let calls = 0;
  const client = createClient({ fetchImpl: async () => (calls++, json({})) });
  assert.throws(() => client.comment("r1", "   "), (e) => e.kind === "http" && e.message === "Write a comment first.");
  assert.equal(calls, 0);
});

test("createClient reports an unreachable host as a network problem", async () => {
  const client = createClient({
    base: "https://rchtch.test",
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });
  const err = await kindOf(client.health());
  assert.equal(err.kind, "network");
});

test("every mode sends values the API accepts, so none is silently replaced", () => {
  // runRequest falls back to a default for unknown values, so a typo here would go unnoticed.
  for (const [name, mode] of Object.entries(MODES)) {
    const body = runRequest({ goal: "x", ...mode });
    assert.equal(body.autonomy, mode.autonomy, `${name} autonomy`);
    assert.equal(body.review, mode.review, `${name} review`);
  }
});

test("nextMode cycles through the modes in order and wraps to the first", () => {
  assert.deepEqual(Object.keys(MODES), ["ask", "plan", "auto", "rehearse"]);
  assert.equal(nextMode("ask"), "plan");
  assert.equal(nextMode("plan"), "auto");
  assert.equal(nextMode("auto"), "rehearse");
  assert.equal(nextMode("rehearse"), "ask");
});

test("nextMode starts from the first mode when the current value is unknown", () => {
  assert.equal(nextMode(""), "ask");
  assert.equal(nextMode("nope"), "ask");
});
