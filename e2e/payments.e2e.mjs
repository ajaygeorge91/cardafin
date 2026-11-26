// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Paying people in a real browser: Alice finds @bob, sends ada and a token,
// reviews, signs in the test wallet; Bob sees it arrive in his inbox, at an
// address made for that payment, and moves it to his own account. Then an
// email that is not on cardafin: refused, nothing waits, no one is invited.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { ARTIFACTS, startHarness, WALLET_NAME } from './harness.mjs';

let h;
let n = 0;
before(async () => {
  h = await startHarness();
  await h.walletCall('forgetKey');
  await h.walletCall('loadTestWallets');
});
after(async () => { await h?.close(); });

async function signUp(username) {
  n += 1;
  const email = `${username}@example.com`;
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
  await page.fill('#username', username);
  await page.getByText(`✓ @${username} is available`).waitFor();
  await page.getByRole('button', { name: 'Create my profile' }).click();
  await page.waitForURL('**/profile');
  return page;
}

/** Sign back in by email (one browser, one session at a time). */
async function signIn(page, username) {
  const email = `${username}@example.com`;
  await h.context.clearCookies();
  await page.goto(`${h.baseUrl}/signin`);
  const before = h.inbox.list(email).length;
  await page.fill('#email', email);
  await page.press('#email', 'Enter');
  await page.locator('#code').waitFor({ state: 'visible' });
  let code;
  for (let i = 0; i < 50 && !code; i++) {
    if (h.inbox.list(email).length > before) code = h.inbox.latestCode(email);
    if (!code) await page.waitForTimeout(50);
  }
  await page.fill('#code', code);
  await page.waitForURL('**/profile');
}

async function addWallet(page, wallet) {
  await h.walletCall('selectWallet', wallet);
  await page.goto(`${h.baseUrl}/wallets`);
  await page.getByRole('button', { name: '+ Add a wallet' }).click();
  // The first time this site connects, a connect window; after that, straight to signing.
  const first = await h.approval(() => page.locator('#wallet-list').getByRole('button', { name: WALLET_NAME }).click());
  await first.locator('#connect:not([hidden]), #sign:not([hidden]), #account-keys:not([hidden])').first().waitFor();
  let next = first;
  if (await first.locator('#connect').isVisible()) next = await h.approval(() => first.getByRole('button', { name: 'Connect' }).click());
  if (await next.locator('#sign').isVisible()) {
    const after = await Promise.race([
      h.approval(() => next.getByRole('button', { name: 'Sign' }).click()).catch(() => null),
      page.locator('.group').first().waitFor().then(() => null),
    ]);
    // A site connected before without the account keys is asked for them once, now.
    if (after) await after.getByRole('button', { name: 'Share account keys' }).click();
  }
  await page.locator('.group').first().waitFor();
}

