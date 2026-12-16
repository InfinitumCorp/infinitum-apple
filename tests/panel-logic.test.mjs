// :\ARCHITECT\ panel helpers (panel-logic.js): modes, refresh/polling decisions, "Use this tab".
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_MODE,
  MODES,
  asList,
  createKeeper,
  createStart,
  modeFields,
  modeName,
  noteSignInFailure,
  takeSignInFailure,
  nextMode,
  refreshPlan,
  runBusy,
  singleFlight,
  tabStartUrl,
  createDrafts,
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

import { runView, runWhen, statusToken } from "../Extensions/Architect/Resources/src/panel-logic.js";
import { runLabel } from "../Extensions/Architect/Resources/src/api.js";

test("statusToken only passes a single safe class token", () => {
  assert.equal(statusToken({ status: "performing" }), "performing");
  assert.equal(statusToken({ status: "awaiting_approval" }), "awaiting_approval");
  for (const status of [undefined, null, 3, "", "failed extra", "x\" onclick", "FAILED", "a".repeat(41)]) {
    assert.equal(statusToken({ status }), "unknown", String(status));
  }
  assert.equal(statusToken(null), "unknown");
});

test("runWhen falls back from updatedAt to createdAt and never shows Invalid Date", () => {
  const iso = (d) => d.toISOString();
  assert.equal(runWhen({ updatedAt: "2026-12-13T00:00:00Z" }, iso), "2026-12-13T00:00:00.000Z");
  assert.equal(runWhen({ updatedAt: "nonsense", createdAt: "2026-12-12T00:00:00Z" }, iso), "2026-12-12T00:00:00.000Z");
  assert.equal(runWhen({}, iso), "");
  assert.equal(runWhen({ updatedAt: {}, createdAt: "bad" }, iso), "");
});

test("runView survives a misbehaving run and never widens actions", () => {
  const view = runView({ id: 1, status: { evil: true }, error: { x: 1 }, verdict: { summary: 7 }, score: { steps: "nope" } });
  assert.equal(view.status, "unknown");
  assert.equal(view.statusText, "unknown");
  assert.equal(view.when, "");
  assert.equal(view.error, "");
  assert.equal(view.summary, "");
  assert.deepEqual(view.steps, []);
  assert.equal(view.cancellable, false);
  assert.equal(view.commentable, false);
});

test("runView shapes plan review, busy and finished runs", () => {
  const waiting = runView({ status: "composed", planReview: { required: true }, score: { steps: [{ title: " Open\n page " }, null, { title: 5 }, { title: "Fill form" }] } });
  assert.equal(waiting.statusClass, "awaiting_approval");
  assert.equal(waiting.statusText, "plan review");
  assert.deepEqual(waiting.steps, ["Open page", "Fill form"]);
  assert.equal(waiting.cancellable, false);
  assert.equal(waiting.commentable, true);

  const busy = runView({ status: "performing", error: "  boom  " });
  assert.equal(busy.statusText, "performing");
  assert.equal(busy.error, "boom");
  assert.equal(busy.cancellable, true);
  assert.equal(busy.commentable, true);

  const done = runView({ status: "handed_off", verdict: { summary: "ok" } });
  assert.equal(done.statusText, "handed off");
  assert.equal(done.summary, "ok");
  assert.equal(done.cancellable, false);
  assert.equal(done.commentable, false);
});

test("runLabel only uses string goals", () => {
  assert.equal(runLabel({ score: { goal: { toString: () => "x" } } }), "(no goal)");
  assert.equal(runLabel({ score: { goal: 42, summary: "Book a table" } }), "Book a table");
  assert.equal(runLabel({ score: { goal: "a\n b" } }), "a b");
  assert.equal(runLabel({ score: { goal: "g".repeat(120) } }).length, 90);
});

test("approvalView keeps well-formed approvals as before", async () => {
  const { approvalView } = await import("../Extensions/Architect/Resources/src/panel-logic.js");
  const view = approvalView({ id: "ap_1", reason: "Submit the form?", tool: "click", risk: "high", input: { selector: "#go" } });
  assert.equal(view.reason, "Submit the form?");
  assert.equal(view.detail, "click · high");
  assert.equal(view.input, JSON.stringify({ selector: "#go" }, null, 2));
  assert.equal(view.decidable, true);
  assert.equal(approvalView({ id: 7, reason: "x", tool: "type" }).detail, "type");
  assert.equal(approvalView({ id: 7, reason: "x" }).input, "");
});

