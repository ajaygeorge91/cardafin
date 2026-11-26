// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// `npm run wallet:install` must leave the wallet installed for good: after
// it runs, a Chrome started with no extension flags at all — the way a dock
// icon or a double-click starts it — still has the wallet in the page.
//
// Same requirements as login.e2e.mjs (Playwright; E2E_CHROME to pick a build).

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { enableDeveloperMode, installExtension } from '../scripts/install-test-wallet.mjs';
import { createDevHandler } from '../src/http/dev-server.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('installed once, the wallet is still there after a plain restart', async (t) => {
  const { chromium } = createRequire(import.meta.url)('playwright');
  const chrome = process.env.E2E_CHROME ?? chromium.executablePath();
  const profile = mkdtempSync(path.join(tmpdir(), 'cardafin-install-'));
  process.chdir(ROOT);
  const handler = createDevHandler('Preview', { logSink: () => {} });
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    rmSync(profile, { recursive: true, force: true });
  });

  const id = await installExtension({ chrome, profile });
  assert.match(id, /^[a-p]{32}$/);
  enableDeveloperMode(profile);

  // No --load-extension, no --disable-extensions-except: only what the
  // profile remembers. (Playwright itself adds --disable-extensions, which a
  // normal launch does not, so that one default is dropped.)
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: chrome,
    headless: true,
    args: ['--headless=new'],
    ignoreDefaultArgs: ['--disable-extensions'],
  });
  try {
    const page = await context.newPage();
    await page.goto(`http://localhost:${server.address().port}/build`);
    await page.waitForFunction(() => window.cardano?.cardafinweb !== undefined, null, { timeout: 10_000 });
    assert.equal(await page.evaluate(() => window.cardano.cardafinweb.name), 'Cardafin Web Wallet');
  } finally {
    await context.close();
  }
});
