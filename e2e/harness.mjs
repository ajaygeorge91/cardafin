// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What an e2e file needs: the dev server in this process (so tests can read
// the test inbox directly), Chromium with test-wallet/ loaded, and helpers
// to drive the wallet and its approval windows.
//
// Playwright is not a dependency of this repo: npm i --no-save playwright.
// E2E_HEADED=1 shows the browser; E2E_CHROME picks a browser build.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TestInbox } from '../src/adapters/memory/inbox.ts';
import { createDevHandler } from '../src/http/dev-server.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ARTIFACTS = path.join(ROOT, 'e2e', 'artifacts');
export const WALLET_NAME = 'Cardafin Web Wallet';

export async function startHarness() {
  const require = createRequire(import.meta.url);
  let playwright;
  try {
    playwright = require('playwright');
  } catch {
    throw new Error('Playwright is not installed. Run: npm i --no-save playwright && npx playwright install chromium');
  }

  process.chdir(ROOT);
  const inbox = new TestInbox();
  const handler = createDevHandler('Preview', { logSink: () => {}, inbox });
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://localhost:${server.address().port}`;

  const extension = path.join(ROOT, 'test-wallet');
  const profile = mkdtempSync(path.join(tmpdir(), 'cardafin-e2e-'));
  const context = await playwright.chromium.launchPersistentContext(profile, {
    ...(process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : { channel: 'chromium' }),
    headless: process.env.E2E_HEADED !== '1',
    viewport: { width: 1280, height: 860 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  let worker = context.serviceWorkers()[0];
  if (!worker) {
    try {
      // A loaded machine can take a while to start the extension's worker.
      worker = await context.waitForEvent('serviceworker', { timeout: 90_000 });
    } catch (error) {
      // Close what was opened, or the browser keeps this process alive after the failure.
      await context.close().catch(() => {});
      server.close();
      rmSync(profile, { recursive: true, force: true });
      throw error;
    }
  }
  const extensionId = new URL(worker.url()).host;
  mkdirSync(ARTIFACTS, { recursive: true });

  async function walletCall(method, ...params) {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/ui/popup.html`);
    const answer = await page.evaluate(([m, p]) => chrome.runtime.sendMessage({ type: 'wallet', method: m, params: p }), [method, params]);
    await page.close();
    if (answer.error) throw new Error(answer.error.info);
    return answer.result;
  }

  return {
    context,
    baseUrl,
    extensionId,
    /** The wallet's own popup, opened as a page. */
    popupUrl: `chrome-extension://${extensionId}/ui/popup.html`,
    inbox,
    walletCall,
    /** A known key (or none), testnet, no site connected. */
    async resetWallet(keyHex) {
      await walletCall('forgetKey');
      await walletCall('setNetwork', 0);
      return keyHex ? walletCall('importKey', keyHex) : walletCall('status');
    },
    /** Run `action` and return the wallet approval window it opens. */
    async approval(action) {
      const [popup] = await Promise.all([
        context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html') }),
        action(),
      ]);
      await popup.waitForLoadState();
      return popup;
    },
    async close() {
      await context.close();
      await new Promise((resolve) => server.close(resolve));
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
