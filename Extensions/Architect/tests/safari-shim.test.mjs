// Tests for the Safari stand-ins in Resources/src/safari-shim.js.
// Run from the repo root with: node --test Extensions/Architect/tests/safari-shim.test.mjs
// No browser: a fake `chrome` global records tab and message calls. The shim runs its checks at
// import time, so each test loads a fresh copy of the module (a unique query string) after it has
// set up the globals that case needs.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

const RETURN = "https://rchtch.app/cid-return";
let counter = 0;

afterEach(() => {
  delete globalThis.chrome;
  delete globalThis.document;
});

/** Loads a fresh copy of the shim with the given chrome global (and document, if any). */
async function load(chrome, { page = false } = {}) {
  globalThis.chrome = chrome;
  if (page) globalThis.document = {};
  counter += 1;
  try {
    return await import(`../Resources/src/safari-shim.js?case=${counter}`);
  } finally {
    delete globalThis.document;
  }
}

/** A tab API fake: records created tabs and removed ids, and keeps the listeners that are attached. */
function fakeTabs(tabResult = { id: 7 }) {
  const created = [];
  const removed = [];
  const updated = new Set();
  const gone = new Set();
  const tabs = {
    create(opts, cb) {
      created.push(opts);
      cb(tabResult);
    },
    remove(id) {
      removed.push(id);
    },
    onUpdated: { addListener: (f) => updated.add(f), removeListener: (f) => updated.delete(f) },
    onRemoved: { addListener: (f) => gone.add(f), removeListener: (f) => gone.delete(f) },
  };
  return { tabs, created, removed, updated, gone };
}

/** Resolves to "pending" if the promise has not settled after a short wait. */
async function settledState(promise) {
  return Promise.race([
    promise.then(
      (v) => ({ state: "resolved", value: v }),
      (e) => ({ state: "rejected", value: e }),
    ),
    new Promise((r) => setTimeout(() => r({ state: "pending" }), 20)),
  ]);
}

test("fills in the Chrome-only APIs Safari lacks", async () => {
  const { tabs } = fakeTabs();
  const chrome = { tabs, storage: { local: { id: "local" } } };
  const shim = await load(chrome);

  assert.equal(typeof chrome.sidePanel.open, "function");
  assert.equal(typeof chrome.sidePanel.setPanelBehavior, "function");
  assert.equal(await chrome.sidePanel.open(), undefined);

  assert.equal(typeof chrome.contextMenus.create, "function");
  assert.equal(typeof chrome.contextMenus.onClicked.addListener, "function");
  let cleared = false;
  chrome.contextMenus.removeAll(() => {
    cleared = true;
  });
  assert.equal(cleared, true, "removeAll must call its callback");

  assert.equal(chrome.storage.session, chrome.storage.local, "storage.session falls back to storage.local");

  assert.equal(chrome.identity.getRedirectURL(), RETURN);
  assert.equal(shim.SIGN_IN_MESSAGE, "architect-safari-signin");
});

test("keeps Chrome APIs that already exist", async () => {
  const existingSession = { id: "session" };
  const existingOpen = async () => "mine";
  const existingIdentity = { launchWebAuthFlow: () => "chrome" };
  const chrome = {
    sidePanel: { open: existingOpen, setPanelBehavior: async () => {} },
    contextMenus: { removeAll: (cb) => cb && cb(), create: () => {}, onClicked: { addListener: () => {} } },
    storage: { local: { id: "local" }, session: existingSession },
    identity: existingIdentity,
    tabs: fakeTabs().tabs,
  };
  await load(chrome);

  assert.equal(chrome.sidePanel.open, existingOpen);
  assert.equal(chrome.storage.session, existingSession);
  assert.equal(chrome.identity, existingIdentity);
  assert.equal(chrome.identity.launchWebAuthFlow(), "chrome");
});

test("background sign-in opens Cumulus ID in a tab and resolves with the return address", async () => {
  const fake = fakeTabs();
  const chrome = { tabs: fake.tabs };
  await load(chrome);

  const url = "https://id.cumuluscloud.app/authorize?client_id=x&state=s";
  const pending = chrome.identity.launchWebAuthFlow({ url });

  assert.deepEqual(fake.created, [{ url }]);
  assert.equal(fake.updated.size, 1, "one update listener while the tab is open");
  assert.equal(fake.gone.size, 1, "one close listener while the tab is open");

  // Still on Cumulus ID: nothing happens yet.
  [...fake.updated][0](7, { url: "https://id.cumuluscloud.app/login" }, { url: "" });
  assert.deepEqual(fake.removed, []);

  const back = `${RETURN}?code=abc&state=s`;
  [...fake.updated][0](7, { url: back }, { url: back });
  assert.equal(await pending, back);
  assert.deepEqual(fake.removed, [7], "the return tab is closed");
  assert.equal(fake.updated.size, 0, "update listener is detached");
  assert.equal(fake.gone.size, 0, "close listener is detached");
});

