// Safari stand-ins for the Chrome-only APIs the :\ARCHITECT\ extension uses. Loaded first in every
// extension page and in the background. Chrome is unaffected: this file only ships in the Safari build.
//
//  - sidePanel: Safari has none; the toolbar button opens src/panel.html as a popup instead.
//  - contextMenus: missing on iOS; becomes a no-op there.
//  - storage.session: falls back to storage.local where missing.
//  - identity.launchWebAuthFlow: Safari has none. Cumulus ID returns to https://rchtch.app/cid-return
//    (an origin Cumulus ID already accepts) in a tab the background watches; the one-time code is
//    read from that tab's address and the tab is closed. The PKCE verifier never leaves cid.js.
//    A popup closes as soon as a tab opens, so a popup hands the whole sign-in to the background.
//    The Options page is a tab and stays open, so it finishes the sign-in itself.

const RETURN = "https://rchtch.app/cid-return";
export const SIGN_IN_MESSAGE = "architect-safari-signin";
const isBackground = (() => {
  if (typeof document === "undefined") return true; // service worker
  try {
    return Boolean(chrome.extension && chrome.extension.getBackgroundPage && chrome.extension.getBackgroundPage() === globalThis);
  } catch {
    return false;
  }
})();

/** The Options page is a tab: unlike the popup, opening the sign-in tab does not close it. */
const staysOpen = () => Boolean(globalThis.location?.pathname?.endsWith("/options.html"));

/** Calls a chrome.* function and ignores its promise rejection, whether or not it returns one. */
const quiet = (fn) => {
  try {
    const r = fn();
    if (r && typeof r.catch === "function") r.catch(() => {});
  } catch {
    // ignored
  }
};

if (!chrome.sidePanel) {
  chrome.sidePanel = {
    setPanelBehavior: async () => {},
    open: async () => {},
  };
}

if (!chrome.contextMenus) {
  chrome.contextMenus = {
    removeAll: (cb) => cb && cb(),
    create: () => {},
    onClicked: { addListener: () => {} },
  };
}

if (chrome.storage && !chrome.storage.session) {
  chrome.storage.session = chrome.storage.local;
}

/** True only for Cumulus ID's return page itself carrying a code or an error, not for look-alike addresses. */
export function isReturnAddress(address) {
  let at;
  try {
    at = new URL(address);
  } catch {
    return false;
  }
  const want = new URL(RETURN);
  if (at.origin !== want.origin || at.username || at.password) return false;
  if (at.pathname !== want.pathname && at.pathname !== `${want.pathname}/`) return false;
  return Boolean(at.searchParams.get("code") || at.searchParams.get("error"));
}

/** Cancels the sign-in still waiting for its tab, if any. Only one may be open at a time. */
let cancelPending = null;

/** Opens Cumulus ID in a tab and resolves with the return address once the code arrives. */
function authInTab(url) {
  if (cancelPending) cancelPending();
  return new Promise((resolve, reject) => {
    let tabId = null;
    let settled = false;
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      if (cancelPending === cancel) cancelPending = null;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      fn(value);
    };
    const closeTab = () => {
      if (tabId !== null) quiet(() => chrome.tabs.remove(tabId));
    };
    const cancel = () => {
      done(reject, new Error("Sign-in was cancelled."));
      closeTab();
    };
    const onUpdated = (id, info, t) => {
      if (id !== tabId) return;
      const at = info.url || (t && t.url) || "";
      if (!isReturnAddress(at)) return;
      // Settle before closing: closing fires onRemoved, which would read as a cancel.
      done(resolve, at);
      closeTab();
    };
    const onRemoved = (id) => {
      if (id === tabId) done(reject, new Error("Sign-in was cancelled."));
    };
    cancelPending = cancel;
    chrome.tabs.create({ url }, (tab) => {
      if (!tab) return done(reject, new Error("Sign-in could not open a tab."));
      tabId = tab.id;
      // Replaced by a newer sign-in before this tab existed: close it.
      if (settled) return closeTab();
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
    });
  });
}

if (!chrome.identity || !chrome.identity.launchWebAuthFlow) {
  chrome.identity = {
    getRedirectURL: () => RETURN,
    // True in the popup, where launchWebAuthFlow only hands the sign-in to the background.
    handsOff: () => !(isBackground || staysOpen()),
    launchWebAuthFlow: ({ url }) => {
      if (isBackground || staysOpen()) return authInTab(url);
      // A popup: let the background finish; the popup shows the session next time it opens.
      const create = new URL(url).searchParams.get("prompt") === "create";
      quiet(() => chrome.runtime.sendMessage({ type: SIGN_IN_MESSAGE, create }));
      return new Promise(() => {});
    },
  };
}