test('Alice pays @bob_e2e ada and a token; her wallet shows it and signs; Bob receives at a one-time address, then moves it to his account', async () => {
  await h.context.clearCookies();
  const bob = await signUp('bob_e2e');
  await addWallet(bob, 'bob');
  await bob.getByRole('button', { name: 'Receive' }).click();
  await bob.locator('#receive-into').waitFor();
  assert.match(await bob.locator('.receive-privacy').textContent(), /Private/, 'his wallet shared a spare account: private, with nothing to set up');

  await h.context.clearCookies();
  const alice = await signUp('alice_e2e');
  await addWallet(alice, 'alice');
  await alice.locator('#send-btn').click();
  await alice.waitForURL('**/send');
  await alice.fill('#to', '@bob_');
  await alice.locator('#suggest [data-username="bob_e2e"]').click();
  assert.match(await alice.locator('#chosen').textContent(), /@bob_e2e · a one-time address/);
  await alice.fill('#assets [data-unit="lovelace"] input', '25');
  const drip = await alice.locator('#add-asset option', { hasText: 'DRIP' }).getAttribute('value');
  await alice.selectOption('#add-asset', drip);
  await alice.fill(`#assets [data-unit="${drip}"] input`, '100');
  await alice.fill('#note', 'thanks for dinner');
  await alice.screenshot({ path: path.join(ARTIFACTS, 'pay1-form.png'), fullPage: true });
  await alice.getByRole('button', { name: 'Review' }).click();
  await alice.locator('#review').waitFor();
  assert.match(await alice.locator('#review-gets').textContent(), /25\.00 ₳[\s\S]*100 DRIP/);
  assert.equal(await alice.locator('#review-private').isVisible(), true, 'a one-time address');
  assert.match(await alice.locator('#review-lines').textContent(), /Network fee\s*0\.1\d ₳/);
  await alice.screenshot({ path: path.join(ARTIFACTS, 'pay2-review.png'), fullPage: true });

  const signWindow = await h.approval(() => alice.getByRole('button', { name: 'Sign in your wallet' }).click());
  assert.match(await signWindow.locator('#tx-outputs').textContent(), /To[\s\S]*25\.00 ₳ \+ 100000000 DRIP[\s\S]*Back to you/);
  await signWindow.screenshot({ path: path.join(ARTIFACTS, 'pay3-wallet.png') });
  await signWindow.getByRole('button', { name: 'Sign transaction' }).click();
  await alice.locator('#done', { hasText: 'Sent' }).waitFor();
  assert.match(await alice.locator('#done-text').textContent(), /25\.00 ₳ \+ 100 DRIP to @bob_e2e/);
  await alice.screenshot({ path: path.join(ARTIFACTS, 'pay4-done.png'), fullPage: true });

  // Bob: an email, a line in his activity, money in his inbox.
  assert.match(h.inbox.list('bob_e2e@example.com')[0]?.text ?? '', /@alice_e2e sent you 25\.00 ₳ \+ 100 DRIP/);
  await signIn(bob, 'bob_e2e');
  await bob.goto(`${h.baseUrl}/wallets`);
  await bob.locator('#activity [data-status="paid"]').waitFor();
  assert.match(await bob.locator('#activity').textContent(), /From @alice_e2e[\s\S]*thanks for dinner[\s\S]*\+25\.00 ₳/);
  await bob.screenshot({ path: path.join(ARTIFACTS, 'pay5-bob.png'), fullPage: true });
  await bob.locator('.group-head').first().click();
  await bob.waitForURL('**/wallet?id=*');
  await bob.locator('#s-accounts [data-account="1"]', { hasText: 'Your inbox · 1 of 100 one-time addresses used' }).waitFor();
  await h.walletCall('selectWallet', 'bob');
  const move = await h.approval(() => bob.getByRole('button', { name: 'Move to Account 0' }).click());
  assert.match(await move.locator('#tx-keys').textContent(), /account 1/, 'signed with the inbox account');
  await move.getByRole('button', { name: 'Sign transaction' }).click();
  await bob.locator('#toast', { hasText: 'Moved' }).waitFor();
  await bob.goto(`${h.baseUrl}/wallets`);
  await bob.locator('#activity [data-status="paid"]', { hasText: 'Moved to Account 0' }).waitFor();
});

test('paying an email that is not on cardafin is refused: nothing waits, no one is invited', async () => {
  await h.context.clearCookies();
  const carol = await signUp('carol_e2e');
  await addWallet(carol, 'carol');
  await carol.goto(`${h.baseUrl}/send`);
  await carol.fill('#to', 'newcomer@example.com');
  await carol.locator('#suggest button', { hasText: 'Pay this email' }).click();
  await carol.fill('#assets [data-unit="lovelace"] input', '5');
  await carol.getByRole('button', { name: 'Review' }).click();
  await carol.locator('#form-error', { hasText: 'No one on cardafin can be paid at that email' }).waitFor();
  assert.equal(await carol.locator('#review').isHidden(), true, 'nothing to sign');
  assert.equal(h.inbox.list('newcomer@example.com').length, 0, 'no invitation');
});

