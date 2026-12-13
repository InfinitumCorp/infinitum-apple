import { ApiError, DEFAULT_BASE, createClient, runLabel } from "./api.js";
import { session, signIn as cidSignIn } from "./cid.js";
import { approvalView, modeFields, modeName, nextMode, refreshPlan, runView, singleFlight, tabStartUrl } from "./panel-logic.js";

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) node.append(c);
  return node;
};

let client = createClient();
let timer = 0;

async function loadClient() {
  const token = (await session())?.token || "";
  client = createClient({ base: DEFAULT_BASE, token });
  return token;
}

function showNotice(err) {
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
    const go = (create) => async () => {
      try {
        await cidSignIn({ create });
        await loadClient();
        await refresh();
      } catch (e) {
        showNotice(new ApiError("http", e.message || String(e)));
      }
    };
    box.append(el("p", { className: "row" },
      el("button", { className: "btn primary", type: "button", textContent: "Sign in with Cumulus ID", onclick: go(false) }),
      el("button", { className: "btn", type: "button", textContent: "Create a Cumulus ID", onclick: go(true) })));
  }
}

function signIn() {
  chrome.tabs.create({ url: DEFAULT_BASE + "/" });
}

function guard(fn) {
  return async (...args) => {
    try {
      showNotice(null);
      return await fn(...args);
    } catch (err) {
      showNotice(err instanceof ApiError ? err : new ApiError("http", String(err?.message || err)));
    }
  };
}

// A button that changes something on the server: one request per key until it and the redraw finish.
const once = singleFlight();
const action = (key, fn) => {
  const run = guard(fn);
  return () => once(key, run);
};

const refresh = guard(async () => {
  const plan = refreshPlan(...(await Promise.all([client.runs(15), client.approvals()])));
  // Keep a half-written comment: skip redrawing the list while one of its inputs has focus.
  const typing = document.activeElement?.tagName === "INPUT" && $("runs").contains(document.activeElement);
  if (!typing) renderRuns(plan.runs);
  renderApprovals(plan.approvals);
  clearTimeout(timer);
  $("approvals-section").hidden = !plan.showApprovals;
  if (plan.poll) timer = setTimeout(refresh, 3000);
});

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
      const box = el("input", { className: "input", placeholder: "Comment for Architect" });
      const send = action(`comment:${run.id}`, async () => { await client.comment(run.id, box.value); box.value = ""; await refresh(); });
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
    const note = el("input", { className: "input", placeholder: "Note (optional)" });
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

function applyDraft(draft) {
  if (!draft) return;
  $("goal").value = draft.goal || "";
  $("start-url").value = draft.startUrl || "";
  $("goal").focus();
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

$("new-run").addEventListener("submit", (e) => {
  e.preventDefault();
  const button = $("start");
  button.disabled = true;
  guard(async () => {
    const run = await client.start({
      goal: $("goal").value, startUrl: $("start-url").value, ...modeFields($("mode").value),
      sameSite: $("same-site").checked,
    });
    $("goal").value = "";
    $("start-url").value = "";
    if (run?.id) await refresh();
  })().finally(() => { button.disabled = false; });
});

$("use-tab").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const url = tabStartUrl(tab?.url);
  if (url) $("start-url").value = url;
});
$("refresh").addEventListener("click", () => refresh());

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "session" && changes.draft?.newValue) applyDraft(changes.draft.newValue);
  if (area === "local" && changes.cid) loadClient().then(refresh);
});

(async () => {
  await loadClient();
  const { draft } = await chrome.storage.session.get("draft");
  applyDraft(draft);
  await refresh();
})();
