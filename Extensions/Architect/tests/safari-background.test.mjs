// Tests for the Safari-only background script in Resources/src/safari-background.js.
// Run from the repo root with: node --test Extensions/Architect/tests/safari-background.test.mjs
// No browser: a fake `chrome` global records the message listener and the web-auth calls. The
// script registers its listener at import time, so each test loads a fresh copy (unique query string).
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

let counter = 0;

afterEach(() => {
  delete globalThis.chrome;
});

/** A chrome fake with a runtime message hub, a web-auth flow that records its URL and rejects (so no network runs). */
function fakeChrome() {
  const listeners = [];
  const authUrls = [];
  const chrome = {
    runtime: { onMessage: { addListener: (f) => listeners.push(f) } },
    identity: {
      getRedirectURL: () => "https://rchtch.app/cid-return",
      launchWebAuthFlow: async ({ url }) => {
        authUrls.push(url);
        throw new Error("user closed the window");
      },
    },
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    tabs: {
      create: () => {},
      remove: () => {},
      onUpdated: { addListener: () => {}, removeListener: () => {} },
      onRemoved: { addListener: () => {}, removeListener: () => {} },
    },
  };
  return { chrome, listeners, authUrls };
}

/** Loads a fresh copy of the background script and returns its message listener. */
async function load(fake) {
  globalThis.chrome = fake.chrome;
  counter += 1;
  const { SIGN_IN_MESSAGE } = await import(`../Resources/src/safari-shim.js?bg=${counter}`);
  await import(`../Resources/src/safari-background.js?case=${counter}`);
  assert.equal(fake.listeners.length, 1, "the background script registers exactly one message listener");
  return { listener: fake.listeners[0], SIGN_IN_MESSAGE };
}

/** Lets the signIn promise settle and any stray rejection surface. */
const tick = () => new Promise((r) => setTimeout(r, 20));

test("ignores messages that are not the Safari sign-in request", async () => {
  const fake = fakeChrome();
  const { listener } = await load(fake);

  assert.equal(listener(null), false);
  assert.equal(listener({}), false);
  assert.equal(listener({ type: "something-else", create: true }), false);
  await tick();
  assert.equal(fake.authUrls.length, 0, "no sign-in may start for an unrelated message");
});

test("a sign-in request opens Cumulus ID without the create prompt", async () => {
  const fake = fakeChrome();
  const { listener, SIGN_IN_MESSAGE } = await load(fake);

  const replied = listener({ type: SIGN_IN_MESSAGE, create: false });
  assert.equal(replied, false, "the listener must not keep the message channel open");
  await tick();

  assert.equal(fake.authUrls.length, 1);
  const url = new URL(fake.authUrls[0]);
  assert.equal(url.pathname, "/api/id/authorize");
  assert.equal(url.searchParams.get("client_id"), "architect");
  assert.equal(url.searchParams.get("prompt"), null);
});

test("a create request passes prompt=create to Cumulus ID", async () => {
  const fake = fakeChrome();
  const { listener, SIGN_IN_MESSAGE } = await load(fake);

  listener({ type: SIGN_IN_MESSAGE, create: true });
  await tick();

  assert.equal(fake.authUrls.length, 1);
  assert.equal(new URL(fake.authUrls[0]).searchParams.get("prompt"), "create");
});

test("a failed or cancelled sign-in is swallowed, not left as an unhandled rejection", async () => {
  const fake = fakeChrome();
  const { listener, SIGN_IN_MESSAGE } = await load(fake);

  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on("unhandledRejection", onUnhandled);
  try {
    listener({ type: SIGN_IN_MESSAGE });
    await tick();
    assert.equal(fake.authUrls.length, 1, "the sign-in did start");
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});
