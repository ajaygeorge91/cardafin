// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallet management in a real browser, against the seeded test network,
// with the test wallet extension holding the ten test wallets. Each test is
// one person's afternoon: attach a wallet, find what is hidden in it, add
// stake accounts, move a pool, and watch the chain change from the harness.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { ARTIFACTS, startHarness, WALLET_NAME } from './harness.mjs';

let h;
let n = 0;
before(async () => { h = await startHarness(); });
after(async () => { await h?.close(); });
beforeEach(async () => {
  await h.context.clearCookies();
  await h.walletCall('forgetKey');
  await h.walletCall('loadTestWallets');
  await fetch(`${h.baseUrl}/testnet/api/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
});

async function harness(action, body) {
  const res = await fetch(`${h.baseUrl}/testnet/api/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const data = await res.json();
  assert.ok(res.ok, JSON.stringify(data));
  return data;
}

/** A fresh profile, signed in, in a new page. */
async function newProfile() {
  n += 1;
  const email = `wallets${n}@example.com`;
  const page = await h.context.newPage();
  await page.goto(`${h.baseUrl}/signin`);
  await page.fill('#email', email);
  await page.press('#email', 'Enter');
  await page.locator('#code').waitFor({ state: 'visible' });
  let code;
  for (let i = 0; i < 50 && !code; i++) {
    code = h.inbox.latestCode(email);
    if (!code) await page.waitForTimeout(50);
  }
  await page.fill('#code', code);
  await page.fill('#username', `tester${n}`);
  await page.getByText(`✓ @tester${n} is available`).waitFor();
  await page.getByRole('button', { name: 'Create my profile' }).click();
  await page.waitForURL('**/profile');
  return page;
}

/**
 * From the profile: add the wallet. One window connects and (unless told
 * not to) shares every account key; a second signs the link message.
 */
async function attach(page, { shareKeys = true } = {}) {
  await page.goto(`${h.baseUrl}/wallets`);
  await page.getByRole('button', { name: '+ Add a wallet' }).click();
  const connect = await h.approval(() => page.locator('#wallet-list').getByRole('button', { name: WALLET_NAME }).click());
  assert.equal(await connect.locator('#connect-keys').isVisible(), true, 'the connect window offers the account keys');
  if (!shareKeys) await connect.locator('#connect-keys-check').uncheck();
  const sign = await h.approval(() => connect.getByRole('button', { name: 'Connect' }).click());
  assert.match(await sign.locator('#sign-message').textContent(), /link your Cardano wallet/);
  await sign.getByRole('button', { name: 'Sign' }).click();
  await page.locator('.group').first().waitFor();
}

/** Open a wallet from the profile, in Advanced mode (every path, number and menu). */
async function openWallet(page, name) {
  await page.locator('.group', { hasText: name }).locator('.group-head').click();
  await page.waitForURL('**/wallet?id=*');
  await page.locator('#s-balance, #tabs .tab').first().waitFor();
  if (!(await page.locator('#advanced').isChecked())) await page.locator('#advanced').check();
  await page.locator('#tabs .tab').first().waitFor();
}

const found = (page) => page.locator('[data-found]').evaluateAll((rows) => rows.map((r) => r.dataset.found).sort());
/** Each account row under a wallet on the profile, as its pieces of text joined by spaces. */
const accountRows = (page, name) => page.locator('.group', { hasText: name }).locator('.acct-row').evaluateAll((rows) => rows.map((r) => {
  const walker = document.createTreeWalker(r, NodeFilter.SHOW_TEXT);
  const parts = [];
  while (walker.nextNode()) if (walker.currentNode.textContent.trim()) parts.push(walker.currentNode.textContent.trim());
  return parts.join(' ');
}));

test('Frank: one connect shares his accounts; funds deep down are found; tracking 100 brings them into the list', async () => {
  await h.walletCall('selectWallet', 'frank');
  const page = await newProfile();
  await attach(page);
  const rows = await accountRows(page, 'Frank');
  assert.match(rows[0], /Account 0 ECO ✓ proven yours .*1,579\.00 ₳/);
  assert.match(rows[1], /Account 1 available · not used yet/, 'the next account, offered');
  assert.match(await page.locator('.group-head').textContent(), /shared together by Cardafin Web Wallet/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'w0-profile-frank.png'), fullPage: true });
  await openWallet(page, 'Frank');

  assert.match(await page.locator('#tabs').textContent(), /Account 0\s*ECO/);
  assert.deepEqual(await found(page), ['external/50', 'external/99', 'internal/75']);
  assert.equal(await page.locator('#rows tr').count(), 20, 'the first 20 receive addresses, by default');
  assert.equal(await page.locator('#rows tr').first().locator('td.path').textContent(), "m/1852'/1815'/0'/0/0");
  assert.match(await page.locator('#track-raise').textContent(), /Furthest used is #99, past the 20 you track/);
  assert.match(await page.locator('#key-kv').textContent(), /acct_xvk1/);
  assert.match(await page.locator('#key-kv').textContent(), /Furthest used\s*receive #99 · change #75/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'w1-frank.png'), fullPage: true });

  await page.locator('[data-found="external/99"]').getByRole('button', { name: 'Track up to #99' }).click();
  await page.locator('#rows tr[data-index="99"]').waitFor();
  assert.match(await page.locator('#rows tr[data-index="99"]').textContent(), /used\s*999\.00/);
  assert.match(await page.locator('#rows tr[data-index="50"]').textContent(), /500\.00/);
  assert.deepEqual(await found(page), ['internal/75'], 'only the change address is still outside');
  assert.equal(await page.locator('#count').inputValue(), '100');

  // Enterprise: one by one, so it is the number that decides. 100 reaches 99.
  await page.locator('#chains button[data-chain="enterprise"]').click();
  assert.match(await page.locator('#scan').textContent(), /Looked at #0–#19/);
  await page.locator('#presets button[data-preset="100"]').click();
  await page.locator('#rows tr[data-index="99"]', { hasText: 'used' }).waitFor();
  assert.match(await page.locator('#totals').textContent(), /1,678\.00 ₳/, 'the enterprise find counts in the total');
  assert.match(await page.locator('#totals').textContent(), /1\s*NFT/);

  // Everything tracked, in one list, and out as CSV.
  await page.goto(`${h.baseUrl}/tracked`);
  await page.locator('#summary', { hasText: 'Tracking' }).waitFor();
  assert.match(await page.locator('#summary').textContent(), /Tracking 241 addresses across 1 stake account/);
  await page.locator('[data-filter="found"]').click();
  assert.equal(await page.locator('#rows tr').count(), 1, 'only change 75 is still further down');
  await page.locator('[data-filter="all"]').click();
  await page.screenshot({ path: path.join(ARTIFACTS, 'w4-tracked.png') });
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-csv').click()]);
  const csv = await (await import('node:fs/promises')).readFile(await download.path(), 'utf8');
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines[0], 'wallet,account,kind,path,address,status,where,ada,lovelace,rewards_ada,tokens,nfts,stake_address');
  assert.equal(lines.length, 1 + 242);
  assert.ok(lines.some((l) => l.startsWith("Frank,0,enterprise,m/1852'/1815'/0'/0/99,") && l.includes(',used,tracked,99.000000,')));
});

test('simple mode first: a balance, staking in words, what was found, where to receive — Advanced one switch away, remembered', async () => {
  await h.walletCall('selectWallet', 'carol');
  const page = await newProfile();
  await attach(page);
  await page.locator('.group', { hasText: 'Carol' }).locator('.group-head').click();
  await page.waitForURL('**/wallet?id=*');
  await page.locator('#s-balance', { hasText: '1,099.00 ₳' }).waitFor();
  assert.equal(await page.locator('#tabs').isHidden(), true, 'no tabs, no paths, no numbers');
  assert.equal(await page.locator('#kinds').isHidden(), true);
  assert.match(await page.locator('#s-stake').textContent(), /Staked with GOLD[\s\S]*0\.52 ₳ rewards so far/);
  assert.equal(await page.locator('#s-found').isHidden(), true, 'enterprise 33, past a gap of 23, is not found automatically');
  assert.match(await page.locator('#s-accounts [data-account="0"]').textContent(), /Account 0[\s\S]*proven yours[\s\S]*GOLD · Golden Hour/);
  assert.match(await page.locator('#s-accounts [data-available="1"]').textContent(), /available/);
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  await page.locator('#receive-into').waitFor();
  assert.match(await page.locator('.receive-privacy').textContent(), /Private/, 'her wallet shared a spare account: private, nothing to set up');
  assert.match(await page.locator('#s-receive').textContent(), /@tester\d+/, 'the username first');
  await page.getByRole('button', { name: 'Get an address' }).click();
  await page.locator('#s-receive .addr:not(.big)', { hasText: 'addr_test1v' }).waitFor();
  assert.match(await page.locator('#s-receive').textContent(), /A one-time address/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'w6-simple.png'), fullPage: true });

  // Staking, simply: choose a pool right on the account.
  await page.locator('#s-accounts [data-account="0"]').getByRole('button', { name: 'Change pool' }).click();
  const proof = await h.approval(() => page.locator('#s-accounts [data-pool="STAR"]').getByRole('button', { name: 'Choose' }).click());
  await proof.getByRole('button', { name: 'Sign' }).click();
  await page.locator('#s-stake', { hasText: 'Staked with STAR' }).waitFor();

  await page.locator('#advanced').check();
  await page.locator('#tabs .tab').first().waitFor();
  assert.equal(await page.locator('#simple-view').isHidden(), true);
  await page.reload();
  await page.locator('#tabs .tab').first().waitFor();
  assert.equal(await page.locator('#advanced').isChecked(), true, 'remembered for this wallet');
  await page.locator('#advanced').uncheck();
  await page.locator('#s-balance').waitFor();
});