test('a wallet linked long ago, with no account key: it receives and pays anyway — nothing to set up', async () => {
  await h.context.clearCookies();
  const dana = await signUp('dana_e2e');
  // A single key: no accounts, no account key to share.
  const key = await h.walletCall('importKey', '5d'.repeat(32));
  await dana.goto(`${h.baseUrl}/wallets`);
  await dana.getByRole('button', { name: '+ Add a wallet' }).click();
  const first = await h.approval(() => dana.locator('#wallet-list').getByRole('button', { name: WALLET_NAME }).click());
  await first.locator('#connect:not([hidden]), #sign:not([hidden])').first().waitFor();
  const sign = (await first.locator('#connect').isVisible()) ? await h.approval(() => first.getByRole('button', { name: 'Connect' }).click()) : first;
  await sign.getByRole('button', { name: 'Sign' }).click();
  await dana.locator('.group').first().waitFor();

  // Receive: cardafin knows no address of it yet — the wallet gives one, silently.
  await dana.getByRole('button', { name: 'Receive' }).click();
  await dana.locator('#receive-into').waitFor();
  await dana.getByRole('button', { name: 'Get an address' }).click();
  await dana.locator('#receive .addr:not(.big)', { hasText: key.paymentAddress }).waitFor();

  // Someone pays her: it lands at that address.
  await fetch(`${h.baseUrl}/testnet/api/fund`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: key.paymentAddress, ada: 40 }) });
  // She pays @carol_e2e from it: coins found by her stake key, her wallet signs with its one key.
  await dana.goto(`${h.baseUrl}/send`);
  await dana.fill('#to', 'carol_e2e');
  await dana.locator('#suggest [data-username="carol_e2e"]').click();
  await dana.fill('#assets [data-unit="lovelace"] input', '12');
  await dana.getByRole('button', { name: 'Review' }).click();
  await dana.locator('#review').waitFor();
  const win = await h.approval(() => dana.getByRole('button', { name: 'Sign in your wallet' }).click());
  await win.getByRole('button', { name: 'Sign transaction' }).click();
  await dana.locator('#done', { hasText: 'Sent' }).waitFor();
  assert.match(await dana.locator('#done-text').textContent(), /12\.00 ₳ to @carol_e2e/);
});

test('between my own accounts: the page says which account can sign now; signed another way, with the whole transaction pasted back', async () => {
  await h.context.clearCookies();
  const erin = await signUp('erin_e2e');
  await addWallet(erin, 'erin');
  await erin.goto(`${h.baseUrl}/wallets`);
  await erin.locator('#sign-note', { hasText: 'is on “Erin”' }).waitFor();
  assert.ok(await erin.locator('.acct-row .tag.sign').count() >= 2, 'the test wallet signs for every account of Erin');

  await erin.goto(`${h.baseUrl}/send?mode=own`);
  await erin.locator('#main').waitFor();
  await erin.locator('#sign-status .sign-line.now').waitFor();
  const from = await erin.locator('#from').inputValue();
  const target = await erin.locator('#to-own').inputValue();
  assert.notEqual(from, target);
  await erin.fill('#assets [data-unit="lovelace"] input', '12.5');
  await erin.getByRole('button', { name: 'Review' }).click();
  await erin.locator('#review').waitFor();
  assert.match(await erin.locator('#review-who').textContent(), /You move[\s\S]*Erin · Account/);

  // Sign it elsewhere: here, with the test wallet's keys in this process, as a hardware wallet or cardano-cli would.
  await erin.locator('#elsewhere summary').click();
  const txHex = await erin.locator('#elsewhere textarea[readonly]').inputValue();
  const { decodeTx, encodeTx } = await import('../src/core/tx.ts');
  const { TEST_WALLETS } = await import('../test-wallet/fixtures/test-wallets.js');
  const { mnemonicToEntropy } = await import('../test-wallet/lib/bip39.js');
  const { hdAccount } = await import('../test-wallet/lib/hd.js');
  const { signExtended } = await import('../test-wallet/lib/ed25519.js');
  const tx = decodeTx(Buffer.from(txHex, 'hex'));
  assert.ok(tx.ok);
  const entropy = await mnemonicToEntropy(TEST_WALLETS.find((w) => w.id === 'erin').mnemonic);
  const witnesses = [];
  for (let a = 0; a < 4 && witnesses.length < tx.value.body.requiredSigners.length; a++) {
    const acct = await hdAccount(entropy, a);
    for (let i = 0; i < 60; i++) {
      for (const role of [0, 1]) {
        const k = await acct.key(role, i);
        if (tx.value.body.requiredSigners.includes(Buffer.from(k.keyHash).toString('hex'))) {
          witnesses.push({ vkey: Buffer.from(k.publicKey).toString('hex'), signature: Buffer.from(await signExtended(k.extended, Buffer.from(tx.value.hash, 'hex'))).toString('hex') });
        }
      }
    }
  }
  const signed = Buffer.from(encodeTx(tx.value.bodyBytes, witnesses)).toString('hex');
  await erin.locator('#elsewhere textarea:not([readonly])').fill(signed);
  await erin.getByRole('button', { name: 'Submit the signed transaction' }).click();
  await erin.locator('#done', { hasText: 'Moved' }).waitFor();
  assert.match(await erin.locator('#done-text').textContent(), /12\.50 ₳ to Erin · Account/);
  await erin.goto(`${h.baseUrl}/wallets`);
  await erin.locator('#activity [data-status="paid"]', { hasText: 'Moved to Erin · Account' }).waitFor();
});
