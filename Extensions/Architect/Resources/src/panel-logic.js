// Pure helpers for the :\ARCHITECT\ panel (panel.js), kept DOM-free so Node can test them.
import { FINAL, draftUrl, planWaiting } from "./api.js";

// Modes, as in the Podium: Shift+Tab in the message box cycles them.
export const MODES = Object.freeze({
  ask: Object.freeze({ autonomy: "accompaniment", review: "agent_decides" }),
  plan: Object.freeze({ autonomy: "accompaniment", review: "request_review" }),
  auto: Object.freeze({ autonomy: "autopilot", review: "always_proceed" }),
  rehearse: Object.freeze({ autonomy: "rehearsal", review: "always_proceed" }),
});
export const DEFAULT_MODE = "ask";

const own = (key) => typeof key === "string" && Object.prototype.hasOwnProperty.call(MODES, key);

/** A known mode name, or the safe default (ask before acting) for anything else. */
export const modeName = (mode) => (own(mode) ? mode : DEFAULT_MODE);

/** The run fields for a mode; unknown or tampered values never widen autonomy. */
export const modeFields = (mode) => ({ ...MODES[modeName(mode)] });

/** The mode after this one, wrapping round (Shift+Tab). */
export function nextMode(mode) {
  const keys = Object.keys(MODES);
  return keys[(keys.indexOf(modeName(mode)) + 1) % keys.length];
}

/**
 * One request at a time per key. A second click while the first is still on its way is ignored, even
 * on a button the 3-second redraw has just rebuilt. Resolves false when ignored.
 */
export function singleFlight() {
  const pending = new Set();
  return async (key, fn) => {
    if (pending.has(key)) return false;
    pending.add(key);
    try {
      await fn();
    } finally {
      pending.delete(key);
    }
    return true;
  };
}

/**
 * The "Start" action. Only one start is sent at a time: Enter in the goal box submits the form even
 * while the Start button is disabled. `fields` maps a name to a form input; after a successful start
 * an input is emptied only if it still holds what was sent, so anything typed meanwhile is kept.
 */
export function createStart({ fields, send, after, setBusy }) {
  const once = singleFlight();
  return () => once("start", async () => {
    setBusy(true);
    try {
      const sent = Object.entries(fields).map(([name, input]) => [name, input, input.value]);
      const result = await send(Object.fromEntries(sent.map(([name, , value]) => [name, value])));
      for (const [, input, value] of sent) if (input.value === value) input.value = "";
      await after(result);
    } finally {
      setBusy(false);
    }
  });
}

/**
 * Keeps the unsent message while the panel is closed: Safari shows it as a popup that closes on any
 * click outside, which would otherwise throw away what was typed. `store` is storage.session, so
 * nothing outlives the browser. `goal` and `startUrl` are form inputs, `sameSite` the checkbox.
 */
export function createKeeper({ store, goal, startUrl, sameSite }) {
  const quietly = async (fn) => {
    try {
      return await fn();
    } catch {
      return undefined; // Storage unavailable: the panel works, it just doesn't remember.
    }
  };
  const save = () => quietly(() => (goal.value || startUrl.value
    ? store.set({ typed: { goal: goal.value, startUrl: startUrl.value, sameSite: sameSite.checked } })
    : store.remove("typed")));
  return {
    save,
    /** Empties the form and the kept copy (sign-out). */
    forget: () => {
      goal.value = "";
      startUrl.value = "";
      return save();
    },
    /** Puts the kept message back, unless something is already in the form. */
    restore: () => quietly(async () => {
      const { typed } = await store.get("typed");
      if (!typed || goal.value || startUrl.value) return;
      if (typeof typed.goal === "string") goal.value = typed.goal;
      if (typeof typed.startUrl === "string") startUrl.value = typed.startUrl;
      if (typeof typed.sameSite === "boolean") sameSite.checked = typed.sameSite;
    }),
  };
}

/**
 * Keeps what was typed in the comment and note boxes, which are rebuilt on every redraw. `bind` gives
 * a new box the text of the one it replaces (same key). `sent` empties the box now on screen, unless
 * something else has been typed since.
 */
export function createDrafts() {
  const boxes = new Map();
  return {
    bind(key, input) {
      const typed = boxes.get(key)?.value;
      if (typed) input.value = typed;
      boxes.set(key, input);
      return input;
    },
    sent(key, value) {
      const box = boxes.get(key);
      if (box && box.value === value) box.value = "";
    },
  };
}

const needsSignIn = (error) => error?.kind === "signin" || error?.kind === "token";

/**
 * The panel's refresh loop. Only the newest request may draw, so a slow older answer can't bring back
 * a button that was already used; an overtaken call resolves when the newer one does. `render` returns
 * true to keep polling. A failed poll is retried, waiting longer each time, unless sign-in is needed;
 * then `forget` takes the lists off screen, so they don't outlive the account that loaded them.
 */
