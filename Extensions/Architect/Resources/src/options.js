import { ApiError, DEFAULT_BASE, createClient } from "./api.js";
import { reachableIssuer, session, signIn, signOut } from "./cid.js";
import { accountLine, errorText, exclusive } from "./options-logic.js";

const $ = (id) => document.getElementById(id);
const say = (text) => ($("result").textContent = text);
const BUTTONS = ["signin", "create", "check", "signout"];

async function draw() {
  let s = null;
  try {
    s = await session();
  } catch {
    s = null;
  }
  $("signed-in").hidden = !s;
  $("signed-out").hidden = Boolean(s);
  $("who").textContent = accountLine(s);
}

// One action at a time: a second click while Cumulus ID is open doesn't start another sign-in.
const once = exclusive(
  (busy) => BUTTONS.forEach((id) => ($(id).disabled = busy)),
  (err) => say(errorText(err)),
);

const start = (create) =>
  once(async () => {
    say(create ? "Opening Cumulus ID to create your account…" : "Opening Cumulus ID…");
    try {
      await signIn({ create, findIssuer: reachableIssuer });
      say("Signed in.");
    } catch (err) {
      say(errorText(err, "Sign-in didn't finish. Please try again."));
    }
    await draw();
  });
$("signin").addEventListener("click", start(false));
$("create").addEventListener("click", start(true));
$("signout").addEventListener(
  "click",
  once(async () => {
    try {
      await signOut();
      say("Signed out.");
    } catch (err) {
      say(errorText(err));
    }
    await draw();
  }),
);

$("check").addEventListener(
  "click",
  once(async () => {
    say("Checking…");
    const s = await session().catch(() => null);
    if (!s) {
      say("Please sign in with your Cumulus ID first.");
      await draw();
      return;
    }
    try {
      await createClient({ base: DEFAULT_BASE, token: s.token }).runs(1);
      say("Connected.");
    } catch (err) {
      say(err instanceof ApiError ? errorText(err) : errorText(err, "Couldn't reach Architect. Please try again."));
    }
  }),
);

draw();
