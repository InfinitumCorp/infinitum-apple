import { ApiError, DEFAULT_BASE, createClient, runLabel } from "./api.js";
import { SIGNED_OUT, session, signIn as cidSignIn, signInIssuer } from "./cid.js";
import { SIGN_IN_FAILED, approvalView, createDrafts, createKeeper, createNotice, createRefresher, createStart, modeFields, modeName, nextMode, refreshPlan, runView, singleFlight, tabStartUrl, takeSignInFailure } from "./panel-logic.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) node.append(c);
  return node;
};

let client = createClient();

async function loadClient() {
  const token = (await session())?.token || "";
  client = createClient({ base: DEFAULT_BASE, token });
  return token;
}

function drawNotice(err) {
  const box = $("notice");
  box.replaceChildren();
  box.hidden = !err;
  if (!err) return;
  const runs = $("runs");
  if (runs.querySelector(".empty")) runs.replaceChildren(el("li", { className: "empty", textContent: "Not connected." }));
  box.className = "notice" + (err.kind === "http" || err.kind === "network" ? " bad" : "");
  box.append(el("p", { textContent: err.message }));
  if (err.kind === "signin") {
    box.append(el("p", {}, el("button", { className: "btn primary", type: "button", textContent: "Sign in at rchtch.app", onclick: signIn })));
    box.append(el("p", { className: "small muted", textContent: "After signing in, come back and press Refresh." }));
  } else if (err.kind === "token") {
    // One sign-in at a time: finding a reachable server takes a moment, so a second click is likely.
    const go = (create) => () => once("signin", async () => {
      try {
        await cidSignIn({ create, findIssuer: signInIssuer });
        await loadClient();
        notice.set(null);
        await refresh();
      } catch (e) {
        notice.set(new ApiError("http", e.message || String(e)));
      }
    });
    box.append(el("p", { className: "row" },
      el("button", { className: "btn primary", type: "button", textContent: "Sign in with Cumulus ID", onclick: go(false) }),
      el("button", { className: "btn", type: "button", textContent: "Create a Cumulus ID", onclick: go(true) })));
  }
}

const notice = createNotice(drawNotice);
const apiError = (err) => (err instanceof ApiError ? err : new ApiError("http", String(err?.message || err)));

function signIn() {
  chrome.tabs.create({ url: DEFAULT_BASE + "/" });
}

function guard(fn) {
  return async (...args) => {
    try {
      notice.set(null);
      return await fn(...args);
    } catch (err) {
      notice.set(apiError(err));
    }
  };
}

// A button that changes something on the server: one request per key until it and the redraw finish.
const once = singleFlight();
const action = (key, fn) => {
  const run = guard(fn);
  return () => once(key, run);
};

// Keep a half-written comment or note: skip redrawing a list while one of its inputs has focus.
const typingIn = (id) => document.activeElement?.tagName === "INPUT" && $(id).contains(document.activeElement);

const refresh = createRefresher({
  load: () => Promise.all([client.runs(15), client.approvals()]),
  render: (lists) => {
    const plan = refreshPlan(...lists);
    notice.refreshed();
    if (!typingIn("runs")) renderRuns(plan.runs);
    if (!typingIn("approvals")) renderApprovals(plan.approvals);
    $("approvals-section").hidden = !plan.showApprovals;
    return plan.poll;
  },
  fail: (err) => notice.refreshFailed(apiError(err)),
  // Signed out or expired: no sessions or Approve buttons stay up, even while a box has focus.
  forget: () => {
    $("runs").replaceChildren(el("li", { className: "empty", textContent: "Not connected." }));
    $("approvals").replaceChildren();
    $("approvals-section").hidden = true;
  },
});

// Unsent comments and notes survive the lists being redrawn (panel-logic.js).
const drafts = createDrafts();

function renderRuns(runs) {
  const list = $("runs");
  list.replaceChildren();
  if (!runs.length) return list.append(el("li", { className: "empty", textContent: "No runs yet." }));
  for (const run of runs) {
    const view = runView(run);
    const open = el("a", { href: `${DEFAULT_BASE}/`, title: `Run ${run.id}: open the Podium`, target: "_blank", rel: "noopener", textContent: runLabel(run) });
    const meta = el("div", { className: "row small" },
      el("span", { className: `status ${view.statusClass}`, textContent: view.statusText }),
      el("span", { className: "muted", textContent: view.when }));
    const item = el("li", {}, open, meta);
    if (view.error) item.append(el("div", { className: "small status failed", textContent: view.error }));
    if (view.summary) item.append(el("div", { className: "small muted", textContent: view.summary }));
    if (view.waiting) {
      item.append(el("ol", { className: "small" }, ...view.steps.map((title) => el("li", { textContent: title }))));
      item.append(el("button", { className: "btn primary", type: "button", textContent: "Approve plan", onclick: action(`perform:${run.id}`, async () => { await client.perform(run.id); await refresh(); }) }));
    }
    if (view.cancellable) {
      item.append(el("button", { className: "btn", type: "button", textContent: "Cancel", onclick: action(`cancel:${run.id}`, async () => { await client.cancel(run.id); await refresh(); }) }));
    }
    if (view.commentable) {
      // Comments reach a performing run on its next turn, without stopping it.
      const key = `comment:${run.id}`;
      const box = drafts.bind(key, el("input", { className: "input", placeholder: "Comment for Architect" }));
      const send = action(key, async () => {
        const typed = box.value;
        await client.comment(run.id, typed);
        drafts.sent(key, typed);
        await refresh();
      });
      box.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); send(); } });
      item.append(el("div", { className: "row" }, box, el("button", { className: "btn", type: "button", textContent: "Send", onclick: send })));
    }
    list.append(item);
  }
}