test("approvalView tolerates non-string fields and huge inputs", async () => {
  const { approvalView } = await import("../Extensions/Architect/Resources/src/panel-logic.js");
  const odd = approvalView({ id: "a", reason: { html: "<b>" }, tool: ["click"], risk: 5 });
  assert.equal(odd.reason, "Architect is asking before it acts.");
  assert.equal(odd.detail, "");
  assert.equal(approvalView({ id: "a", reason: "  two\n lines ", tool: "t", risk: { x: 1 } }).reason, "two lines");
  assert.equal(approvalView({ id: "a", tool: "t", risk: { x: 1 } }).detail, "t");
  const big = approvalView({ id: "a", input: "x".repeat(10000) }).input;
  assert.ok(big.length <= 4002 && big.endsWith("…"));
  assert.equal(approvalView({ id: "a", input: 10n }).input, "(input could not be shown)");
  assert.doesNotThrow(() => approvalView(null));
  assert.doesNotThrow(() => approvalView("nope"));
});

test("approvalView only offers Approve/Decline with a usable id", async () => {
  const { approvalView } = await import("../Extensions/Architect/Resources/src/panel-logic.js");
  for (const id of [undefined, null, "", "   ", {}, [], -1, 1.5, "x".repeat(201), ".", ".."]) {
    assert.equal(approvalView({ id, reason: "r" }).decidable, false, String(id));
  }
  assert.equal(approvalView({ id: 0 }).decidable, true);
});

test("a second click on the same action is ignored until the first request finishes", async () => {
  const once = singleFlight();
  const sent = [];
  let finish;
  const first = once("decide:a1", () => new Promise((resolve) => { sent.push("approve"); finish = resolve; }));
  assert.equal(await once("decide:a1", async () => sent.push("decline")), false);
  assert.equal(await once("decide:a2", async () => sent.push("other")), true);
  finish();
  assert.equal(await first, true);
  assert.deepEqual(sent, ["approve", "other"]);
  assert.equal(await once("decide:a1", async () => sent.push("again")), true);
});

test("a failed request frees its action so it can be tried again", async () => {
  const once = singleFlight();
  await assert.rejects(once("perform:r1", async () => { throw new Error("offline"); }), /offline/);
  assert.equal(await once("perform:r1", async () => {}), true);
});

/** A refresher over loads the test settles by hand, with a fake timer. */
async function refresher() {
  const { createRefresher } = await import("../Extensions/Architect/Resources/src/panel-logic.js");
  const loads = [];
  const drawn = [];
  const failed = [];
  const forgotten = [];
  const timers = new Map();
  let ids = 0;
  const refresh = createRefresher({
    load: () => new Promise((resolve, reject) => loads.push({ resolve, reject })),
    render: (data) => {
      drawn.push(data.name);
      return data.poll;
    },
    fail: (error) => failed.push(error.message),
    forget: () => forgotten.push(drawn.length),
    setTimer: (fn, ms) => {
      timers.set(++ids, { fn, ms });
      return ids;
    },
    clearTimer: (id) => timers.delete(id),
  });
  /** Fires the one waiting poll and returns how long it was set to wait. */
  const tick = () => {
    assert.equal(timers.size, 1);
    const [[id, { fn, ms }]] = timers;
    timers.delete(id);
    fn();
    return ms;
  };
  return { refresh, loads, drawn, failed, forgotten, timers, tick };
}

test("a refresh that needs sign-in forgets the lists; other failures and overtaken answers keep them", async () => {
  const { refresh, loads, forgotten } = await refresher();
  const failWith = async (kind) => {
    const done = refresh();
    loads.at(-1).reject(Object.assign(new Error(kind), { kind }));
    await done;
  };
  for (const kind of ["network", "server", "http"]) await failWith(kind);
  assert.equal(forgotten.length, 0);
  await failWith("token");
  await failWith("signin");
  assert.equal(forgotten.length, 2);

  const older = refresh();
  const newer = refresh();
  loads.at(-1).resolve({ name: "new account", poll: false });
  loads.at(-2).reject(Object.assign(new Error("token"), { kind: "token" }));
  await Promise.all([older, newer]);
  assert.equal(forgotten.length, 2);
});

test("an older refresh that answers late never draws over a newer one", async () => {
  const { refresh, loads, drawn, failed, timers } = await refresher();
  const older = refresh();
  let olderDone = false;
  older.then(() => { olderDone = true; });
  const newer = refresh();
  loads[0].resolve({ name: "stale", poll: true });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(drawn, []);
  assert.equal(olderDone, false, "the overtaken call waits for the newer answer");
  loads[1].resolve({ name: "fresh", poll: true });
  await Promise.all([older, newer]);
  assert.deepEqual(drawn, ["fresh"]);
  assert.equal(timers.size, 1);

  const stale = refresh();
  const latest = refresh();
  loads[3].resolve({ name: "latest", poll: false });
  await latest;
  loads[2].reject(new Error("old failure"));
  await stale;
  assert.deepEqual(failed, []);
  assert.equal(timers.size, 0);
});

