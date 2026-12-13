// The extension's UI is black, white and grey only (scripts/colors.mjs).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { colouredValues } from "../scripts/colors.mjs";

const resources = fileURLToPath(new URL("../Extensions/Architect/Resources", import.meta.url));

test("colouredValues finds hues in hex, functions and names", () => {
  const css = "a:hover { color: #2454dd } b { border: 1px solid rgb(10, 20, 30); background: hsl(0 50% 50%); outline-color: Red }";
  assert.deepEqual(colouredValues(css), ["#2454dd", "rgb(10, 20, 30)", "hsl(0 50% 50%)", "Red"]);
});

test("colouredValues accepts greys and ignores comments, selectors, strings and entities", () => {
  const css = `/* was color: blue */ #add:hover { color: #111; background: #EEEEEE80; border-color: rgba(0,0,0,.5) }
    .red { content: "red"; color: var(--red-is-a-name); white-space: nowrap; }`;
  assert.deepEqual(colouredValues(css), []);
  assert.deepEqual(colouredValues("<a href='#bad'>&#8593; blue: #00f;</a>", "p.html"), []);
  assert.deepEqual(colouredValues('<style>a{color:#00f}</style><p style="color: green">', "p.html"), ["#00f", "green"]);
});

test("every shipped stylesheet and page is monochrome, and native controls are too", () => {
  const files = readdirSync(resources, { recursive: true }).filter((f) => /\.(css|html)$/.test(f));
  assert.ok(files.length >= 5);
  for (const file of files) assert.deepEqual(colouredValues(readFileSync(join(resources, file), "utf8"), file), [], file);
  assert.match(readFileSync(join(resources, "src/shell.css"), "utf8"), /accent-color: #111111/);
});

test("the port script turns upstream hex colours grey and leaves entities alone", () => {
  const scripts = fileURLToPath(new URL("../scripts", import.meta.url));
  const code = "import sys; sys.path.insert(0, sys.argv[1]); from port_architect_extension import HEX, grey; print(HEX.sub(grey, sys.argv[2]), end='')";
  const input = "a{color:#2454dd;border-color:#B3261E80;background:#fff;outline-color:#00f} &#8593;";
  const out = execFileSync("python3", ["-B", "-c", code, scripts, input], { encoding: "utf8" });
  assert.equal(out, "a{color:#555555;border-color:#4f4f4f80;background:#fff;outline-color:#1d1d1d} &#8593;");
});