test('Erin: all four accounts in one connect; gap-limit edges; a label; moving a pool with the stake key\'s signature', async () => {
  await h.walletCall('selectWallet', 'erin');
  const page = await newProfile();
  await attach(page);
  const rows = await accountRows(page, 'Erin');
  assert.equal(rows.length, 5);
  assert.match(rows[0], /Account 0 STAR ✓ proven yours/);
  for (const [i, pool] of [[1, 'BLUE'], [2, 'GOLD'], [3, 'FULL']]) assert.match(rows[i], new RegExp(`Account ${i} ${pool} 👁 watching · not proven`));
  assert.match(await page.locator('#watching').textContent(), /Also watching 460\.00 ₳/, 'accounts 1–3 did not sign: watched, not counted');
  assert.match(rows[4], /Account 4 available/);
  await openWallet(page, 'Erin');
  assert.match(await page.locator('#totals').textContent(), /605\.00 ₳/);

  // Gap edges on account 0's enterprise chain.
  await page.locator('#chains button[data-chain="enterprise"]').click();
  assert.deepEqual(await found(page), ['enterprise/20'], 'a gap of 19 is crossed; a gap of 20 is not');
  assert.match(await page.locator('#scan').textContent(), /Looked at #0–#40/);
  await page.locator('#chains button[data-chain="external"]').click();
  assert.match(await page.locator('#rows tr[data-index="5"]').textContent(), /used · empty/);

  // Account 1 proves it is Erin's: switch the wallet to it, one signature.
  await h.walletCall('selectAccount', 1);
  await page.locator('#tabs .tab', { hasText: 'Account 1' }).click();
  const prove = await h.approval(() => page.getByRole('button', { name: "Prove it's yours" }).click());
  assert.match(await prove.locator('#sign-message').textContent(), /link your Cardano wallet/);
  await prove.getByRole('button', { name: 'Sign' }).click();
  await page.locator('#access-tag', { hasText: 'proven yours' }).waitFor();
  assert.match(await page.locator('#watching-note').textContent(), /160\.00 ₳ of this is on accounts not proven yours/);

  // A kind, from the presets.
  await page.locator('#kinds button[data-kind="phone"]').click();
  await page.locator('#kinds button.on[data-kind="phone"]').waitFor();

  // Account 3 sits in an oversaturated pool: move it to STAR, signing with account 3.
  await h.walletCall('selectAccount', 3);
  await page.locator('#tabs .tab', { hasText: 'Account 3' }).click();
  assert.match(await page.locator('#pool-box').textContent(), /Oversaturated/);
  await page.getByRole('button', { name: 'Change pool' }).click();
  const proof = await h.approval(() => page.locator('[data-pool="STAR"]').getByRole('button', { name: 'Choose' }).click());
  assert.match(await proof.locator('#sign-message').textContent(), /prove that you hold this Cardano wallet/);
  assert.match(await proof.locator('#sign-address-label').textContent(), /stake address/);
  await proof.getByRole('button', { name: 'Sign' }).click();
  await page.locator('#pool-box', { hasText: 'Starlight Stake' }).waitFor();
  assert.match(await page.locator('#pool-box').textContent(), /From epoch 502/);
  assert.match(await page.locator('#tabs .tab.on').textContent(), /STAR/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'w2-erin.png'), fullPage: true });

  const profile = await (await fetch(`${h.baseUrl}/testnet/api/overview`)).json();
  assert.equal(profile.wallets.find((w) => w.id === 'erin').accounts[3].pool, 'STAR', 'the test network agrees');
  await page.goto(`${h.baseUrl}/wallets`);
  await page.locator('.group', { hasText: 'Erin' }).locator('.ic.kind', { hasText: '📱' }).waitFor();
});

