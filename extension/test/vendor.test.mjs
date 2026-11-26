// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// extension/vendor/core is src/core with the types erased. Stale is a
// failure: run `node scripts/vendor-core.mjs`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { coreModules, VENDOR_DIR, vendorAll } from '../../scripts/vendor-core.mjs';

const expected = vendorAll();

test('the vendored core is exactly src/core stripped of its types (run node scripts/vendor-core.mjs if not)', () => {
  const present = readdirSync(VENDOR_DIR).sort();
  assert.deepEqual(present, Object.keys(expected).sort(), 'the same modules, no more, no fewer');
  for (const [name, text] of Object.entries(expected)) {
    assert.equal(readFileSync(path.join(VENDOR_DIR, name), 'utf8'), text, `${name} is stale`);
  }
});

test('every vendored module says it is generated, and none still names a .ts file', () => {
  for (const [name, text] of Object.entries(expected)) {
    assert.match(text, /^\/\/ SPDX-License-Identifier: Apache-2\.0\n\/\/ Copyright 2026 Ajay George\n\/\/ generated from src\/core\/.* do not edit\n/, name);
    assert.doesNotMatch(text, /from\s*["'][^"']+\.ts["']/, name);
  }
  assert.equal(coreModules().length, Object.keys(expected).length);
});

test('every vendored module imports cleanly in Node, with no TypeScript left', async () => {
  for (const name of Object.keys(expected)) {
    const mod = await import(path.join(VENDOR_DIR, name));
    assert.equal(typeof mod, 'object', name);
  }
});

/** The node: builtins a module needs, itself or through what it imports. */
function nodeImports(name, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  const text = expected[name];
  const out = [];
  for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']/gm)) {
    const spec = m[1];
    if (spec.startsWith('node:')) out.push(`${name} -> ${spec}`);
    else if (spec.startsWith('./')) out.push(...nodeImports(spec.slice(2), seen));
  }
  return out;
}

// The extension runs these in a browser: they must not reach node:crypto.
// (bip32, ed25519 and metadata use node:crypto; so does what imports them —
// cip1852, account-key, requests, plan, index. The extension has its own
// keys in lib/keyring.js.)
const BROWSER_SAFE = ['tx.js', 'tx-build.js', 'address.js', 'assets.js', 'fingerprint.js', 'fees.js', 'blake2b.js', 'cbor.js', 'errors.js', 'result.js', 'types.js', 'network.js', 'native-script.js', 'ada.js'];

test('the modules the extension uses in the browser import no node: builtin, directly or through another', () => {
  for (const name of BROWSER_SAFE) assert.deepEqual(nodeImports(name), [], name);
});
