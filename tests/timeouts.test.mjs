// A server that never answers must not leave the extension waiting for good (no network).
import assert from "node:assert/strict";
import { test } from "node:test";

import { ApiError, createClient } from "../Extensions/Architect/Resources/src/api.js";
import * as cid from "../Extensions/Architect/Resources/src/cid.js";

const store = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (key) => (key in store ? { [key]: store[key] } : {}),
      set: async (values) => void Object.assign(store, values),
      remove: async (key) => void delete store[key],
    },
  },
  identity: {
    getRedirectURL: (path) => `https://ext.chromiumapp.org/${path}`,
    launchWebAuthFlow: async ({ url }) => `https://ext.chromiumapp.org/cid?code=c&state=${new URL(url).searchParams.get("state")}`,
  },
};

/** Settles only when the request is aborted. The long timer keeps the test process alive. */
const untilAborted = (signal) =>
  new Promise((_, reject) => {
    const alive = setTimeout(() => reject(new Error("never aborted")), 5000);
    signal.addEventListener("abort", () => {
      clearTimeout(alive);
      reject(signal.reason);
    });
  });
const hangs = async (_url, { signal }) => untilAborted(signal);

const slow = (message) => (error) => error instanceof ApiError && error.kind === "network" && message.test(error.message);

test("api: a stalled read gives up; a stalled action says it may have gone through", async () => {
  const client = createClient({ fetchImpl: hangs, timeoutMs: 20 });
  await assert.rejects(client.runs(), slow(/took too long to answer\. Please try again/));
  await assert.rejects(client.perform("r1"), slow(/may still have gone through/));
});

test("api: a response body cut off by the time limit is not taken as success", async () => {
  const fetchImpl = async (_url, { signal }) => ({
    ok: true,
    status: 200,
    type: "basic",
    headers: new Headers({ "content-type": "application/json" }),
    json: () => untilAborted(signal),
  });
  await assert.rejects(createClient({ fetchImpl, timeoutMs: 20 }).approvals(), slow(/took too long/));
});

test("cid: a stalled token exchange fails with a plain message and stores nothing", async () => {
  await assert.rejects(cid.signIn({ fetchImpl: hangs, timeoutMs: 20 }), { message: "Cumulus ID took too long to answer. Please try again." });
  assert.equal(store.cid, undefined);
});

test("cid: a stalled sign-out still signs out on this device and returns", async () => {
  store.cid = { token: "tok", profile: null, until: Date.now() + 3_600_000, issuer: cid.CID_ISSUER };
  await cid.signOut({ fetchImpl: hangs, timeoutMs: 20 });
  assert.equal(store.cid, undefined);
});
