// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallet login in a real browser, with a real wallet extension.
//
// Chromium starts with test-wallet/ loaded as an unpacked extension, the
// dev server runs in this process over the memory adapters, and each test
// clicks through what a person would: pick the wallet, approve in the
// wallet's own window, read the message, sign or refuse. Nothing is faked
// between the page and the server, or between the page and the wallet.
//
//   npm run test:e2e                 headless
//   E2E_HEADED=1 npm run test:e2e    watch it happen
//   E2E_CHROME=/path/to/chrome npm run test:e2e   a particular browser build
//
// Needs Playwright (not a dependency of this repo). If it is not found:
//   npm i --no-save playwright && npx playwright install chromium
// Screenshots land in e2e/artifacts/ (git-ignored).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createDevHandler } from '../src/http/dev-server.ts';
import { createWallet } from '../test-wallet/lib/cip30.js';
import { parsePrivateKey } from '../test-wallet/lib/keys.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXTENSION = path.join(ROOT, 'test-wallet');
const ARTIFACTS = path.join(ROOT, 'e2e', 'artifacts');
const WALLET_NAME = 'Cardafin Web Wallet';

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  try {
    return require('playwright');
  } catch {
    throw new Error('Playwright is not installed. Run: npm i --no-save playwright && npx playwright install chromium');
  }
}

let server;
let baseUrl;
let context;
let extensionId;
let profile;