test("a failed poll is retried with a growing, capped wait", async () => {
  const { refresh, loads, failed, timers, tick } = await refresher();
  const first = refresh();
  loads[0].resolve({ name: "a", poll: true });
  await first;
  const waits = [tick()];
  for (let i = 1; i <= 6; i++) {
    loads[i].reject(Object.assign(new Error("offline"), { kind: "network" }));
    await new Promise((r) => setTimeout(r, 0));
    waits.push(tick());
  }
  assert.deepEqual(waits, [3000, 3000, 6000, 12000, 24000, 30000, 30000]);
  loads[7].resolve({ name: "b", poll: true });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(tick(), 3000);
  assert.equal(failed.length, 6);
  loads[8].reject(Object.assign(new Error("signed out"), { kind: "token" }));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(timers.size, 0, "no retries while sign-in is needed");
});

test("a failed refresh with nothing running is not retried", async () => {
  const { refresh, loads, failed, timers } = await refresher();
  const first = refresh();
  loads[0].reject(new Error("offline"));
  await first;
  assert.deepEqual(failed, ["offline"]);
  assert.equal(timers.size, 0);
});

test("a good poll clears its own error but keeps the error from an action", async () => {
  const { createNotice } = await import("../Extensions/Architect/Resources/src/panel-logic.js");
  let shown = null;
  const notice = createNotice((error) => { shown = error?.message ?? null; });
  notice.refreshFailed({ kind: "network", message: "offline" });
  notice.refreshed();
  assert.equal(shown, null);
  notice.set({ kind: "network", message: "may have gone through" });
  notice.refreshFailed({ kind: "network", message: "offline" });
  notice.refreshed();
  assert.equal(shown, "may have gone through");
  notice.refreshFailed({ kind: "token", message: "sign in" });
  assert.equal(shown, "sign in");
  notice.refreshed();
  assert.equal(shown, null);
  notice.set({ kind: "http", message: "refused" });
  notice.set(null);
  assert.equal(shown, null);
});

function starter(send) {
  const fields = { goal: { value: "Book a table" }, startUrl: { value: "https://example.com/" } };
  const busy = [];
  const after = [];
  const start = createStart({ fields, send, after: async (run) => { after.push(run); }, setBusy: (b) => busy.push(b) });
  return { fields, busy, after, start };
}

test("a second submit while a run is starting sends nothing", async () => {
  const sent = [];
  let answer;
  const { fields, busy, after, start } = starter((typed) => {
    sent.push(typed);
    return new Promise((resolve) => { answer = resolve; });
  });
  const first = start();
  assert.equal(await start(), false);
  assert.deepEqual(sent, [{ goal: "Book a table", startUrl: "https://example.com/" }]);
  answer({ id: "r1" });
  assert.equal(await first, true);
  assert.deepEqual(after, [{ id: "r1" }]);
  assert.deepEqual([fields.goal.value, fields.startUrl.value], ["", ""]);
  assert.deepEqual(busy, [true, false]);
});

test("text typed while a run is starting is kept", async () => {
  let answer;
  const { fields, start } = starter(() => new Promise((resolve) => { answer = resolve; }));
  const first = start();
  fields.goal.value = "The next goal";
  answer({ id: "r1" });
  await first;
  assert.deepEqual([fields.goal.value, fields.startUrl.value], ["The next goal", ""]);
});

test("a failed start keeps what was typed and can be tried again", async () => {
  let calls = 0;
  const { fields, busy, after, start } = starter(async () => {
    if (++calls === 1) throw new Error("offline");
    return { id: "r2" };
  });
  await assert.rejects(start(), /offline/);
  assert.equal(fields.goal.value, "Book a table");
  assert.deepEqual(after, []);
  assert.deepEqual(busy, [true, false]);
  assert.equal(await start(), true);
  assert.equal(fields.goal.value, "");
});

function keeperFor(data = {}) {
  const store = {
    get: async (key) => (key in data ? { [key]: structuredClone(data[key]) } : {}),
    set: async (values) => { Object.assign(data, structuredClone(values)); },
    remove: async (key) => { delete data[key]; },
  };
  const form = () => ({ goal: { value: "" }, startUrl: { value: "" }, sameSite: { checked: false } });
  const open = () => {
    const fields = form();
    return { fields, keeper: createKeeper({ store, ...fields }) };
  };
  return { data, open };
}

