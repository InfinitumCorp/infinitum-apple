// :\ARCHITECT\ API client (api.js), run against a fake fetch (no network).
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ApiError,
  createClient,
  draftFrom,
  listLimit,
  planWaiting,
  readResponse,
  runLabel,
  runRequest,
} from "../Extensions/Architect/Resources/src/api.js";

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  type: "basic",
  headers: new Headers({ "content-type": "application/json" }),
  json: async () => body,
});
const html = (status) => ({
  ok: status >= 200 && status < 300,
  status,
  type: "basic",
  headers: new Headers({ "content-type": "text/html" }),
  json: async () => ({}),
});
const kindOf = (kind) => (error) => error instanceof ApiError && error.kind === kind;

test("readResponse: redirects and Access login pages mean sign in", async () => {
  await assert.rejects(readResponse({ type: "opaqueredirect", status: 0, headers: new Headers() }), kindOf("signin"));
  await assert.rejects(readResponse({ type: "basic", status: 302, headers: new Headers() }), kindOf("signin"));
  await assert.rejects(readResponse(html(200)), kindOf("signin"));
  await assert.rejects(readResponse(html(403)), kindOf("signin"));
  await assert.rejects(readResponse(html(500)), kindOf("http"));
});

test("readResponse: JSON success, 401, 503 and other errors", async () => {
  assert.deepEqual(await readResponse(json(200, { ok: true })), { ok: true });
  await assert.rejects(readResponse(json(401, { error: "nope" })), kindOf("token"));
  await assert.rejects(readResponse(json(503, { error: "busy" })), (e) => kindOf("server")(e) && e.message === "busy");
  await assert.rejects(readResponse(json(422, { error: { nested: 1 } })), (e) => e.status === 422 && e.message === "Request failed (422).");
});

test("runRequest: shapes the body and defaults autonomy", () => {
  assert.deepEqual(runRequest({ goal: "  book a table  " }), { goal: "book a table", autonomy: "accompaniment" });
  const body = runRequest({ goal: "g", autonomy: "autopilot", review: "request_review", startUrl: "https://shop.example/a", sameSite: true });
  assert.deepEqual(body, {
    goal: "g",
    autonomy: "autopilot",
    review: "request_review",
    startUrl: "https://shop.example/a",
    hosts: { allow: ["shop.example"] },
  });
  assert.equal(runRequest({ goal: "g", autonomy: "root", review: "skip" }).autonomy, "accompaniment");
  assert.equal(runRequest({ goal: "g", review: "skip" }).review, undefined);
  assert.equal(runRequest({ goal: "x".repeat(9000) }).goal.length, 8000);
});

test("runRequest: rejects bad input with ApiError, never a raw TypeError", () => {
  assert.throws(() => runRequest({ goal: "   " }), kindOf("http"));
  assert.throws(() => runRequest({ goal: "g", startUrl: "javascript:alert(1)" }), kindOf("http"));
  assert.throws(() => runRequest({ goal: "g", startUrl: "ftp://x" }), kindOf("http"));
  assert.throws(() => runRequest({ goal: "g", startUrl: "http://", sameSite: true }), kindOf("http"));
  assert.throws(() => runRequest({ goal: "g", startUrl: "https://[bad" }), kindOf("http"));
  assert.throws(() => runRequest({ goal: "g", startUrl: "https://user:pw@shop.example/" }), kindOf("http"));
  assert.throws(() => runRequest({ goal: "g", sameSite: true }), kindOf("http"));
});

test("listLimit clamps to 1..100", () => {
  assert.equal(listLimit(5), 5);
  assert.equal(listLimit(1000), 100);
  assert.equal(listLimit(0), 20);
  assert.equal(listLimit(-3), 20);
  assert.equal(listLimit("7&admin=1"), 20);
  assert.equal(listLimit(undefined), 20);
  assert.equal(listLimit(3.9), 3);
});

test("createClient: sends the Bearer, never follows redirects, encodes ids", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return json(200, { ok: true });
  };
  const client = createClient({ base: "https://rchtch.example///", token: "tok", fetchImpl });
  await client.runs("5&x=1");
  await client.run("a/../b");
  await client.start({ goal: "g" });
  assert.equal(calls[0].url, "https://rchtch.example/v1/runs?limit=20");
  assert.equal(calls[1].url, "https://rchtch.example/v1/runs/a%2F..%2Fb");
  for (const { init } of calls) {
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers.authorization, "Bearer tok");
  }
  assert.equal(calls[2].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[2].init.body), { goal: "g", autonomy: "accompaniment" });
});

