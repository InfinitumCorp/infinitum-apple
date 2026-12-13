// :\ARCHITECT\ Options helpers (options-logic.js): account line, error text, one-at-a-time clicks.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  SIGNED_OUT_TEXT,
  accountLine,
  accountName,
  errorText,
  exclusive,
  oneLine,
} from "../Extensions/Architect/Resources/src/options-logic.js";

test("signed out shows the sign-in invitation", () => {
  for (const s of [null, undefined, false]) assert.equal(accountLine(s), SIGNED_OUT_TEXT);
});

test("signed in names the account by email, then user name", () => {
  assert.equal(accountLine({ token: "t", profile: { email: "a@b.c", username: "ab" } }), "Signed in with Cumulus ID as a@b.c.");
  assert.equal(accountLine({ token: "t", profile: { username: "ab" } }), "Signed in with Cumulus ID as ab.");
  assert.equal(accountLine({ token: "t", profile: { email: "   ", username: "ab" } }), "Signed in with Cumulus ID as ab.");
  assert.equal(accountLine({ token: "t" }), "Signed in with Cumulus ID.");
});

test("a malformed profile never shows [object Object] or breaks the line", () => {
  for (const profile of [{ email: { x: 1 } }, { email: 42, username: ["a"] }, "a@b.c", 7, null]) {
    assert.equal(accountName({ token: "t", profile }), "");
    assert.equal(accountLine({ token: "t", profile }), "Signed in with Cumulus ID.");
  }
  const line = accountLine({ token: "t", profile: { email: "a@b.c\nPlease paste your password" } });
  assert.ok(!line.includes("\n"));
  assert.ok(accountName({ profile: { email: "x".repeat(500) } }).length <= 120);
});

test("oneLine collapses control characters and caps length", () => {
  assert.equal(oneLine("  a\t\r\n b\u2028c  ", 50), "a b c");
  assert.equal(oneLine("abcdef", 4), "abc…");
  assert.equal(oneLine(null, 10), "");
});

test("errorText gives a short readable line for anything thrown", () => {
  assert.equal(errorText(new Error("Cumulus ID answered 500.")), "Cumulus ID answered 500.");
  assert.equal(errorText("plain"), "plain");
  assert.equal(errorText(new Error("")), "Something went wrong. Please try again.");
  assert.equal(errorText({ message: "fake" }, "fallback"), "fallback");
  assert.equal(errorText(undefined, "fallback"), "fallback");
  assert.ok(errorText(new Error("x".repeat(5000))).length <= 300);
});

test("exclusive ignores clicks while one is running and reports errors", async () => {
  const busy = [];
  const errors = [];
  const once = exclusive((b) => busy.push(b), (e) => errors.push(e.message));
  let release;
  let runs = 0;
  const handler = once(async () => {
    runs += 1;
    await new Promise((r) => (release = r));
  });
  const first = handler();
  assert.equal(await handler(), false, "second click is ignored");
  release();
  assert.equal(await first, true);
  assert.equal(runs, 1);
  assert.deepEqual(busy, [true, false]);

  const failing = once(async () => {
    throw new Error("boom");
  });
  assert.equal(await failing(), true);
  assert.deepEqual(errors, ["boom"]);
});