test("an unsent message comes back after the panel is closed and reopened", async () => {
  const { open } = keeperFor();
  const before = open();
  before.fields.goal.value = "Book a table";
  before.fields.startUrl.value = "https://example.com/";
  before.fields.sameSite.checked = true;
  await before.keeper.save();
  const after = open();
  await after.keeper.restore();
  assert.deepEqual(after.fields, { goal: { value: "Book a table" }, startUrl: { value: "https://example.com/" }, sameSite: { checked: true } });
});

test("a sent or erased message is forgotten", async () => {
  const { data, open } = keeperFor();
  const { fields, keeper } = open();
  fields.goal.value = "Book a table";
  await keeper.save();
  fields.goal.value = "";
  await keeper.save();
  assert.deepEqual(data, {});
});

test("forget empties the form and the kept copy", async () => {
  const { data, open } = keeperFor();
  const { fields, keeper } = open();
  fields.goal.value = "Pay the invoice";
  fields.startUrl.value = "https://example.com/";
  await keeper.save();
  await keeper.forget();
  assert.equal(fields.goal.value, "");
  assert.equal(fields.startUrl.value, "");
  assert.deepEqual(data, {});
});

test("restoring never overwrites text already in the form, and storage errors are harmless", async () => {
  const { open } = keeperFor({ typed: { goal: "old", startUrl: "https://old.example/", sameSite: true } });
  const { fields, keeper } = open();
  fields.goal.value = "new";
  await keeper.restore();
  assert.deepEqual(fields, { goal: { value: "new" }, startUrl: { value: "" }, sameSite: { checked: false } });

  const broken = async () => { throw new Error("no storage"); };
  const failing = createKeeper({ store: { get: broken, set: broken, remove: broken }, ...fields });
  await failing.restore();
  await failing.save();
  assert.equal(fields.goal.value, "new");
});

test("a comment or note typed before a redraw is still in the new box", () => {
  const drafts = createDrafts();
  const first = drafts.bind("comment:a", { value: "" });
  first.value = "use the other account";
  const second = drafts.bind("comment:a", { value: "" });
  assert.equal(second.value, "use the other account");
  // Each run and approval keeps its own text.
  assert.equal(drafts.bind("comment:b", { value: "" }).value, "");
  assert.equal(drafts.bind("note:a", { value: "" }).value, "");
  // Emptying the box by hand is remembered too.
  second.value = "";
  assert.equal(drafts.bind("comment:a", { value: "" }).value, "");
});

test("a sent comment is cleared from the box now on screen, newer text is kept", () => {
  const drafts = createDrafts();
  drafts.bind("comment:a", { value: "" }).value = "stop after step 2";
  const redrawn = drafts.bind("comment:a", { value: "" });
  drafts.sent("comment:a", "stop after step 2");
  assert.equal(redrawn.value, "");
  assert.equal(drafts.bind("comment:a", { value: "" }).value, "");

  const box = drafts.bind("comment:a", { value: "" });
  box.value = "and one more thing";
  drafts.sent("comment:a", "stop after step 2");
  assert.equal(box.value, "and one more thing");
  drafts.sent("comment:unknown", "x");
});

test("a failed background sign-in is shown once, and only while it is recent", async () => {
  const data = {};
  const store = {
    get: async (key) => ({ [key]: data[key] }),
    set: async (values) => void Object.assign(data, values),
    remove: async (key) => void delete data[key],
  };
  assert.equal(await takeSignInFailure(store), "");
  await noteSignInFailure(store, new Error("Cumulus ID said\ninvalid_grant."), 1000);
  assert.equal(await takeSignInFailure(store, 2000), "Cumulus ID said invalid_grant.");
  assert.equal(await takeSignInFailure(store, 2000), "");
  await noteSignInFailure(store, new TypeError("Load failed"), 1000);
  assert.match(await takeSignInFailure(store, 2000), /reach Cumulus ID/);
  await noteSignInFailure(store, undefined, 1000);
  assert.match(await takeSignInFailure(store, 2000), /didn't finish/);
  await noteSignInFailure(store, new Error("old"), 1000);
  assert.equal(await takeSignInFailure(store, 1000 + 11 * 60_000), "");
  assert.deepEqual(data, {});
});

test("broken storage never breaks the panel", async () => {
  const broken = async () => {
    throw new Error("no storage");
  };
  assert.equal(await takeSignInFailure({ get: broken, remove: broken }), "");
});
