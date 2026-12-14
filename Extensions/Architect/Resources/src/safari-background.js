// Safari only: runs Cumulus ID sign-in for the popup, which Safari closes when the sign-in tab opens.
import { SIGN_IN_MESSAGE } from "./safari-shim.js";
import { reachableIssuer, signIn } from "./cid.js";
import { SIGN_IN_FAILED, noteSignInFailure } from "./panel-logic.js";

// Only the newest sign-in may report: starting another one cancels the one before it.
let latest = 0;

async function run(create) {
  const turn = ++latest;
  try {
    await chrome.storage.session.remove(SIGN_IN_FAILED);
    await signIn({ create, findIssuer: reachableIssuer });
  } catch (error) {
    if (turn === latest) await noteSignInFailure(chrome.storage.session, error);
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (!message || message.type !== SIGN_IN_MESSAGE) return false;
  run(Boolean(message.create)).catch(() => {
    // Storage unavailable: the popup just shows "Sign in" again next time it opens.
  });
  return false;
});