export function createRefresher({ load, render, fail, forget = () => {}, delayMs = 3000, maxDelayMs = 30_000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let latest = 0;
  let current;
  let timer;
  let polling = false;
  let failures = 0;
  const attempt = async (turn) => {
    try {
      const data = await load();
      if (turn !== latest) return current;
      polling = render(data) === true;
      failures = 0;
      if (polling) timer = setTimer(refresh, delayMs);
    } catch (error) {
      if (turn !== latest) return current;
      if (needsSignIn(error)) forget();
      fail(error);
      if (polling && !needsSignIn(error)) timer = setTimer(refresh, Math.min(delayMs * 2 ** failures++, maxDelayMs));
    }
  };
  function refresh() {
    clearTimer(timer);
    current = attempt(++latest);
    return current;
  }
  return refresh;
}

/**
 * Who owns the notice box. A successful poll clears only what a failed poll wrote, so the error from
 * something the person did stays up. Only a sign-in request from a poll may replace it.
 */
export function createNotice(show) {
  let owner = null;
  return {
    set(error) {
      owner = error ? "action" : null;
      show(error);
    },
    refreshFailed(error) {
      if (owner === "action" && !needsSignIn(error)) return;
      owner = "refresh";
      show(error);
    },
    refreshed() {
      if (owner !== "refresh") return;
      owner = null;
      show(null);
    },
  };
}

/** Lists from the API may be anything when a server misbehaves; treat non-arrays as empty. */
export const asList = (value) => (Array.isArray(value) ? value.filter((x) => x && typeof x === "object") : []);

/** A run still moving: not finished and not merely composed. */
export const runBusy = (run) => Boolean(run) && !FINAL.has(run.status) && run.status !== "composed";

/** What the panel should do after a refresh: show the approvals section, keep polling. */
export function refreshPlan(runs, approvals) {
  const r = asList(runs);
  const a = asList(approvals);
  return {
    runs: r,
    approvals: a,
    showApprovals: a.length > 0 || r.some(planWaiting),
    poll: a.length > 0 || r.some(runBusy),
  };
}

/** "Use this tab": only a credential-free http(s) address, without its #fragment. */
export const tabStartUrl = (url) => draftUrl(url);

const STATUS_TOKEN = /^[a-z][a-z0-9_]{0,39}$/;
const text = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** A run's status as a safe single class token; anything odd (missing, spaces, injected classes) is "unknown". */
export const statusToken = (run) => (typeof run?.status === "string" && STATUS_TOKEN.test(run.status) ? run.status : "unknown");

/** A run's last-change time for display, or "" when the server sent no usable date. */
export function runWhen(run, format = (d) => d.toLocaleString()) {
  for (const value of [run?.updatedAt, run?.createdAt]) {
    if (typeof value !== "string" && typeof value !== "number") continue;
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return format(date);
  }
  return "";
}

/** Everything renderRuns needs from a run, shaped so a misbehaving server can't break the list. */
export function runView(run, format) {
  const status = statusToken(run);
  const waiting = Boolean(run) && planWaiting(run);
  const steps = Array.isArray(run?.score?.steps) ? run.score.steps : [];
  return {
    status,
    statusClass: waiting ? "awaiting_approval" : status,
    statusText: waiting ? "plan review" : status.replace(/_/g, " "),
    when: runWhen(run, format),
    error: text(run?.error, 500),
    summary: text(run?.verdict?.summary, 1000),
    waiting,
    steps: steps.map((s) => text(s?.title, 200)).filter(Boolean),
    cancellable: status !== "unknown" && runBusy(run),
    commentable: status !== "unknown" && !FINAL.has(status),
  };
}

const MAX_INPUT = 4000;

/** An approval's tool input as indented JSON, capped; "" when there is none or it can't be shown. */
export function approvalInput(input) {
  if (input === undefined) return "";
  let json;
  try {
    json = JSON.stringify(input, null, 2);
  } catch {
    return "(input could not be shown)";
  }
  if (typeof json !== "string") return "";
  return json.length > MAX_INPUT ? `${json.slice(0, MAX_INPUT)}\n…` : json;
}

/** Everything renderApprovals needs, shaped so a misbehaving server can't break the list or send /undefined. */
export function approvalView(approval) {
  const id = approval?.id;
  const usableId = (typeof id === "string" && id.trim() !== "" && id.length <= 200) || (Number.isSafeInteger(id) && id >= 0);
  const tool = text(approval?.tool, 100);
  const risk = text(approval?.risk, 40);
  return {
    reason: text(approval?.reason, 1000) || "Architect is asking before it acts.",
    detail: tool ? (risk ? `${tool} · ${risk}` : tool) : "",
    input: approvalInput(approval?.input),
    decidable: usableId,
  };
}

// Safari signs in from the background after the popup has closed, so a failure is left here for the
// popup to show when it next opens.
export const SIGN_IN_FAILED = "signInFailed";
const FAILURE_KEPT_MS = 10 * 60_000;

/** Records why a sign-in failed, in words a person can use. */
export function noteSignInFailure(store, error, now = Date.now()) {
  // fetch rejects with a TypeError ("Load failed") when Cumulus ID can't be reached.
  const message = error instanceof TypeError ? "Couldn't reach Cumulus ID. Check your connection." : text(error?.message, 300);
  return store.set({ [SIGN_IN_FAILED]: { message: message || "Sign-in didn't finish. Please try again.", at: now } });
}

/** The reason the last sign-in failed, once: "" when there is none, or it is more than 10 minutes old. */
export async function takeSignInFailure(store, now = Date.now()) {
  try {
    const { [SIGN_IN_FAILED]: failed } = await store.get(SIGN_IN_FAILED);
    if (!failed) return "";
    await store.remove(SIGN_IN_FAILED);
    return now - failed.at < FAILURE_KEPT_MS ? text(failed.message, 300) : "";
  } catch {
    return ""; // Storage unavailable: the panel just offers to sign in again.
  }
}