before(async () => {
  // The dev server's static files are read relative to the working directory.
  process.chdir(ROOT);
  const handler = createDevHandler('Preview', { logSink: () => {} });
  server = createServer((req, res) => { void handler(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // "localhost", not 127.0.0.1, so the domain in the signed message reads the
  // way a person would type it. The wallet injects into both.
  baseUrl = `http://localhost:${server.address().port}`;

  const { chromium } = loadPlaywright();
  profile = mkdtempSync(path.join(tmpdir(), 'cardafin-e2e-'));
  context = await chromium.launchPersistentContext(profile, {
    // E2E_CHROME runs a specific Chrome or Chromium binary instead; otherwise
    // Playwright's own, in the new headless mode, which can load extensions.
    ...(process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : { channel: 'chromium' }),
    headless: process.env.E2E_HEADED !== '1',
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  extensionId = new URL(worker.url()).host;
  mkdirSync(ARTIFACTS, { recursive: true });
});

after(async () => {
  await context?.close();
  await new Promise((resolve) => server?.close(resolve) ?? resolve());
  if (profile) rmSync(profile, { recursive: true, force: true });
});

/** The wallet's toolbar page, opened as a tab. */
async function walletPage() {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/ui/popup.html`);
  return page;
}

async function walletCall(method, ...params) {
  const page = await walletPage();
  const answer = await page.evaluate(([m, p]) => chrome.runtime.sendMessage({ type: 'wallet', method: m, params: p }), [method, params]);
  await page.close();
  if (answer.error) throw new Error(answer.error.info);
  return answer.result;
}

/** Start fresh: a known key (or none), testnet, nothing connected. */
async function resetWallet(keyHex) {
  await walletCall('forgetKey');
  await walletCall('setNetwork', 0);
  return keyHex ? walletCall('importKey', keyHex) : walletCall('status');
}

/** Run `action`, and return the approval window it opens. */
async function approvalWindow(action) {
  const [popup] = await Promise.all([
    context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html') }),
    action(),
  ]);
  await popup.waitForLoadState();
  return popup;
}

/**
 * Wallet login, step by step, from an ordinary page — what the old console
 * panel did: connect, check the network, ask for a challenge, have the
 * wallet sign it, verify. Each step lands in `window.__out`.
 */
async function startLogin() {
  const page = await context.newPage();
  await page.goto(`${baseUrl}/build`);
  const connect = await approvalWindow(() => page.evaluate(() => {
    window.__out = [];
    window.__done = (async () => {
      const out = window.__out;
      const { discoverWallets, enableWallet } = await import('/wallet.mjs');
      const { networkMismatch, runLogin } = await import('/login.mjs');
      const wallet = discoverWallets(window.cardano).find((w) => w.name === 'Cardafin Web Wallet');
      let connected;
      try {
        connected = await enableWallet(wallet);
      } catch (error) {
        out.push(error.message);
        return;
      }
      const { network } = await (await fetch('/dev/config')).json();
      const mismatch = networkMismatch(network, connected.networkId);
      if (mismatch) {
        out.push(mismatch);
        return;
      }
      out.push(`✓ connected to ${connected.name} on ${connected.network}`);
      const call = async (path, options = {}) => {
        const res = await fetch(path, { headers: { 'content-type': 'application/json' }, ...options });
        const text = await res.text();
        let body;
        try { body = JSON.parse(text); } catch { body = text; }
        return { ok: res.ok, status: res.status, body };
      };
      const steps = await runLogin({ call, api: connected.api, onStep: (e) => out.push(`${e.ok ? '✓' : '✗'} ${e.step}${e.detail ? ` — ${e.detail}` : ''}`) });
      const identity = steps.at(-1)?.identity;
      if (identity) out.push(`Signed in as ${identity.rewardAddress}`);
    })();
  }));
  return { page, connect };
}

/** Wait until the login's report says `text`, and return all of it. */
async function reportSays(page, text) {
  await page.waitForFunction((t) => (window.__out ?? []).join('\n').includes(t), text);
  return page.evaluate(() => window.__out.join('\n'));
}

test('the wallet is injected into the page as a CIP-30 provider, and nothing secret comes with it', async () => {
  const page = await context.newPage();
  await page.goto(`${baseUrl}/build`);
  const provider = await page.evaluate(() => {
    const p = window.cardano?.cardafinweb;
    return p && { name: p.name, apiVersion: p.apiVersion, keys: Object.keys(p).sort(), icon: p.icon.slice(0, 22) };
  });
  assert.deepEqual(provider, {
    name: WALLET_NAME,
    apiVersion: '1.0.0',
    keys: ['apiVersion', 'enable', 'icon', 'isEnabled', 'name', 'supportedExtensions'],
    icon: 'data:image/svg+xml;bas',
  });
  // Not connected yet, so the page can learn nothing.
  assert.equal(await page.evaluate(() => window.cardano.cardafinweb.isEnabled()), false);
  await page.close();
});

test('first sign-in from a page: add a key in the wallet, connect, read the message, sign', async () => {
  await resetWallet();
  const { page, connect } = await startLogin();

  // No key yet: the wallet asks for one before it can connect.
  await connect.getByText('Add a wallet').waitFor();
  assert.equal(await connect.getByRole('button', { name: 'Connect' }).isDisabled(), true);
  await connect.getByRole('button', { name: 'Create a new wallet' }).click();
  await connect.getByRole('button', { name: 'I have written it down' }).click();
  await connect.screenshot({ path: path.join(ARTIFACTS, '1-connect.png') });
  const sign = await approvalWindow(() => connect.getByRole('button', { name: 'Connect' }).click());

  const message = await sign.locator('#sign-message').textContent();
  const host = new URL(baseUrl).host;
  assert.match(message, new RegExp(`^${host} wants you to sign in with your Cardano wallet\\.`));
  assert.match(message, /Network: Preview/);
  assert.match(message, /Nonce: [0-9a-f]{64}/);
  assert.match(await sign.locator('#sign-address-label').textContent(), /stake address/);
  await sign.screenshot({ path: path.join(ARTIFACTS, '2-sign.png') });
  await sign.getByRole('button', { name: 'Sign' }).click();

  const text = await reportSays(page, 'Signed in as');
  const status = await walletCall('status');
  assert.match(text, /✓ request challenge/);
  assert.match(text, /✓ sign with wallet/);
  assert.match(text, /✓ verify on the server/);
  assert.ok(text.includes(`Signed in as ${status.rewardAddress}`), text);

  // The wallet recorded both decisions, newest first.
  assert.deepEqual(status.activity.slice(0, 2).map((a) => [a.kind, a.outcome]), [['sign', 'approved'], ['connect', 'approved']]);
  await page.close();
});

test('a key you bring: the server verifies it as exactly that key\'s stake address', async () => {
  const keyHex = '5a'.repeat(32); // a throwaway test seed
  const expected = await createWallet(parsePrivateKey(keyHex), 0);
  await resetWallet(keyHex);

  const { page, connect } = await startLogin();
  assert.equal(await connect.locator('#connect-address').textContent(), expected.rewardAddress);
  const sign = await approvalWindow(() => connect.getByRole('button', { name: 'Connect' }).click());
  await sign.getByRole('button', { name: 'Sign' }).click();

  assert.match(await reportSays(page, 'Signed in as'), new RegExp(`Signed in as ${expected.rewardAddress}`));
  await page.close();
});

test('refusing to sign: nothing is signed, and the page says you declined', async () => {
  await resetWallet('5b'.repeat(32));
  const { page, connect } = await startLogin();
  const sign = await approvalWindow(() => connect.getByRole('button', { name: 'Connect' }).click());
  await sign.getByRole('button', { name: 'Reject' }).click();

  const text = await reportSays(page, 'sign with wallet');
  assert.match(text, /✗ sign with wallet — you declined in the wallet/);
  assert.doesNotMatch(text, /verify on the server/);
  assert.equal((await walletCall('status')).activity[0].outcome, 'declined');
  await page.close();
});

test('closing the approval window counts as refusing', async () => {
  await resetWallet('5c'.repeat(32));
  const { page, connect } = await startLogin();
  await connect.close();
  assert.match(await reportSays(page, 'declined'), /declined/i);
  assert.equal(await page.evaluate(() => window.cardano.cardafinweb.isEnabled()), false);
  await page.close();
});

test('a wallet on Mainnet is stopped by the page before anything is signed', async () => {
  await resetWallet('5d'.repeat(32));
  await walletCall('setNetwork', 1);
  const startedAt = Date.now();
  const { page, connect } = await startLogin();
  await connect.getByRole('button', { name: 'Connect' }).click();
  await reportSays(page, 'wallet is on Mainnet');
  const { activity } = await walletCall('status');
  const since = activity.filter((a) => a.at >= startedAt);
  assert.deepEqual(since.map((a) => a.kind), ['connect'], 'the connection, and no signature request');
  await page.close();
});

test('a signature cannot be used twice: replaying it from the page is refused by the server', async () => {
  await resetWallet('5f'.repeat(32));
  const page = await context.newPage();
  await page.goto(`${baseUrl}/build`);

  // Drive CIP-30 directly from the page, as any dApp script could.
  const connect = await approvalWindow(() => page.evaluate(() => { window.__api = window.cardano.cardafinweb.enable(); }));
  await connect.getByRole('button', { name: 'Connect' }).click();
  const flow = page.evaluate(async () => {
    const api = await window.__api;
    const post = (p, body) => fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(async (r) => ({ status: r.status, body: await r.json() }));
    const challenge = (await post('/v1/identity/challenge', { domain: location.host })).body;
    const [reward] = await api.getRewardAddresses();
    const hex = [...new TextEncoder().encode(challenge.message)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const signature = await api.signData(reward, hex);
    const body = { nonce: challenge.nonce, domain: location.host, signature };
    return [await post('/v1/identity/verify', body), await post('/v1/identity/verify', body)];
  });
  const sign = await context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html') });
  await sign.getByRole('button', { name: 'Sign' }).click();

  const [first, second] = await flow;
  assert.equal(first.status, 200);
  assert.equal(second.status, 401);
  assert.equal(second.body.error.code, 'UNKNOWN_CHALLENGE');
  await page.close();
});