test('paste Bob\'s account key: watch-only, everything visible, and it cannot sign in', async () => {
  await h.walletCall('selectWallet', 'bob');
  const { acctXvk } = await h.walletCall('exportAccountKey');
  const page = await newProfile();
  await page.goto(`${h.baseUrl}/wallets`);
  await page.getByRole('button', { name: '+ Add a wallet' }).click();
  await page.getByRole('tab', { name: 'Paste an account key' }).click();
  await page.fill('#paste-key', 'abandon '.repeat(11) + 'about');
  await page.getByRole('button', { name: 'Add account key' }).click();
  await page.locator('#add-error', { hasText: 'recovery phrase' }).waitFor();
  await page.fill('#paste-key', acctXvk);
  await page.fill('#paste-index', '0');
  await page.getByRole('button', { name: 'Add account key' }).click();
  await page.locator('.group', { hasText: 'Watched ·' }).waitFor();
  const rows = await accountRows(page, 'Watched ·');
  assert.match(rows[0], /Account 0 not staked 👁 watching · not proven/);
  assert.match(await page.locator('.group-head').textContent(), /pasted account key/);
  assert.match(await page.locator('#totals').textContent(), /0\.00 ₳/, 'not proven yours: not in the portfolio');
  assert.match(await page.locator('#watching').textContent(), /Also watching 118\.20 ₳/);
  await openWallet(page, 'Watched ·');
  assert.match(await page.locator('#totals').textContent(), /21\s*NFTs/, 'but everything is visible');
  await page.goto(`${h.baseUrl}/wallets`);
  await page.screenshot({ path: path.join(ARTIFACTS, 'w5-watch.png'), fullPage: true });

  // Bob's wallet itself is on no profile: watching it gave no way in.
  // Signing out lives on the profile page, not in the header.
  await page.goto(`${h.baseUrl}/profile`);
  await page.locator('#signout').click();
  await page.waitForURL(`${h.baseUrl}/`);
  await page.goto(`${h.baseUrl}/signin#wallet`);
  const connect = await h.approval(() => page.getByRole('button', { name: WALLET_NAME }).click());
  const sign = await h.approval(() => connect.getByRole('button', { name: 'Connect' }).click());
  await sign.getByRole('button', { name: 'Sign' }).click();
  await page.getByRole('heading', { name: "This wallet isn't on a profile yet" }).waitFor();
});

