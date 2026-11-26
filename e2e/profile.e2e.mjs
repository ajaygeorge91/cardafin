// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Profiles in a real browser: the landing page, email sign-up, a username,
// attaching the test wallet, signing back in with it — and the wallet-first
// path, where a wallet with no profile is asked for an email, then attached.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { createWallet } from '../test-wallet/lib/cip30.js';
import { parsePrivateKey } from '../test-wallet/lib/keys.js';
import { ARTIFACTS, startHarness, WALLET_NAME } from './harness.mjs';

let h;
before(async () => { h = await startHarness(); });
// Each journey starts signed out.
beforeEach(async () => { await h.context.clearCookies(); });
after(async () => { await h?.close(); });

async function stakeOf(keyHex) {
  return (await createWallet(parsePrivateKey(keyHex), 0)).rewardAddress;
}

/** Email → code (read from the test inbox) on the sign-in page. */
async function emailCode(page, email, field = '#email') {
  await page.fill(field, email);
  await page.press(field, 'Enter');
  await page.locator('#code').waitFor({ state: 'visible' });
  let code;
  for (let i = 0; i < 50 && !code; i++) {
    code = h.inbox.latestCode(email);
    if (!code) await page.waitForTimeout(50);
  }
  assert.ok(code, `a code reached the test inbox for ${email}`);
  await page.fill('#code', code); // six digits submit on their own
}

async function chooseUsername(page, username) {
  await page.locator('#username').waitFor({ state: 'visible' });
  await page.fill('#username', username);
  await page.getByText(`✓ @${username} is available`).waitFor();
  await page.getByRole('button', { name: 'Create my profile' }).click();
}

test('email first: sign up, choose a username, attach a wallet, sign out, sign back in with the wallet', async () => {
  const key = '6a'.repeat(32);
  const stake = await stakeOf(key);
  await h.resetWallet(key);
  const page = await h.context.newPage();

  await page.goto(`${h.baseUrl}/`);
  await page.screenshot({ path: path.join(ARTIFACTS, 'p1-landing.png') });
  await page.getByRole('link', { name: 'Create your profile' }).first().click();
  await page.waitForURL('**/signin');

  await emailCode(page, 'ajay@example.com');
  await chooseUsername(page, 'ajay_george_e2e');
  await page.waitForURL('**/profile');
  await page.getByRole('heading', { name: '@ajay_george_e2e' }).waitFor();
  await page.getByText('Next, add the wallet you use').waitFor();

  await page.goto(`${h.baseUrl}/wallets`);
  await page.getByRole('button', { name: '+ Add a wallet' }).click();
  const connect = await h.approval(() => page.getByRole('button', { name: WALLET_NAME }).click());
  assert.equal(await connect.locator('#connect-keys').isHidden(), true, 'a single key has no account keys to offer');
  const sign = await h.approval(() => connect.getByRole('button', { name: 'Connect' }).click());
  assert.match(await sign.locator('#sign-message').textContent(), /wants you to link your Cardano wallet to your account/);
  await sign.getByRole('button', { name: 'Sign' }).click();
  await page.locator(`[data-stake-addresses~="${stake}"]`).waitFor();
  assert.match(await page.locator(`[data-stake-addresses~="${stake}"]`).textContent(), /Imported key/, "named by the wallet, not the app");
  await page.screenshot({ path: path.join(ARTIFACTS, 'p2-profile.png'), fullPage: true });

  // Signing out lives on the profile page, not in the header.
  await page.goto(`${h.baseUrl}/profile`);
  await page.locator('#signout').click();
  await page.waitForURL(`${h.baseUrl}/`);
  await page.locator('.nav').getByRole('link', { name: 'Sign in', exact: true }).waitFor();
  assert.equal(await page.locator('.nav [data-signed-in]').isHidden(), true, 'the header no longer shows a profile');

  await page.goto(`${h.baseUrl}/signin`);
  // Already connected to this site, so the wallet only asks to sign.
  const loginSign = await h.approval(() => page.getByRole('button', { name: WALLET_NAME }).click());
  assert.match(await loginSign.locator('#sign-message').textContent(), /wants you to sign in with your Cardano wallet/);
  await loginSign.getByRole('button', { name: 'Sign' }).click();
  await page.waitForURL('**/profile');
  await page.locator(`[data-stake-addresses~="${stake}"]`).waitFor();
  await page.goto(`${h.baseUrl}/wallets`);
  await page.locator(`.group[data-stake-addresses~="${stake}"]`).getByText('signed in with this').waitFor();

  await page.goto(`${h.baseUrl}/`);
  await page.locator('[data-me-name]').getByText('@ajay_george_e2e').waitFor();
  await page.close();
});

test('wallet first: a wallet with no profile is asked for an email, then attached to the new profile', async () => {
  const key = '6b'.repeat(32);
  const stake = await stakeOf(key);
  await h.resetWallet(key);
  const page = await h.context.newPage();
  await page.goto(`${h.baseUrl}/signin#wallet`);

  const connect = await h.approval(() => page.getByRole('button', { name: WALLET_NAME }).click());
  const sign = await h.approval(() => connect.getByRole('button', { name: 'Connect' }).click());
  await sign.getByRole('button', { name: 'Sign' }).click();

  await page.getByRole('heading', { name: "This wallet isn't on a profile yet" }).waitFor();
  assert.equal(await page.locator('[data-step="no-account"] [data-pending-address]').textContent(), `${stake.slice(0, 18)}…${stake.slice(-8)}`);
  await page.screenshot({ path: path.join(ARTIFACTS, 'p3-no-account.png') });

  await emailCode(page, 'wallet.first@example.com', '#email-2');
  await chooseUsername(page, 'wallet_first_user');
  await page.getByRole('heading', { name: 'Attach your wallet' }).waitFor();
  const link = await h.approval(() => page.getByRole('button', { name: 'Attach this wallet' }).click());
  assert.match(await link.locator('#sign-message').textContent(), /link your Cardano wallet/);
  await link.getByRole('button', { name: 'Sign' }).click();

  await page.waitForURL('**/profile');
  await page.getByText('Wallet attached.').waitFor();
  await page.locator(`[data-stake-addresses~="${stake}"]`).waitFor();
  await page.close();
});

test('a wallet already on another profile cannot be attached to a second one', async () => {
  await h.resetWallet('6a'.repeat(32)); // the wallet from the first test, on @ajay_george_e2e
  const page = await h.context.newPage();
  await page.goto(`${h.baseUrl}/signin`);
  await emailCode(page, 'someone.else@example.com');
  await chooseUsername(page, 'someone_else_here');
  await page.waitForURL('**/profile');

  await page.goto(`${h.baseUrl}/wallets`);
  await page.getByRole('button', { name: '+ Add a wallet' }).click();
  const connect = await h.approval(() => page.getByRole('button', { name: WALLET_NAME }).click());
  const sign = await h.approval(() => connect.getByRole('button', { name: 'Connect' }).click());
  await sign.getByRole('button', { name: 'Sign' }).click();
  await page.getByText('This sign-in method already belongs to another profile.').waitFor();
  assert.equal(await page.locator('.group').count(), 0);
  await page.close();
});