function renderApprovals(approvals) {
  const list = $("approvals");
  list.replaceChildren();
  for (const a of approvals) {
    const view = approvalView(a);
    const note = drafts.bind(`note:${a.id}`, el("input", { className: "input", placeholder: "Note (optional)" }));
    // Approve and Decline share a key, so only the first answer is sent.
    const decide = (ok) => action(`decide:${a.id}`, async () => { await client.decide(a.id, ok, note.value.trim()); await refresh(); });
    list.append(el("li", {},
      el("div", { textContent: view.reason }),
      view.detail ? el("div", { className: "small muted", textContent: view.detail }) : null,
      view.input ? el("pre", { textContent: view.input }) : null,
      view.decidable ? el("div", { className: "field" }, note) : null,
      view.decidable ? el("div", { className: "row" },
        el("button", { className: "btn primary", type: "button", textContent: "Approve", onclick: decide(true) }),
        el("button", { className: "btn", type: "button", textContent: "Decline", onclick: decide(false) })) : null));
  }
}

// The unsent message survives the popup closing (panel-logic.js).
const keeper = createKeeper({ store: chrome.storage.session, goal: $("goal"), startUrl: $("start-url"), sameSite: $("same-site") });
for (const id of ["goal", "start-url"]) $(id).addEventListener("input", keeper.save);
$("same-site").addEventListener("change", keeper.save);

function applyDraft(draft) {
  if (!draft) return;
  $("goal").value = draft.goal || "";
  $("start-url").value = draft.startUrl || "";
  $("goal").focus();
  keeper.save();
  chrome.storage.session.remove("draft");
}

// Modes (panel-logic.js): Shift+Tab in the message box cycles them.
chrome.storage.local.get("mode").then(({ mode }) => { if (mode === modeName(mode)) $("mode").value = mode; });
$("mode").addEventListener("change", () => chrome.storage.local.set({ mode: $("mode").value }));
$("goal").addEventListener("keydown", (e) => {
  if (e.key === "Tab" && e.shiftKey) {
    e.preventDefault();
    $("mode").value = nextMode($("mode").value);
    $("mode").dispatchEvent(new Event("change"));
  } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("new-run").requestSubmit();
  }
});

// guard goes around the whole action, so a failed start keeps what was typed.
const start = guard(createStart({
  fields: { goal: $("goal"), startUrl: $("start-url") },
  send: (typed) => client.start({ ...typed, ...modeFields($("mode").value), sameSite: $("same-site").checked }),
  // Forget a sent message at once, so reopening the panel can't offer it again.
  after: async (run) => { await keeper.save(); if (run?.id) await refresh(); },
  setBusy: (busy) => { $("start").disabled = busy; },
}));

$("new-run").addEventListener("submit", (e) => {
  e.preventDefault();
  start();
});

$("use-tab").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const url = tabStartUrl(tab?.url);
  if (!url) return;
  $("start-url").value = url;
  keeper.save();
});
$("refresh").addEventListener("click", () => {
  notice.set(null);
  refresh();
});

// Why the background's sign-in failed (Safari), shown with the sign-in buttons.
async function showSignInFailure(signedIn) {
  const message = await takeSignInFailure(chrome.storage.session);
  if (message && !signedIn) notice.set(new ApiError("token", message));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (changes[SIGN_IN_FAILED]?.newValue) loadClient().then(showSignInFailure);
  if (area === "session" && changes.draft?.newValue) applyDraft(changes.draft.newValue);
  if (area === "local" && changes[SIGNED_OUT]) keeper.forget();
  if (area === "local" && changes.cid) loadClient().then(refresh);
});

(async () => {
  const token = await loadClient();
  await keeper.restore();
  const { draft } = await chrome.storage.session.get("draft");
  applyDraft(draft);
  await refresh();
  // After the first refresh, so its "sign in" notice doesn't cover the reason.
  await showSignInFailure(token);
})();