test('the harness changes the chain, and the profile sees it', async () => {
  // Alice: everything she holds is within the first 20, so what the harness
  // adds further down is plain to see. (Each test wallet is on one profile
  // only — the profiles survive a network reset — so each test uses its own.)
  await h.walletCall('selectWallet', 'alice');
  const page = await newProfile();
  await attach(page);
  await openWallet(page, 'Alice');
  const manageUrl = page.url();
  assert.equal(await page.locator('#found-card').isHidden(), true, 'nothing outside the first 20 yet');

  await harness('fund', { wallet: 'alice', account: 0, kind: 'base', role: 'external', index: 60, ada: 60 });

  const panel = await h.context.newPage();
  await panel.goto(`${h.baseUrl}/testnet`);
  await panel.locator('[data-wallet="alice"]').waitFor();
  await panel.selectOption('#f-wallet', 'alice');
  await panel.fill('#f-index', '61');
  await panel.fill('#f-ada', '61');
  await panel.locator('#f-nft').check();
  await panel.getByRole('button', { name: 'Send', exact: true }).click();
  await panel.locator('#fund-result', { hasText: "m/1852'/1815'/0'/0/61" }).waitFor();
  const before = Number((await panel.locator('.stat.epoch b').textContent()).trim());
  const rewardsBefore = await page.locator('#rewards').textContent();
  await panel.getByRole('button', { name: 'Next epoch' }).click();
  await panel.locator('.stat.epoch b', { hasText: String(before + 1) }).waitFor();
  await panel.screenshot({ path: path.join(ARTIFACTS, 'w3-harness.png'), fullPage: true });

  await page.goto(manageUrl);
  await page.locator('[data-found="external/61"]').waitFor();
  assert.deepEqual(await found(page), ['external/60', 'external/61']);
  assert.match(await page.locator('[data-found="external/61"]').textContent(), /61\.00 ₳[\s\S]*1 NFT/);
  assert.notEqual(await page.locator('#rewards').textContent(), rewardsBefore, 'an epoch passed: more rewards');

  await panel.getByRole('button', { name: 'Reset network' }).click();
  await panel.locator('.stat.epoch b', { hasText: '500' }).waitFor();
  await page.reload();
  await page.locator('#tabs .tab').first().waitFor();
  assert.equal(await page.locator('#found-card').isHidden(), true, 'back to the seeded scenario');
});

test('a single-key wallet shares no account key: only its base addresses, paths unknown', async () => {
  const keyHex = '7c'.repeat(32);
  const status = await h.walletCall('importKey', keyHex);
  await harness('fund', { address: status.paymentAddress, ada: 42 });
  const page = await newProfile();
  await page.goto(`${h.baseUrl}/wallets`);
  await page.getByRole('button', { name: '+ Add a wallet' }).click();
  const connect = await h.approval(() => page.locator('#wallet-list').getByRole('button', { name: WALLET_NAME }).click());
  const sign = await h.approval(() => connect.getByRole('button', { name: 'Connect' }).click());
  await sign.getByRole('button', { name: 'Sign' }).click();
  await page.locator('.group').first().waitFor();
  await openWallet(page, 'Imported key');
  await page.locator('#no-key').waitFor();
  assert.equal(await page.locator('#chain-view').isHidden(), true);
  assert.match(await page.locator('#found').textContent(), /Base address[\s\S]*42\.00 ₳[\s\S]*path unknown/);
});
