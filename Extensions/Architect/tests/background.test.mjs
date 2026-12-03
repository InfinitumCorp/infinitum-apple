// Tests for the Architect service worker in Resources/src/background.js (the context menu and the side panel).
// Run from the repo root with: node --test Extensions/Architect/tests/background.test.mjs
// No browser: one fake `chrome` global records the menu, panel and storage calls. background.js registers
// its listeners at import time, so it is imported once; each test clears the recorded calls.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

const rec = { menus: [], opened: [], stored: [], behavior: [], removed: 0 };
let onInstalled;
let onClicked;
let openImpl;

function resetRecords() {
  rec.menus.length = 0;
  rec.opened.length = 0;
  rec.stored.length = 0;
  rec.behavior.length = 0;
  rec.removed = 0;
  openImpl = () => Promise.resolve();
}

function fakeChrome() {
  return {
    runtime: {
      onMessage: { addListener: () => {} },
      onInstalled: { addListener: (f) => { onInstalled = f; } },
    },
    sidePanel: {
      setPanelBehavior: (opts) => {
        rec.behavior.push(opts);
        return Promise.resolve();
      },
      open: (opts) => {
        rec.opened.push(opts);
        return openImpl();
      },
    },
    contextMenus: {
      removeAll: (cb) => {
        rec.removed += 1;
        cb?.();
      },
      create: (opts) => rec.menus.push(opts),
      onClicked: { addListener: (f) => { onClicked = f; } },
    },
    i18n: { getMessage: (key) => `msg:${key}` },
    storage: {
      session: { set: async (value) => { rec.stored.push(value); } },
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    },
    identity: {
      getRedirectURL: () => "https://rchtch.app/cid-return",
      launchWebAuthFlow: async () => { throw new Error("user closed the window"); },
    },
    tabs: {
      create: () => {},
      remove: () => {},
      onUpdated: { addListener: () => {}, removeListener: () => {} },
      onRemoved: { addListener: () => {}, removeListener: () => {} },
    },
  };
}

globalThis.chrome = fakeChrome();
await import("../Resources/src/background.js");

beforeEach(() => {
  resetRecords();
  globalThis.chrome = fakeChrome();
});

afterEach(() => {
  delete globalThis.chrome;
});

/** Lets any stray rejection surface before the test ends. */
const tick = () => new Promise((r) => setTimeout(r, 20));

test("on install: the action opens the side panel and two menus are created", () => {
  assert.equal(typeof onInstalled, "function");
  onInstalled();

  assert.deepEqual(rec.behavior, [{ openPanelOnActionClick: true }]);
  assert.equal(rec.removed, 1, "old menus are removed before the new ones are created");
  assert.deepEqual(rec.menus, [
    { id: "architect-selection", title: "msg:menu_selection", contexts: ["selection"] },
    { id: "architect-page", title: "msg:menu_page", contexts: ["page"] },
  ]);
});

test("selection menu: the selected text becomes the draft goal, with the page it came from", async () => {
  const before = Date.now();
  onClicked(
    { menuItemId: "architect-selection", selectionText: "  summarise the quarterly report  ", pageUrl: "https://a.test/p" },
    { windowId: 7, url: "https://a.test/tab", title: "Quarterly" },
  );

  assert.deepEqual(rec.opened, [{ windowId: 7 }], "the panel opens synchronously, inside the click");
  assert.equal(rec.stored.length, 1);
  const { draft } = rec.stored[0];
  assert.equal(draft.goal, 'summarise the quarterly report\n\n(Selected on "Quarterly" https://a.test/p)');
  assert.equal(draft.startUrl, "https://a.test/p");
  assert.ok(draft.at >= before && draft.at <= Date.now(), "the draft is stamped with the time it was made");
  await tick();
});

test("page menu: the selection is ignored and the page title and URL are used", async () => {
  onClicked(
    { menuItemId: "architect-page", selectionText: "should not be used", pageUrl: "https://a.test/p" },
    { windowId: 3, url: "https://a.test/tab", title: "Docs" },
  );

  assert.equal(rec.stored.length, 1);
  assert.equal(rec.stored[0].draft.goal, 'Work on this page: "Docs".');
  assert.equal(rec.stored[0].draft.startUrl, "https://a.test/p");
  await tick();
});

test("page menu without a page URL in the click falls back to the tab's URL", () => {
  onClicked({ menuItemId: "architect-page" }, { windowId: 3, url: "https://b.test/x", title: "" });

  assert.equal(rec.stored[0].draft.goal, "Work on this page.");
  assert.equal(rec.stored[0].draft.startUrl, "https://b.test/x");
});

test("an unknown menu item does nothing", async () => {
  onClicked({ menuItemId: "someone-else", selectionText: "hi" }, { windowId: 1, url: "https://c.test", title: "C" });
  await tick();

  assert.equal(rec.opened.length, 0);
  assert.equal(rec.stored.length, 0);
});

test("without a window the draft is still stored, but the panel is not opened", () => {
  onClicked({ menuItemId: "architect-selection", selectionText: "hello" }, undefined);

  assert.equal(rec.opened.length, 0);
  assert.equal(rec.stored.length, 1);
  assert.equal(rec.stored[0].draft.goal, "hello");
  assert.equal(rec.stored[0].draft.startUrl, "");
});

test("a refused side-panel open is caught, not left as an unhandled rejection", async () => {
  openImpl = () => Promise.reject(new Error("no user gesture"));
  onClicked({ menuItemId: "architect-page" }, { windowId: 5, url: "https://d.test", title: "D" });
  await tick();

  assert.equal(rec.opened.length, 1);
  assert.equal(rec.stored.length, 1, "the draft is still saved when the panel refuses to open");
});