test("the return is read from the tab's address when the update has no url", async () => {
  const fake = fakeTabs();
  const chrome = { tabs: fake.tabs };
  await load(chrome);

  const pending = chrome.identity.launchWebAuthFlow({ url: "https://id.cumuluscloud.app/authorize" });
  const back = `${RETURN}?error=access_denied`;
  [...fake.updated][0](7, {}, { url: back });
  assert.equal(await pending, back);
});

test("an address without a code or error, or on another page, does not finish the sign-in", async () => {
  const fake = fakeTabs();
  const chrome = { tabs: fake.tabs };
  await load(chrome);

  const pending = chrome.identity.launchWebAuthFlow({ url: "https://id.cumuluscloud.app/authorize" });
  const onUpdated = [...fake.updated][0];
  onUpdated(7, { url: `${RETURN}?state=s` }, { url: "" }); // return page without code or error
  onUpdated(7, { url: "https://rchtch.app/other?code=abc" }, { url: "" }); // another page on the site
  onUpdated(7, { url: "https://evil.example/cid-return?code=abc" }, { url: "" }); // another origin
  assert.deepEqual(fake.removed, []);
  assert.equal(fake.updated.size, 1, "still waiting");

  onUpdated(7, { url: `${RETURN}?code=ok` }, { url: "" });
  assert.equal(await pending, `${RETURN}?code=ok`);
});

test("updates for other tabs are ignored", async () => {
  const fake = fakeTabs({ id: 7 });
  const chrome = { tabs: fake.tabs };
  await load(chrome);

  const pending = chrome.identity.launchWebAuthFlow({ url: "https://id.cumuluscloud.app/authorize" });
  const onUpdated = [...fake.updated][0];
  onUpdated(8, { url: `${RETURN}?code=other` }, { url: "" });
  assert.deepEqual(fake.removed, []);
  assert.equal(fake.updated.size, 1);

  onUpdated(7, { url: `${RETURN}?code=mine` }, { url: "" });
  assert.equal(await pending, `${RETURN}?code=mine`);
});

test("closing the sign-in tab before it returns cancels the sign-in", async () => {
  const fake = fakeTabs();
  const chrome = { tabs: fake.tabs };
  await load(chrome);

  const pending = chrome.identity.launchWebAuthFlow({ url: "https://id.cumuluscloud.app/authorize" });
  [...fake.gone][0](99); // another tab closing does nothing
  assert.equal(fake.gone.size, 1);
  [...fake.gone][0](7);
  await assert.rejects(pending, { message: "Sign-in was cancelled." });
  assert.equal(fake.updated.size, 0);
  assert.equal(fake.gone.size, 0);
});

test("a tab that cannot be opened rejects the sign-in", async () => {
  const fake = fakeTabs(null); // the browser gives no tab object
  const chrome = { tabs: fake.tabs };
  await load(chrome);

  await assert.rejects(chrome.identity.launchWebAuthFlow({ url: "https://id.cumuluscloud.app/authorize" }), {
    message: "Sign-in could not open a tab.",
  });
});

test("in a popup, sign-in is handed to the background and the popup waits", async () => {
  const fake = fakeTabs();
  const sent = [];
  const chrome = {
    tabs: fake.tabs,
    extension: { getBackgroundPage: () => ({}) }, // a different global: this is the popup
    runtime: {
      sendMessage(msg) {
        sent.push(msg);
      },
    },
  };
  await load(chrome, { page: true });

  const pending = chrome.identity.launchWebAuthFlow({
    url: "https://id.cumuluscloud.app/authorize?client_id=x&prompt=create",
  });
  assert.deepEqual(sent, [{ type: "architect-safari-signin", create: true }]);
  assert.deepEqual(fake.created, [], "the popup must not open a tab itself");

  const state = await settledState(pending);
  assert.equal(state.state, "pending", "the popup's promise never settles");
});

test("in a popup, a sign-in without prompt=create asks for an ordinary sign-in", async () => {
  const sent = [];
  const chrome = {
    tabs: fakeTabs().tabs,
    extension: { getBackgroundPage: () => ({}) },
    runtime: {
      sendMessage(msg) {
        sent.push(msg);
      },
    },
  };
  await load(chrome, { page: true });

  void chrome.identity.launchWebAuthFlow({ url: "https://id.cumuluscloud.app/authorize?client_id=x" });
  assert.deepEqual(sent, [{ type: "architect-safari-signin", create: false }]);
});
