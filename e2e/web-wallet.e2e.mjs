// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Cardafin Web Wallet's own popup, clicked through as a person would:
// the tabs along the top, Switch taking you to the wallet list, Use bringing
// you back on the chosen account, renaming where the name stands, removing
// one wallet (and only it), importing with the box that says what it found,
// and a refusal from the wallet showing instead of nothing happening.

import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import { ARTIFACTS, startHarness } from './harness.mjs';

let h;
let page;
before(async () => { h = await startHarness(); });
after(async () => { await h?.close(); });
beforeEach(async () => {
  await h.walletCall('forgetKey');
  await h.walletCall('setNetwork', 0);
  await h.walletCall('loadTestWallets');
  await page?.close();
  page = await h.context.newPage();
  await page.setViewportSize({ width: 380, height: 600 });
  await page.goto(h.popupUrl);
  await page.getByRole('tab', { name: 'Wallet', exact: true }).waitFor();
});

const status = () => h.walletCall('status');
const card = (name) => page.locator('.wallet', { has: page.locator('.wname', { hasText: new RegExp(`^${name}$`) }) });
const shot = (name) => page.screenshot({ path: path.join(ARTIFACTS, `web-wallet-${name}.png`) });

test('the tabs sit at the top, and the active one is marked', async () => {
  const tabs = page.locator('#tabs');
  const box = await tabs.boundingBox();
  assert.ok(box.y < 80, `tabs at y=${box.y}, under the header`);
  assert.equal(await page.getByRole('tab', { name: 'Wallet', exact: true }).getAttribute('aria-selected'), 'true');
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.locator('#settings').waitFor({ state: 'visible' });
  assert.equal(await page.getByRole('tab', { name: 'Settings' }).getAttribute('aria-selected'), 'true');
  await page.locator('#home').waitFor({ state: 'hidden' });
  // Settings holds no way to wipe every wallet: removing is per wallet.
  assert.equal(await page.getByRole('button', { name: /remove every/i }).count(), 0);
  assert.match(await page.locator('#version').textContent(), /^Version \d+\.\d+\.\d+$/);
});

test('Switch slides to All wallets with the wallet in use open; Use brings you back on that account', async () => {
  assert.equal(await page.locator('#current-name').textContent(), 'Alice');
  await page.getByRole('button', { name: /Switch/ }).click();
  await page.locator('#wallets').waitFor({ state: 'visible' });
  await page.locator('#home').waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('tab', { name: 'All wallets' }).getAttribute('aria-selected'), 'true');
  assert.match(await page.locator('.wallet.open').getAttribute('data-id'), /alice/i);
  assert.equal(await page.locator('.wallet.open').count(), 1);

  const grace = card('Grace');
  await grace.locator('.whead').click();
  await grace.getByRole('button', { name: /Account 1/ }).click();
  await page.locator('#home').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#current-name').textContent(), 'Grace');
  assert.equal(await page.locator('#account-title').textContent(), 'Account 1');
  const s = await status();
  assert.equal(s.walletName, 'Grace');
  assert.equal(s.accountIndex, 1);
  await shot('after-use');

  // Back in the list, Grace is the one open and marked in use.
  await page.getByRole('tab', { name: 'All wallets' }).click();
  await page.locator('.wallet.active .wname', { hasText: 'Grace' }).waitFor();
  assert.equal(await page.locator('.wallet.open .wname').textContent(), 'Grace');
});

