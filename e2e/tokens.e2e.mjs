// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Making tokens in a real browser: Grace creates 1,000 GRC with two decimals,
// reviews, and her wallet shows "Mint 100000 Grace Coin" before it signs;
// the token is in her account and in the explorer. She mints more, burns
// some, and makes an NFT whose picture cardafin draws.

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


test('Grace makes a token, mints more, burns some — each signed in her wallet — and makes an NFT', async () => {
  await h.context.clearCookies();
  const page = await signUp('grace_e2e');
  await addWallet(page, 'grace');
  await page.getByRole('link', { name: 'Make a token' }).click();
  await page.waitForURL('**/tokens');
  await page.locator('#main').waitFor();
  assert.equal(await page.locator('#mine .empty').isVisible(), true);

  await page.fill('#name', 'Grace Coin');
  await page.fill('#ticker', 'grc');
  await page.fill('#decimals', '2');
  await page.fill('#amount', '1000');
  await page.fill('#description', 'Made in the e2e test.');
  await page.getByRole('button', { name: 'Review' }).click();
  await page.locator('#review').waitFor();
  assert.match(await page.locator('#r-title').textContent(), /1,000 GRC/);
  assert.match(await page.locator('#r-lines').textContent(), /Network fee\s*0\.\d\d ₳[\s\S]*open: mint more or burn later[\s\S]*asset1/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'tok1-review.png'), fullPage: true });
  const win = await h.approval(() => page.getByRole('button', { name: 'Sign in your wallet' }).click());
  assert.match(await win.locator('#tx-mint').textContent(), /Mint[\s\S]*100000 Grace Coin/, 'the wallet shows what it mints');
  await win.screenshot({ path: path.join(ARTIFACTS, 'tok2-wallet.png') });
  await win.getByRole('button', { name: 'Sign transaction' }).click();
  await page.locator('#done', { hasText: 'Your token exists' }).waitFor();
  const row = page.locator('#mine .tok', { hasText: 'Grace Coin · GRC' });
  await row.waitFor();
  assert.match(await row.textContent(), /1,000/);

  // More, then fewer.
  await row.locator('input').fill('250');
  const more = await h.approval(() => row.getByRole('button', { name: 'Mint more' }).click());
  await more.getByRole('button', { name: 'Sign transaction' }).click();
  await page.locator('#mine .tok', { hasText: '1,250' }).waitFor();
  const row2 = page.locator('#mine .tok', { hasText: 'Grace Coin · GRC' });
  await row2.locator('input').fill('50.5');
  const burn = await h.approval(() => row2.getByRole('button', { name: 'Burn' }).click());
  assert.match(await burn.locator('#tx-mint').textContent(), /Burn[\s\S]*5050 Grace Coin/);
  await burn.getByRole('button', { name: 'Sign transaction' }).click();
  await page.locator('#mine .tok', { hasText: '1,199.5' }).waitFor();

  // In the explorer: supply and its mints.
  const unit = decodeURIComponent((await page.locator('#mine .tok', { hasText: 'Grace Coin' }).getByRole('link', { name: 'Explorer' }).getAttribute('href')).split('asset=')[1]);
  const asset = await (await fetch(`${h.baseUrl}/v1/explorer/asset?id=${unit}`)).json();
  assert.equal(asset.supply, '119950');
  assert.equal(asset.ticker, 'GRC');
  assert.equal(asset.mints.length, 3);

  // An NFT, with a picture drawn from its name.
  await page.getByRole('tab', { name: 'NFT' }).click();
  await page.fill('#nft-name', 'Grace Art 01');
  await page.getByRole('button', { name: 'Review' }).click();
  await page.locator('#review').waitFor();
  assert.match(await page.locator('#r-lines').textContent(), /fixed after/);
  const nftWin = await h.approval(() => page.getByRole('button', { name: 'Sign in your wallet' }).click());
  await nftWin.getByRole('button', { name: 'Sign transaction' }).click();
  await page.locator('#done', { hasText: 'Your NFT exists' }).waitFor();
  await page.locator('#mine .tok', { hasText: 'Grace Art 01' }).waitFor();
  assert.match(await page.locator('#mine .tok', { hasText: 'Grace Art 01' }).textContent(), /1 of 1/);
  await page.screenshot({ path: path.join(ARTIFACTS, 'tok3-done.png'), fullPage: true });
});
