// Checks the shipped :\ARCHITECT\ Safari extension without Xcode: the Safari overlay is in sync,
// every script parses, the manifest points at real files and asks for nothing Safari lacks, and the UI is black, white and grey only.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { colouredValues } from "./colors.mjs";

const root = resolve(fileURLToPath(import.meta.url), "../..");
const out = join(root, "Extensions/Architect/Resources");
const overlay = join(root, "Extensions/Architect/safari");
const problems = [];

for (const name of readdirSync(overlay)) {
  const shipped = join(out, "src", name);
  if (!existsSync(shipped) || !readFileSync(shipped).equals(readFileSync(join(overlay, name)))) {
    problems.push(`Resources/src/${name} differs from safari/${name}: copy the overlay again`);
  }
}

for (const file of readdirSync(out, { recursive: true })) {
  if (/\.(css|html)$/.test(file)) {
    const found = colouredValues(readFileSync(join(out, file), "utf8"), file);
    if (found.length) problems.push(`${file} uses colour (black, white and grey only): ${found.join(", ")}`);
  }
  if (!file.endsWith(".js")) continue;
  try {
    execFileSync(process.execPath, ["--check", join(out, file)], { stdio: "pipe" });
  } catch (error) {
    problems.push(`${file} does not parse:\n${error.stderr}`);
  }
}

const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
const referenced = [
  manifest.background?.service_worker,
  manifest.action?.default_popup,
  manifest.options_page,
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action?.default_icon ?? {}),
];
for (const path of referenced) {
  if (!path || !existsSync(join(out, path))) problems.push(`manifest.json points at a missing file: ${path}`);
}
for (const permission of ["sidePanel", "identity"]) {
  if (manifest.permissions?.includes(permission)) problems.push(`manifest.json asks for ${permission}, which Safari lacks`);
}
if (!manifest.content_security_policy?.extension_pages?.includes("script-src 'self'")) {
  problems.push("manifest.json must keep script-src 'self'");
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("Safari extension OK");
