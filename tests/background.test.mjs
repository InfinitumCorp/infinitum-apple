// :\ARCHITECT\ service worker (background.js), run against a fake chrome.* (no browser, no network).
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import { draftFrom, draftUrl } from "../Extensions/Architect/Resources/src/api.js";

const event = () => {
  const listeners = [];
  return {
    addListener: (f) => listeners.push(f),
    removeListener: (f) => listeners.splice(listeners.indexOf(f), 1),
    emit: (...args) => listeners.map((f) => f(...args)),
  };
};

const calls = { behavior: [], menus: [], opened: [], session: [], removedAll: 0 };
let failStorage = false;

globalThis.chrome = {
  runtime: { onInstalled: event(), onMessage: event() },
  i18n: { getMessage: (key) => `msg:${key}` },
  sidePanel: {
    setPanelBehavior: async (b) => void calls.behavior.push(b),
    open: async (o) => void calls.opened.push(o),
  },
  contextMenus: {
    removeAll: (cb) => {
      calls.removedAll += 1;
      calls.menus.length = 0;
      cb();
    },
    create: (item) => void calls.menus.push(item),
    onClicked: event(),
  },
  storage: {
    local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
    session: {
      set: async (values) => {
        if (failStorage) throw new Error("storage gone");
        calls.session.push(values);
      },
    },
  },
  identity: { getRedirectURL: () => "https://example.invalid/", launchWebAuthFlow: async () => "" },
  tabs: { onUpdated: event(), onRemoved: event(), create: () => {}, remove: async () => {} },
};

await import("../Extensions/Architect/Resources/src/background.js");

const flush = () => new Promise((r) => setTimeout(r, 0));
const click = (info, tab) => chrome.contextMenus.onClicked.emit(info, tab);

beforeEach(() => {
  calls.opened.length = 0;
  calls.session.length = 0;
  failStorage = false;
});

test("install: toolbar opens the panel and both menus are (re)created once", async () => {
  chrome.runtime.onInstalled.emit({ reason: "install" });
  chrome.runtime.onInstalled.emit({ reason: "update" });
  await flush();
  assert.deepEqual(calls.behavior.at(-1), { openPanelOnActionClick: true });
  assert.equal(calls.removedAll, 2);
  assert.deepEqual(
    calls.menus.map(({ id, title, contexts }) => [id, title, contexts]),
    [
      ["architect-selection", "msg:menu_selection", ["selection"]],
      ["architect-page", "msg:menu_page", ["page"]],
    ],
  );
});

test("selection menu stores a draft and opens the panel in the clicked window", async () => {
  const before = Date.now();
  click(
    { menuItemId: "architect-selection", selectionText: "  compare prices  ", pageUrl: "https://shop.example/a#top" },
    { windowId: 7, url: "https://shop.example/a#top", title: "Shop" },
  );
  await flush();
  assert.deepEqual(calls.opened, [{ windowId: 7 }]);
  const { draft } = calls.session[0];
  assert.equal(draft.startUrl, "https://shop.example/a");
  assert.equal(draft.goal, 'compare prices\n\n(Selected on "Shop" https://shop.example/a)');
  assert.ok(draft.at >= before);
});

test("page menu ignores selection text and falls back to the tab address", async () => {
  click({ menuItemId: "architect-page", selectionText: "ignored" }, { windowId: 1, url: "https://b.example/", title: "B" });
  await flush();
  assert.equal(calls.session[0].draft.goal, 'Work on this page: "B".');
  assert.equal(calls.session[0].draft.startUrl, "https://b.example/");
});

test("other menu items do nothing; no window means no panel open", async () => {
  click({ menuItemId: "someone-else" }, { windowId: 1 });
  await flush();
  assert.equal(calls.session.length + calls.opened.length, 0);
  click({ menuItemId: "architect-page", pageUrl: "https://c.example/" }, undefined);
  await flush();
  assert.equal(calls.opened.length, 0);
  assert.equal(calls.session[0].draft.startUrl, "https://c.example/");
});

test("a storage failure is swallowed (no unhandled rejection)", async () => {
  failStorage = true;
  let unhandled = null;
  const onUnhandled = (e) => (unhandled = e);
  process.once("unhandledRejection", onUnhandled);
  click({ menuItemId: "architect-page", pageUrl: "https://d.example/" }, { windowId: 2 });
  await flush();
  await flush();
  process.removeListener("unhandledRejection", onUnhandled);
  assert.equal(unhandled, null);
  assert.deepEqual(calls.opened, [{ windowId: 2 }]);
});

test("drafts only carry plain http(s) page addresses without credentials", () => {
  assert.equal(draftUrl("https://a.example/x?q=1#frag"), "https://a.example/x?q=1");
  assert.equal(draftUrl("http://a.example"), "http://a.example/");
  for (const bad of [
    "file:///etc/passwd",
    "chrome://settings",
    "javascript:alert(1)",
    "data:text/html,hi",
    "https://user:pass@a.example/",
    "https://",
    `https://a.example/${"x".repeat(3000)}`,
    "",
    undefined,
  ]) {
    assert.equal(draftUrl(bad), "", String(bad));
  }
  const d = draftFrom({ selection: "read", pageUrl: "https://user:secret@a.example/", pageTitle: "T" });
  assert.equal(d.startUrl, "");
  assert.equal(d.goal, "read");
  assert.doesNotMatch(d.goal, /secret/);
  const long = draftFrom({ pageTitle: `  a\n\nb ${"t".repeat(500)}`, pageUrl: "file:///x" });
  assert.equal(long.startUrl, "");
  assert.ok(long.goal.startsWith('Work on this page: "a b t'));
  assert.ok(long.goal.length < 240);
});
