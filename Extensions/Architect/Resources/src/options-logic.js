// Pure helpers for the :\ARCHITECT\ Options page (options.js), kept DOM-free so Node can test them.

const MAX_NAME = 120;
const MAX_MESSAGE = 300;

/** Text on one line, trimmed and capped; "" for anything that isn't a string. */
export function oneLine(value, max) {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The name to show for a session: its email or user name, only when it is real text. */
export function accountName(s) {
  const profile = s && typeof s === "object" ? s.profile : null;
  if (!profile || typeof profile !== "object") return "";
  return oneLine(profile.email, MAX_NAME) || oneLine(profile.username, MAX_NAME);
}

export const SIGNED_OUT_TEXT =
  "Sign in with your Cumulus ID. No Cumulus ID yet? Create one here; you come straight back signed in.";

/** The line under "Sign in" for a session (or null when signed out). */
export function accountLine(s) {
  if (!s) return SIGNED_OUT_TEXT;
  const name = accountName(s);
  return `Signed in with Cumulus ID${name ? ` as ${name}` : ""}.`;
}

/** A short, single-line message for anything thrown, never "[object Object]" or a blank line. */
export function errorText(err, fallback = "Something went wrong. Please try again.") {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return oneLine(raw, MAX_MESSAGE) || fallback;
}

/**
 * Wraps an async click handler so it runs one at a time: a second click while the first is still
 * going (e.g. the Cumulus ID window is open) is ignored instead of starting a second sign-in.
 * onBusy(true/false) lets the page disable its buttons meanwhile. Errors go to onError, never unhandled.
 */
export function exclusive(onBusy = () => {}, onError = () => {}) {
  let busy = false;
  return (fn) => async (...args) => {
    if (busy) return false;
    busy = true;
    onBusy(true);
    try {
      await fn(...args);
    } catch (err) {
      onError(err);
    } finally {
      busy = false;
      onBusy(false);
    }
    return true;
  };
}
