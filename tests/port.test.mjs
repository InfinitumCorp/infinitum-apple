import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repo = new URL("..", import.meta.url);

// A throwaway copy of the port script with a tiny upstream extension beside it, so the real
// Resources folder is never touched.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "port-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const path of ["scripts/port_architect_extension.py", "Extensions/Architect/safari/safari-shim.js",
    "Extensions/Architect/safari/safari-background.js", "Extensions/Architect/safari/safari.css"]) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(new URL(path, repo), join(root, path));
  }
  write("architect/extension/manifest.json", JSON.stringify({ permissions: ["sidePanel", "storage"] }));
  write("architect/extension/src/background.js", "// upstream\n");
  write("architect/extension/src/panel.html", '<script src="panel.js"></script>\n');
  write("architect/extension/src/options.html", '<style>a { color: #0000ff }</style>\n<script src="options.js"></script>\n');
  const run = (...args) =>
    spawnSync("python3", ["-B", join(root, "scripts/port_architect_extension.py"), join(root, "architect"), ...args], { encoding: "utf8" });
  const out = (path) => join(root, "Extensions/Architect/Resources", path);
  return { run, out, write };
}

test("port: writes a fresh copy, and running it again changes nothing", (t) => {
  const { run, out } = setup(t);
  assert.equal(run().status, 0);
  assert.match(readFileSync(out("src/background.js"), "utf8"), /^import "\.\/safari-shim\.js";/);
  assert.doesNotMatch(readFileSync(out("src/options.html"), "utf8"), /#0000ff/);
  assert.equal(run().status, 0);
});

test("port: refuses to change or remove local work unless --overwrite", (t) => {
  const { run, out, write } = setup(t);
  assert.equal(run().status, 0);
  write("Extensions/Architect/Resources/src/background.js", "// hardened here\n");
  write("Extensions/Architect/Resources/src/local-only.js", "// ours\n");

  const refused = run();
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /src\/background\.js/);
  assert.match(refused.stderr, /src\/local-only\.js/);
  assert.equal(readFileSync(out("src/background.js"), "utf8"), "// hardened here\n");
  assert.ok(existsSync(out("src/local-only.js")));

  assert.equal(run("--overwrite").status, 0);
  assert.match(readFileSync(out("src/background.js"), "utf8"), /\/\/ upstream/);
  assert.equal(existsSync(out("src/local-only.js")), false);
});

test("port: asks for the scripting permission only when a script uses it", (t) => {
  const { run, out, write } = setup(t);
  write("architect/extension/manifest.json", JSON.stringify({ permissions: ["scripting", "storage"] }));
  const permissions = () => JSON.parse(readFileSync(out("manifest.json"), "utf8")).permissions;

  assert.equal(run().status, 0);
  assert.deepEqual(permissions(), ["storage", "tabs"]);

  write("architect/extension/src/background.js", "chrome.scripting.executeScript({});\n");
  assert.equal(run("--overwrite").status, 0);
  assert.deepEqual(permissions(), ["scripting", "storage", "tabs"]);
});
