// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer in a real browser, over the seeded test network: from the
// latest transactions into one, through its outputs to an address and its
// stake account, names on and off; search; and a token minted from the
// harness showing up on chain.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { ARTIFACTS, startHarness } from './harness.mjs';

let h;
before(async () => {
  h = await startHarness();
  await fetch(`${h.baseUrl}/testnet/api/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
});
after(async () => { await h?.close(); });

test('home → a transaction → an address → its stake account; names can be switched off', async () => {
  const page = await h.context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${h.baseUrl}/explorer`);
  await page.getByRole('heading', { name: 'Explorer' }).waitFor();
  assert.match(await page.locator('.stat.lead').innerText(), /Epoch 500/);
  const rows = page.locator('.txrow');
  assert.equal(await rows.count(), 15, 'a page of the latest transactions');

  // A café payment: someone → Heidi.
  await page.locator('.txrow', { hasText: '→ Heidi' }).first().click();
  await page.getByRole('heading', { name: 'Transaction' }).waitFor();
  assert.match(await page.locator('.story').innerText(), /Heidi/);
  assert.ok(await page.locator('.io .utxo').count() >= 2, 'inputs and outputs');
  await page.locator('.io .card', { hasText: 'Outputs' }).locator('a.addr', { hasText: 'addr_test1' }).first().click();
  await page.locator('.eyebrow', { hasText: /address/i }).waitFor();
  assert.match(await page.locator('h1').innerText(), /Heidi · receive \d+|Café customer|Grace|Ivan/);

  await page.goto(`${h.baseUrl}/explorer?q=heidi`);
  await page.waitForURL(/stake=/);
  await page.getByRole('heading', { name: 'Heidi' }).waitFor();
  assert.match(await page.locator('.facts').innerText(), /ECO/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'explorer-stake.png'), fullPage: false });

  await page.locator('#labels').uncheck();
  await page.getByRole('heading', { name: 'Stake account' }).waitFor();
  assert.equal(await page.getByText('Heidi · receive').count(), 0, 'no test-network names with the switch off');
  await page.locator('#labels').check();
  await page.getByRole('heading', { name: 'Heidi' }).waitFor();
  assert.deepEqual(errors, []);
  await page.close();
});

test('search: a ticker finds the token, nonsense finds nothing, an unknown id is "not on this network"', async () => {
  const page = await h.context.newPage();
  await page.goto(`${h.baseUrl}/explorer`);
  await page.fill('#q', 'IVN');
  await page.press('#q', 'Enter');
  await page.waitForURL(/asset=/);
  await page.getByRole('heading', { name: 'IvanCoin · IVN' }).waitFor();
  assert.match(await page.locator('.idline').innerText(), /^asset1/);
  assert.match(await page.locator('.facts').innerText(), /990,000 IVN/);

  await page.fill('#q', 'no-such-thing-here');
  await page.press('#q', 'Enter');
  await page.getByRole('heading', { name: 'Nothing found' }).waitFor();

  await page.goto(`${h.baseUrl}/explorer?tx=${'ab'.repeat(32)}`);
  await page.getByText('Not on this network.').waitFor();
  await page.close();
});

test('a token minted from the harness is on chain: the newest transaction, with its supply', async () => {
  const res = await fetch(`${h.baseUrl}/testnet/api/mint`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallet: 'judy', account: 1, name: 'E2E Coin', ticker: 'EEC', decimals: 1, quantity: 42.5 }),
  });
  const minted = await res.json();
  assert.ok(res.ok, JSON.stringify(minted));
  const page = await h.context.newPage();
  await page.goto(`${h.baseUrl}/explorer`);
  await page.locator('.txrow').first().waitFor();
  assert.match(await page.locator('.txrow').first().innerText(), /Faucet → Judy/);
  await page.goto(`${h.baseUrl}/explorer?asset=${minted.fingerprint}`);
  await page.getByRole('heading', { name: 'E2E Coin · EEC' }).waitFor();
  assert.match(await page.locator('.facts').innerText(), /42\.5 EEC/);
  await page.close();
});

test('the header is the same on every page, with the Dev menu on the dev server; /testnet lists users and links their public profiles', async () => {
  // Someone signs up, through the API.
  const email = 'header-e2e@example.com';
  const post = (p, body, cookie) => fetch(`${h.baseUrl}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  await post('/v1/sessions/email/start', { email });
  const verified = await post('/v1/sessions/email/verify', { email, code: h.inbox.latestCode(email) });
  const cookie = verified.headers.getSetCookie().find((c) => c.startsWith('cardafin_session='))?.split(';')[0];
  assert.ok((await post('/v1/profiles/username', { username: 'header_e2e' }, cookie)).ok);
  assert.ok((await post('/v1/profiles/me', { displayName: 'Header Tester' }, cookie)).ok);

  const page = await h.context.newPage();
  for (const path of ['/', '/explorer', '/help', '/build', '/testnet']) {
    await page.goto(`${h.baseUrl}${path}`);
    await page.locator('.dev-menu').waitFor();
    assert.deepEqual(await page.locator('.nav-links a').allInnerTexts(), ['Profile', 'Wallets', 'Explorer', 'Help'], path);
    assert.equal(await page.getByRole('button', { name: 'Sign out' }).count(), 0, `${path}: no sign-out in the header`);
  }
  await page.locator('.dev-menu summary').click();
  assert.deepEqual(await page.locator('.dev-pop a b').allInnerTexts(), ['Test network', 'Test inbox', 'Drafts', "How it's built"]);

  await page.goto(`${h.baseUrl}/testnet`);
  const row = page.locator('.user', { hasText: email });
  await row.waitFor();
  assert.match(await row.innerText(), /@header_e2e/);
  await row.getByRole('link', { name: 'Header Tester' }).click();
  await page.waitForURL(/\/@header_e2e$/);
  await page.getByRole('heading', { name: 'Header Tester' }).waitFor();
  assert.equal((await page.locator('#person').innerText()).includes(email), false, 'a public profile never shows the email');
  assert.match(await page.locator('#person').innerText(), /Sign in/, 'a visitor is asked to sign in to pay');
  await page.close();
});
