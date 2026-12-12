// :\ARCHITECT\ panel helpers (panel-logic.js): modes, refresh/polling decisions, "Use this tab".
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_MODE,
  MODES,
  asList,
  modeFields,
  modeName,
  nextMode,
  refreshPlan,
  runBusy,
  tabStartUrl,
} from "../Extensions/Architect/Resources/src/panel-logic.js";
import { AUTONOMY, REVIEW } from "../Extensions/Architect/Resources/src/api.js";

test("every mode maps to a valid autonomy and review", () => {
  for (const [name, fields] of Object.entries(MODES)) {
    assert.ok(AUTONOMY.includes(fields.autonomy), name);
    assert.ok(REVIEW.includes(fields.review), name);
  }
  assert.ok(Object.isFrozen(MODES) && Object.isFrozen(MODES.auto));
});

test("unknown or tampered modes fall back to ask-before-acting, never autopilot", () => {
  for (const bad of [undefined, null, "", "AUTO", "__proto__", "constructor", "toString", 7, {}]) {
    assert.equal(modeName(bad), DEFAULT_MODE);
    assert.deepEqual(modeFields(bad), { autonomy: "accompaniment", review: "agent_decides" });
  }
  assert.deepEqual(modeFields("auto"), { autonomy: "autopilot", review: "always_proceed" });
  const copy = modeFields("plan");
  copy.autonomy = "autopilot";
  assert.equal(MODES.plan.autonomy, "accompaniment");
});

test("Shift+Tab cycles modes and wraps", () => {
  assert.equal(nextMode("ask"), "plan");
  assert.equal(nextMode("plan"), "auto");
  assert.equal(nextMode("auto"), "rehearse");
  assert.equal(nextMode("rehearse"), "ask");
  assert.equal(nextMode("bogus"), "plan");
});

test("asList and runBusy", () => {
  assert.deepEqual(asList(null), []);
  assert.deepEqual(asList({ length: 2 }), []);
  assert.deepEqual(asList([null, 1, "x", { id: 1 }]), [{ id: 1 }]);
  assert.equal(runBusy({ status: "performing" }), true);
  assert.equal(runBusy({ status: "composed" }), false);
  assert.equal(runBusy({ status: "succeeded" }), false);
  assert.equal(runBusy(null), false);
});

test("refreshPlan: poll while runs move or approvals wait; show approvals for plan review", () => {
  const idle = refreshPlan([{ id: "a", status: "succeeded" }], []);
  assert.equal(idle.poll, false);
  assert.equal(idle.showApprovals, false);

  assert.equal(refreshPlan([{ id: "b", status: "performing" }], []).poll, true);
  const pending = refreshPlan([], [{ id: "p", reason: "Pay?" }]);
  assert.equal(pending.poll, true);
  assert.equal(pending.showApprovals, true);

  const review = refreshPlan([{ id: "c", status: "awaiting_approval", review: "request_review", score: { steps: [] } }], []);
  assert.equal(review.runs.length, 1);

  const junk = refreshPlan({ error: "x" }, "nope");
  assert.deepEqual(junk, { runs: [], approvals: [], showApprovals: false, poll: false });
});

test("Use this tab keeps only credential-free http(s) addresses without the fragment", () => {
  assert.equal(tabStartUrl("https://example.com/a?b=1#top"), "https://example.com/a?b=1");
  assert.equal(tabStartUrl("http://example.com/"), "http://example.com/");
  for (const bad of [undefined, "", "chrome://extensions", "file:///etc/passwd", "javascript:alert(1)",
    "https://user:pw@example.com/", "https://" + "a".repeat(2100) + ".com/"]) {
    assert.equal(tabStartUrl(bad), "", String(bad).slice(0, 40));
  }
});
