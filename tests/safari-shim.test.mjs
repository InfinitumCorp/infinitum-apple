// The Safari sign-in stand-in, run against a fake chrome.* (no browser, no network).
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

const SRC = "../Extensions/Architect/Resources/src";
const RETURN = "https://rchtch.app/cid-return";

const event = () => {
  const listeners = new Set();
  return {
    addListener: (f) => listeners.add(f),
    removeListener: (f) => listeners.delete(f),
    emit: (...args) => [...listeners].forEach((f) => f(...args)),
    get size() {
      return listeners.size;
    },
  };
};

const tabs = { onUpdated: event(), onRemoved: event(), opened: [], removed: [] };
tabs.create = ({ url }, callback) => {
  const tab = { id: tabs.opened.length + 1, url };
  tabs.opened.push(tab);
  callback(tab);
};
tabs.remove = async (id) => {
  tabs.removed.push(id);
  tabs.onRemoved.emit(id);
};

const store = {};
globalThis.chrome = {
  tabs,
  runtime: { onMessage: event() },
  storage: {
    local: {
      get: async (key) => ({ [key]: store[key] }),
      set: async (values) => void Object.assign(store, values),
      remove: async (key) => void delete store[key],
    },
  },
};

const { isReturnAddress } = await import(`${SRC}/safari-shim.js`);
const launch = () => chrome.identity.launchWebAuthFlow({ url: "https://id.cumuluscloud.app/api/id/authorize" });
const visit = (id, url) => tabs.onUpdated.emit(id, { url }, { id, url });
const last = () => tabs.opened.at(-1).id;

beforeEach(() => {
  tabs.removed.length = 0;
});

test("only the return page with a code or an error counts", () => {
  assert.ok(isReturnAddress(`${RETURN}?code=abc&state=s`));
  assert.ok(isReturnAddress(`${RETURN}/?error=access_denied`));
  for (const address of [
    RETURN,
    `${RETURN}?code=`,
    `${RETURN}-evil?code=abc`,
    `${RETURN}/more?code=abc`,
    `${RETURN}#?code=abc`,
    "https://rchtch.app.evil.example/cid-return?code=abc",
    "https://user@rchtch.app/cid-return?code=abc",
    "http://rchtch.app/cid-return?code=abc",
    "https://evil.example/?next=https://rchtch.app/cid-return?code=abc",
    "not a url",
    "",
  ]) {
    assert.equal(isReturnAddress(address), false, address);
  }
});

test("resolves with the return address, closes the tab and drops its listeners", async () => {
  const flow = launch();
  const id = last();
  visit(id + 100, `${RETURN}?code=other-tab`);
  visit(id, `${RETURN}-evil?code=lookalike`);
  visit(id, `${RETURN}?code=abc&state=s`);
  assert.equal(await flow, `${RETURN}?code=abc&state=s`);
  assert.deepEqual(tabs.removed, [id]);
  assert.equal(tabs.onUpdated.size + tabs.onRemoved.size, 0);
});

test("closing the tab cancels the sign-in", async () => {
  const flow = launch();
  tabs.onRemoved.emit(last());
  await assert.rejects(flow, /cancelled/);
  assert.equal(tabs.onUpdated.size + tabs.onRemoved.size, 0);
});

test("a new sign-in replaces the one still waiting", async () => {
  const first = launch();
  const firstId = last();
  const second = launch();
  const secondId = last();
  await assert.rejects(first, /cancelled/);
  assert.deepEqual(tabs.removed, [firstId]);
  assert.equal(tabs.onUpdated.size, 1);
  visit(secondId, `${RETURN}?code=new`);
  assert.equal(await second, `${RETURN}?code=new`);
});

test("reports a tab that could not open", async () => {
  const create = tabs.create;
  tabs.create = (_, callback) => callback(undefined);
  try {
    await assert.rejects(launch(), /could not open a tab/);
  } finally {
    tabs.create = create;
  }
});

test("background sign-in trades the code with PKCE and stores the session", async () => {
  await import(`${SRC}/safari-background.js`);
  let authorize;
  let exchange;
  const create = tabs.create;
  const fetch = globalThis.fetch;
  tabs.create = (options, callback) => {
    authorize = new URL(options.url);
    create(options, callback);
    visit(last(), `${RETURN}?code=one-time&state=${authorize.searchParams.get("state")}`);
  };
  const stored = new Promise((resolve) => {
    const set = chrome.storage.local.set;
    chrome.storage.local.set = async (values) => {
      await set(values);
      resolve(values.cid);
    };
  });
  // signIn takes globalThis.fetch as its default when it is called.
  globalThis.fetch = async (url, init) => {
    if (init.method === "HEAD") return new Response(null, { status: 200 });
    exchange = { url: String(url), body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ access_token: "test-session", expires_in: 60 }), { status: 200 });
  };
  try {
    chrome.runtime.onMessage.emit({ type: "architect-safari-signin" });
    assert.equal((await stored).token, "test-session");
  } finally {
    tabs.create = create;
    globalThis.fetch = fetch;
  }
  assert.equal(authorize.searchParams.get("redirect_uri"), RETURN);
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.equal(exchange.url, "https://id.cumuluscloud.app/api/id/token");
  assert.equal(exchange.body.code, "one-time");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(exchange.body.code_verifier));
  assert.equal(authorize.searchParams.get("code_challenge"), Buffer.from(digest).toString("base64url"));
});

test("a failed background sign-in leaves its reason for the popup", async () => {
  const create = tabs.create;
  const set = chrome.storage.local.set;
  const fetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 200 });
  // Cumulus ID returns with an error instead of a code.
  tabs.create = (options, callback) => {
    const state = new URL(options.url).searchParams.get("state");
    create(options, callback);
    visit(last(), `${RETURN}?error=server_error&state=${state}`);
  };
  const reported = new Promise((resolve) => {
    chrome.storage.local.set = async (values) => {
      await set(values);
      if (values.signInFailed) resolve(values.signInFailed);
    };
  });
  try {
    chrome.runtime.onMessage.emit({ type: "architect-safari-signin" });
    assert.equal((await reported).message, "Cumulus ID had a problem. Please try again in a moment.");
  } finally {
    tabs.create = create;
    chrome.storage.local.set = set;
    globalThis.fetch = fetch;
  }
});