test('renaming happens where the name is: Enter saves, Escape puts it back', async () => {
  await page.getByRole('tab', { name: 'All wallets' }).click();
  const id = (await status()).wallets.find((w) => w.name === 'Heidi').id;
  const heidi = page.locator(`.wallet[data-id="${id}"]`);
  await heidi.getByRole('button', { name: 'Rename Heidi' }).click();
  const input = page.locator('input.rename');
  assert.equal(await input.inputValue(), 'Heidi');
  // Clicking into the field does not open or close the wallet.
  const wasOpen = await heidi.evaluate((n) => n.classList.contains('open'));
  await input.click();
  assert.equal(await heidi.evaluate((n) => n.classList.contains('open')), wasOpen);
  await input.fill('phone wallet');
  await input.press('Enter');
  await card('phone wallet').waitFor();
  assert.ok((await status()).wallets.some((w) => w.name === 'phone wallet'));

  await card('phone wallet').getByRole('button', { name: 'Rename phone wallet' }).click();
  await page.locator('input.rename').fill('never saved');
  await page.locator('input.rename').press('Escape');
  await card('phone wallet').waitFor();
  assert.equal(await page.locator('input.rename').count(), 0);
  assert.ok(!(await status()).wallets.some((w) => w.name === 'never saved'));

  // Leaving the field saves too.
  await card('phone wallet').getByRole('button', { name: 'Rename phone wallet' }).click();
  await page.locator('input.rename').fill('Heidi again');
  await page.locator('#wallets h2').click();
  await card('Heidi again').waitFor();
  assert.ok((await status()).wallets.some((w) => w.name === 'Heidi again'));
});

test('a wallet is removed on its own, after saying so; cancelling keeps it', async () => {
  await page.getByRole('tab', { name: 'All wallets' }).click();
  const before = (await status()).wallets.length;
  const bob = card('Bob');
  await bob.locator('.whead').click();
  await bob.getByRole('button', { name: 'Remove…' }).click();
  await bob.getByText('Remove “Bob” from this browser?').waitFor();
  await shot('remove-confirm');
  await bob.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await status()).wallets.length, before);
  await bob.getByRole('button', { name: 'Remove…' }).click();
  await bob.getByRole('button', { name: 'Remove “Bob”' }).click();
  await card('Bob').waitFor({ state: 'detached' });
  const after = await status();
  assert.equal(after.wallets.length, before - 1);
  assert.ok(!after.wallets.some((w) => w.name === 'Bob'));
  assert.equal(after.walletName, 'Alice', 'the wallet in use is untouched');
});

test('import says what it found before you press, and brings you to the new wallet', async () => {
  await page.getByRole('tab', { name: 'All wallets' }).click();
  await page.getByRole('button', { name: '+ Add a wallet' }).click();
  await page.locator('#add').getByRole('button', { name: 'Import', exact: true }).click();
  const box = page.locator('#add textarea');
  const found = page.locator('#add .detect');
  const go = page.locator('#add .add-body button.primary');

  await box.fill('legal winner thank');
  await page.getByText('3 words so far').waitFor();
  assert.equal(await go.isDisabled(), true);

  await box.fill('acct_xvk1qqqq');
  await page.locator('#add .detect.error').waitFor();
  assert.equal(await go.isDisabled(), true);

  const seed = 'c0'.repeat(32);
  await box.fill(seed);
  await page.locator('#add .detect.ok').waitFor();
  assert.match(await found.textContent(), /single key \(hex seed\)/);
  await page.locator('#add input.input').fill('Pasted key');
  await go.click();
  await page.locator('#home').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#current-name').textContent(), 'Pasted key');
  assert.equal(await page.locator('#current-kind').textContent(), 'single key');
  await shot('imported');
});

test('a refusal from the wallet is shown, not swallowed', async () => {
  await page.getByRole('tab', { name: 'All wallets' }).click();
  const id = (await status()).wallets.find((w) => w.name === 'Ivan').id;
  const ivan = page.locator(`.wallet[data-id="${id}"]`);
  await ivan.locator('.whead').click();
  // Ivan goes, from somewhere else, while this popup still shows him.
  await h.walletCall('removeWallet', id);
  await ivan.getByRole('button', { name: /Account 0/ }).click();
  await page.locator('#toast').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#toast').textContent(), 'no such wallet');
  await shot('toast');
  // Renaming him is refused the same way, and the name is put back.
  await ivan.getByRole('button', { name: 'Rename Ivan' }).click();
  await page.locator('input.rename').fill('Ivan the gone');
  await page.locator('input.rename').press('Enter');
  await ivan.locator('.wname', { hasText: 'Ivan' }).waitFor();
  assert.equal(await page.locator('#toast').textContent(), 'no such wallet');
  await page.locator('#toast').click();
  assert.equal(await page.locator('#toast').isHidden(), true);
});
