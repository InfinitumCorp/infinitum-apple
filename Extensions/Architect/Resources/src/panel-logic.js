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
