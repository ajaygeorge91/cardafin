// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Copy src/core into the wallet extension as plain JavaScript.
//
//   node scripts/vendor-core.mjs            write extension/vendor/core/*.js
//   node scripts/vendor-core.mjs --check    exit 1 if the copy is stale
//
// The extension has no build step, so it cannot import TypeScript. Node 24's
// `module.stripTypeScriptTypes` erases the types and nothing else (no
// transform: the core must stay erasable-only — no enums, namespaces or
// parameter properties), relative `.ts` imports become `.js`, and each file
// says where it came from. Tests are not copied. The extension's
// test/vendor.test.mjs re-strips in memory and fails when the copy is stale.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SOURCE_DIR = path.join(ROOT, "src", "core");
export const VENDOR_DIR = path.join(ROOT, "extension", "vendor", "core");

const HEADER = (name) =>
  `// SPDX-License-Identifier: Apache-2.0\n// Copyright 2026 Ajay George\n// generated from src/core/${name} by scripts/vendor-core.mjs — do not edit\n`;

/** The core's modules: every .ts file but the tests. */
export function coreModules() {
  return readdirSync(SOURCE_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .sort();
}

/** One module, as the extension gets it. */
export function vendored(name, source = readFileSync(path.join(SOURCE_DIR, name), "utf8")) {
  // The source's own SPDX lines are replaced by the header, so they are not doubled.
  const body = source.replace(/^\/\/ SPDX-License-Identifier:[^\n]*\n\/\/ Copyright[^\n]*\n/, "");
  const js = stripTypeScriptTypes(body, { mode: "strip" });
  // Relative imports and re-exports of .ts files point at the .js copies.
  const rewritten = js.replace(/(\bfrom\s*["']|\bimport\s*\(\s*["']|\bimport\s+["'])(\.\.?\/[^"']+)\.ts(["'])/g, "$1$2.js$3");
  return HEADER(name) + rewritten;
}

/** Every vendored file: { "tx.js": "..." }. */
export function vendorAll() {
  return Object.fromEntries(coreModules().map((name) => [name.replace(/\.ts$/, ".js"), vendored(name)]));
}

function main() {
  const files = vendorAll();
  if (process.argv.includes("--check")) {
    const stale = Object.entries(files).filter(([name, text]) => {
      try {
        return readFileSync(path.join(VENDOR_DIR, name), "utf8") !== text;
      } catch {
        return true;
      }
    });
    const extra = readdirSync(VENDOR_DIR).filter((f) => !(f in files));
    if (stale.length || extra.length) {
      process.stderr.write(`extension/vendor/core is stale: ${[...stale.map(([n]) => n), ...extra].join(", ")}\nrun: node scripts/vendor-core.mjs\n`);
      process.exit(1);
    }
    return;
  }
  rmSync(VENDOR_DIR, { recursive: true, force: true });
  mkdirSync(VENDOR_DIR, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(VENDOR_DIR, name), text);
  process.stdout.write(`wrote ${Object.keys(files).length} modules to ${path.relative(ROOT, VENDOR_DIR)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