test("createClient: no token means no authorization header; network failures are ApiError", async () => {
  let seen;
  const client = createClient({ fetchImpl: async (url, init) => ((seen = init), json(200, {})) });
  await client.health();
  assert.equal(seen.headers.authorization, undefined);
  const offline = createClient({ fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
  await assert.rejects(offline.health(), kindOf("network"));
  assert.throws(() => offline.comment("r1", "  "), kindOf("http"));
});

test("draftFrom, planWaiting and runLabel", () => {
  const d = draftFrom({ selection: "buy this", pageUrl: "https://a.example/", pageTitle: "A" });
  assert.match(d.goal, /^buy this\n\n\(Selected on "A" https:\/\/a\.example\/\)$/);
  assert.equal(d.startUrl, "https://a.example/");
  assert.equal(draftFrom({ pageTitle: "T" }).goal, 'Work on this page: "T".');
  assert.equal(draftFrom().goal, "Work on this page.");
  assert.ok(draftFrom({ selection: "x".repeat(9000), pageUrl: "https://a.example/" }).goal.length <= 8000);

  assert.equal(planWaiting({ status: "composed", planReview: { required: true } }), true);
  assert.equal(planWaiting({ status: "composed", planReview: { required: true, approvedAt: "t" } }), false);
  assert.equal(planWaiting(null), false);

  assert.equal(runLabel({ score: { goal: "short" } }), "short");
  assert.equal(runLabel({}), "(no goal)");
  assert.equal(runLabel({ score: { goal: "y".repeat(200) } }).length, 90);
});

test("pathId refuses unusable ids and encodes the rest", async () => {
  const { pathId, ApiError: E } = await import("../Extensions/Architect/Resources/src/api.js");
  assert.equal(pathId("run 1/../x"), "run%201%2F..%2Fx");
  assert.equal(pathId(42), "42");
  for (const id of [undefined, null, "", "  ", {}, -1, 1.5, "x".repeat(201)]) {
    assert.throws(() => pathId(id), E, String(id));
  }
});

test("a dot-segment id can't move a call to another address", async () => {
  const { createClient, pathId, ApiError: E } = await import("../Extensions/Architect/Resources/src/api.js");
  const calls = [];
  const client = createClient({ fetchImpl: async (url) => calls.push(url) });
  for (const id of [".", ".."]) {
    for (const method of ["run", "perform", "cancel", "decide"]) await assert.rejects(client[method](id), E, `${method} ${id}`);
    assert.throws(() => client.comment(id, "hi"), E);
  }
  assert.deepEqual(calls, []);
  assert.equal(pathId("..."), "...");
  assert.equal(pathId("v1.2"), "v1.2");
});

test("client id routes reject without fetching; decide sends a strict boolean and a capped note", async () => {
  const { createClient, noteText } = await import("../Extensions/Architect/Resources/src/api.js");
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : undefined });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  };
  const client = createClient({ fetchImpl });
  for (const method of ["run", "perform", "cancel"]) {
    await assert.rejects(client[method](undefined), { kind: "http" });
  }
  assert.throws(() => client.comment(undefined, "hi"), { kind: "http" });
  await assert.rejects(client.decide("", true), { kind: "http" });
  assert.equal(calls.length, 0);
  await client.decide("ap_1", "yes", "  " + "n".repeat(3000));
  assert.equal(calls[0].url, "https://rchtch.app/v1/approvals/ap_1");
  assert.equal(calls[0].body.approved, false);
  assert.equal(calls[0].body.note.length, 2000);
  await client.decide("ap_1", true, "   ");
  assert.equal(calls[1].body.approved, true);
  assert.equal("note" in calls[1].body, false);
  assert.equal(noteText(42), undefined);
});

test("createClient: a token that isn't one printable word is never put in a header", async () => {
  const { createClient } = await import("../Extensions/Architect/Resources/src/api.js");
  for (const token of ["tok\r\nx-evil: 1", "two words", "ключ", "a".repeat(4097), 42]) {
    let seen;
    const client = createClient({ token, fetchImpl: async (url, init) => ((seen = init), new Response("{}", { headers: { "content-type": "application/json" } })) });
    await client.health();
    assert.equal(seen.headers.authorization, undefined);
  }
});

test("a successful status with an unreadable body is an error, not an empty success", async () => {
  const reply = (body, status = 200) => new Response(body, { status, headers: { "content-type": "application/json" } });
  for (const body of ['[{"id":"r1"', "", "null", '"ok"', "7"]) {
    await assert.rejects(readResponse(reply(body)), (e) => e.kind === "http" && e.status === 200 && /couldn't be read/.test(e.message));
  }
  const client = createClient({ fetchImpl: async () => reply("{oops") });
  await assert.rejects(client.runs(), (e) => e.kind === "http");
  await assert.rejects(client.perform("r1"), (e) => e.kind === "http");
  assert.deepEqual(await readResponse(reply("[]")), []);
});

test("an unreadable error body still reports the status", async () => {
  const reply = (status) => new Response("{oops", { status, headers: { "content-type": "application/json" } });
  await assert.rejects(readResponse(reply(500)), (e) => e.kind === "http" && e.message === "Request failed (500).");
  await assert.rejects(readResponse(reply(401)), (e) => e.kind === "token");
});
