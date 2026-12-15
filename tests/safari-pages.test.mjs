// The Safari sign-in stand-in as seen from an extension page (not the background): the popup hands
// the sign-in to the background, the Options tab stays open and finishes it itself.
import assert from "node:assert/strict";
import { test } from "node:test";

const RETURN = "https://rchtch.app/cid-return";
const sent = [];
const opened = [];
const updated = new Set();
const listener = { addListener: (f) => updated.add(f), removeListener: (f) => updated.delete(f) };

globalThis.document = {}; // a page, not the service worker
globalThis.chrome = {
  tabs: {
    onUpdated: listener,
    onRemoved: { addListener: () => {}, removeListener: () => {} },
    create: ({ url }, callback) => {
      opened.push(url);
      callback({ id: opened.length });
    },
    remove: async () => {},
  },
  runtime: { sendMessage: async (message) => void sent.push(message) },
  storage: { local: {} },
};

await import("../Extensions/Architect/Resources/src/safari-shim.js");
const url = "https://id.cumuluscloud.app/api/id/authorize?prompt=create";
const launch = () => chrome.identity.launchWebAuthFlow({ url });
const at = (pathname) => (globalThis.location = { pathname });

test("the popup hands the sign-in to the background", async () => {
  at("/src/panel.html");
  let settled = false;
  launch().finally(() => (settled = true));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(sent, [{ type: "architect-safari-signin", create: true }]);
  assert.equal(opened.length, 0);
  assert.equal(settled, false);
});

test("the Options page runs the sign-in itself and gets the return address", async () => {
  sent.length = 0;
  at("/src/options.html");
  const flow = launch();
  assert.deepEqual(opened, [url]);
  [...updated].forEach((f) => f(1, { url: `${RETURN}?code=abc&state=s` }, {}));
  assert.equal(await flow, `${RETURN}?code=abc&state=s`);
  assert.deepEqual(sent, []);
});

test("only the popup says it hands the sign-in off", () => {
  at("/src/panel.html");
  assert.equal(chrome.identity.handsOff(), true);
  at("/src/options.html");
  assert.equal(chrome.identity.handsOff(), false);
});
