// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The message API end to end against fakes (test/service-harness.mjs): the
// vault lifecycle, unlock and auto-lock, the mainnet gate, discovery with the
// gap limit, send and stake (signed, verified, submitted), watch-only wallets,
// the cardafin link — and that no secret ever reaches storage, a response or
// a log.

import assert from 'node:assert/strict';
import test from 'node:test';

import { hdAccount } from '../../test-wallet/lib/hd.js';
import { analyseTx } from '../lib/cip30.js';
import { wordsToEntropy } from '../lib/keyring.js';
import { ALICE, BOB, PASSWORD, TOKEN, aliceAccount, aliceHarness, ed25519Verify, fakeProvider, fromHex, harness, toHex } from './service-harness.mjs';

const MIN = 60e3;

test('a new wallet: create sets the password, unlocks, and state.get shows no secret', async () => {
  const h = await harness();
  assert.equal((await h.ui('state.get')).status, 'new');
  const { words } = await h.ui('vault.generateMnemonic');
  assert.equal(words.length, 24);
  await assert.rejects(h.ui('vault.create', { password: PASSWORD, words: [...words.slice(0, 23), words[0] === 'zoo' ? 'abandon' : 'zoo'], name: 'Mine' }), { code: 'INVALID' });
  const { walletId } = await h.ui('vault.create', { password: PASSWORD, words, name: 'Mine' });
  const state = await h.ui('state.get');
  assert.equal(state.status, 'unlocked');
  assert.deepEqual(state.wallets, [{ id: walletId, name: 'Mine', kind: 'hd', accounts: [{ index: 0, name: 'Account 0' }] }]);
  assert.deepEqual(state.active, { walletId, account: 0 });
  assert.deepEqual(state.cardafin, { linked: false, username: null, server: null });
  const stored = (await h.storage.get('wallet')).wallet;
  assert.equal(stored.vault.kdf.iterations, 1000); // the harness's; production is 600,000
  assert.match(stored.vault.wallets[0].accounts[0].xvk, /^acct_xvk1/);
  // A second wallet needs the current password; the same phrase twice is refused.
  await assert.rejects(h.ui('vault.import', { password: 'other', words: ALICE, name: 'A' }), { code: 'BAD_PASSWORD' });
  await h.ui('vault.import', { password: PASSWORD, words: ALICE, name: 'A' });
  await assert.rejects(h.ui('vault.import', { password: PASSWORD, words: ALICE, name: 'A' }), { code: 'INVALID', message: /already/ });
  assert.equal((await h.ui('state.get')).active.walletId, walletId);
});

test('locked: read methods answer LOCKED; a wrong password is BAD_PASSWORD; unlock opens them', async () => {
  const h = await aliceHarness();
  await h.ui('vault.lock');
  assert.equal((await h.ui('state.get')).status, 'locked');
  for (const method of ['portfolio.get', 'addresses.get', 'activity.list', 'send.quote', 'staking.get', 'sites.list', 'addressBook.list', 'cardafin.profile']) {
    await assert.rejects(h.ui(method, {}), { code: 'LOCKED' }, method);
  }
  await assert.rejects(h.ui('vault.unlock', { password: 'nope' }), { code: 'BAD_PASSWORD' });
  await h.ui('vault.unlock', { password: PASSWORD });
  assert.ok((await h.ui('addresses.get')).receive.startsWith('addr_test1'));
  await assert.rejects(h.ui('no.such'), { code: 'NOT_FOUND' });
});

test('auto-lock: unlockedUntil in the session store, an alarm at that time, locked after it', async () => {
  const h = await aliceHarness();
  const until = (await h.session.get('session')).session.unlockedUntil;
  assert.equal(until, h.now() + 15 * MIN);
  assert.equal(h.alarms.at(-1), until);
  await h.ui('settings.set', { autoLockMinutes: 5 });
  assert.equal(h.alarms.at(-1), h.now() + 5 * MIN);
  const quote = await h.ui('send.quote', { to: h.addrs.e0, assets: [{ unit: 'lovelace', quantity: '2000000' }] });
  h.advance(5 * MIN + 1);
  await h.service.alarm();
  assert.equal((await h.ui('state.get')).status, 'locked');
  assert.equal(h.alarms.at(-1), null);
  await assert.rejects(h.ui('portfolio.get'), { code: 'LOCKED' });
  // Quotes do not survive a lock.
  await h.ui('vault.unlock', { password: PASSWORD });
  await assert.rejects(h.ui('send.submit', { quoteId: quote.quoteId, password: PASSWORD }), { code: 'NOT_FOUND' });
  // Even without the alarm, time alone locks.
  h.advance(5 * MIN + 1);
  await assert.rejects(h.ui('addresses.get'), { code: 'LOCKED' });
});

test('the mainnet gate: refused until settings.mainnetEnabled; turning it off leaves mainnet', async () => {
  const h = await aliceHarness();
  await assert.rejects(h.ui('network.set', { network: 'mainnet' }), { code: 'MAINNET_DISABLED' });
  assert.equal((await h.ui('state.get')).network, 'preview');
  await assert.rejects(h.ui('network.set', { network: 'moon' }), { code: 'INVALID' });
  await h.ui('network.set', { network: 'preprod' });
  await assert.rejects(h.ui('settings.set', { mainnetEnabled: true }), { code: 'REFUSED' });
  await assert.rejects(h.ui('settings.set', { mainnetEnabled: true, confirm: 'i understand' }), { code: 'REFUSED' });
  await h.ui('settings.set', { mainnetEnabled: true, confirm: 'I UNDERSTAND' });
  await h.ui('network.set', { network: 'mainnet' });
  assert.equal((await h.ui('state.get')).network, 'mainnet');
  assert.match((await h.ui('addresses.get')).stake, /^stake1/);
  await h.ui('settings.set', { mainnetEnabled: false });
  assert.equal((await h.ui('state.get')).network, 'preview');
  await assert.rejects(h.ui('settings.set', { mainnetEnabled: 'yes' }), { code: 'INVALID' });
  await assert.rejects(h.ui('settings.set', { colour: 'red' }), { code: 'INVALID' });
});

test('discovery: base addresses on both chains up to a gap of 20, with their paths', async () => {
  const a = await aliceAccount(0);
  const used = [await a.ext(0), await a.ext(3), await a.ext(23), await a.ext(44), await a.int(0), await a.int(20)];
  const h = await aliceHarness({ provider: fakeProvider({ used: { [a.stake]: used } }) });
  const out = await h.ui('addresses.get');
  assert.deepEqual(out.used.map((u) => u.path), ["m/1852'/1815'/0'/0/0", "m/1852'/1815'/0'/0/3", "m/1852'/1815'/0'/0/23", "m/1852'/1815'/0'/1/0", "m/1852'/1815'/0'/1/20"]);
  // ext 44 is 21 past ext 23: beyond the gap limit, not found.
  assert.equal(out.receive, await a.ext(1));
  assert.equal(out.change, await a.int(1));
  assert.equal(out.stake, a.stake);
  // Cached: a second call does not ask the provider again.
  const asked = h.provider.calls.accountAddresses.length;
  await h.ui('addresses.get');
  assert.equal(h.provider.calls.accountAddresses.length, asked);
});

test('portfolio: totals by unit, ada locked with tokens', async () => {
  const h = await aliceHarness();
  const p = await h.ui('portfolio.get');
  assert.deepEqual(p.assets.map((x) => [x.unit, x.quantity]).sort(), [['lovelace', '20000000'], [TOKEN, '50']].sort());
  assert.equal(p.lovelace.total, '20000000');
  assert.ok(BigInt(p.lovelace.lockedWithTokens) > 1000000n && BigInt(p.lovelace.lockedWithTokens) <= 3000000n);
  assert.equal(BigInt(p.lovelace.spendable) + BigInt(p.lovelace.lockedWithTokens), 20000000n);
});

test('send: quote, a wrong password, then signed by the right key and submitted', async () => {
  const h = await aliceHarness();
  const bob = await (async () => {
    const { accountView, accountXvk, ROLE } = await import('../lib/keyring.js');
    return accountView(await accountXvk(await wordsToEntropy(BOB), 0)).baseAddress(0, ROLE.external, 0);
  })();
  await assert.rejects(h.ui('send.quote', { to: 'addr1qnotvalid', assets: [{ unit: 'lovelace', quantity: '1' }] }), { code: 'INVALID' });
  await assert.rejects(h.ui('send.quote', { to: bob, assets: [{ unit: 'lovelace', quantity: '-5' }] }), { code: 'INVALID' });
  const quote = await h.ui('send.quote', { to: bob, assets: [{ unit: 'lovelace', quantity: '2000000' }] });
  assert.equal(quote.kind, 'send');
  assert.deepEqual(quote.to, { display: bob, address: bob, via: 'address' });
  assert.match(quote.quoteId, /^q-/);
  assert.equal(JSON.stringify(quote).includes('bodyHex'), false);
  await assert.rejects(h.ui('send.submit', { quoteId: quote.quoteId, password: 'nope' }), { code: 'BAD_PASSWORD' });
  const { hash } = await h.ui('send.submit', { quoteId: quote.quoteId, password: PASSWORD });
  assert.equal(hash, 'ff'.repeat(32));
  const [{ txHex, witnesses }] = h.tx.calls.addWitnesses;
  const shape = analyseTx(txHex);
  assert.equal(witnesses.length, 1);
  assert.ok(ed25519Verify(witnesses[0].vkey, fromHex(shape.hash), witnesses[0].signature));
  assert.deepEqual(h.provider.calls.submit, [`${txHex}:signed`]);
  // Used once.
  await assert.rejects(h.ui('send.submit', { quoteId: quote.quoteId, password: PASSWORD }), { code: 'NOT_FOUND' });
});

test('a quote expires', async () => {
  const h = await aliceHarness();
  const quote = await h.ui('send.quote', { to: h.addrs.e3, assets: [{ unit: 'lovelace', quantity: '2000000' }] });
  h.advance(11 * MIN);
  await h.ui('vault.unlock', { password: PASSWORD });
  await assert.rejects(h.ui('send.submit', { quoteId: quote.quoteId, password: PASSWORD }), { code: 'NOT_FOUND', message: /expired|no longer/ });
});

test('stake: the stake key signs too', async () => {
  const h = await aliceHarness();
  const status = await h.ui('staking.get');
  const next = status.nextRewardAt;
  assert.deepEqual(status, { registered: true, pool: { id: 'pool1abc', ticker: 'ABC', name: 'A Pool', saturation: 0.1, margin: 0.01, fixedCost: '340000000', delegators: 3, current: true }, rewards: '5000000', deposit: '2000000', earned: null, nextRewardAt: next, delegatedSinceEpoch: null });
  // Preview epochs are a day long and start at 00:00 UTC.
  assert.equal(next, h.now() + 86400e3);
  assert.equal((await h.ui('staking.pools', {})).pools[0].current, true);
  await assert.rejects(h.ui('staking.quote', { action: 'delegate', poolId: 'nope' }), { code: 'INVALID' });
  const quote = await h.ui('staking.quote', { action: 'delegate', poolId: 'pool1abc' });
  assert.equal(quote.kind, 'delegate');
  await h.ui('staking.submit', { quoteId: quote.quoteId, password: PASSWORD });
  const [{ txHex, witnesses }] = h.tx.calls.addWitnesses;
  const hash = analyseTx(txHex).hash;
  assert.equal(witnesses.length, 2);
  for (const w of witnesses) assert.ok(ed25519Verify(w.vkey, fromHex(hash), w.signature));
});

test('watch-only: reads work, every signing path is refused', async () => {
  const a = await aliceAccount(1);
  const used = [await a.ext(0)];
  const h = await aliceHarness({ provider: fakeProvider({ used: { [a.stake]: used }, utxos: [{ txHash: '44'.repeat(32), outputIndex: 0, address: used[0], assets: { lovelace: 9000000n } }] }) });
  await assert.rejects(h.ui('wallets.addWatch', { name: 'W', stakeAddress: 'addr_test1nope' }), { code: 'INVALID' });
  const { walletId } = await h.ui('wallets.addWatch', { name: 'Savings', stakeAddress: a.stake });
  assert.deepEqual((await h.ui('state.get')).wallets.at(-1), { id: walletId, name: 'Savings', kind: 'watch', accounts: [{ index: 0, name: 'Watch-only' }] });
  await h.ui('active.set', { walletId, account: 0 });
  assert.equal((await h.ui('portfolio.get')).lovelace.total, '9000000');
  assert.deepEqual((await h.ui('addresses.get')).used, [{ address: used[0], path: null }]);
  await assert.rejects(h.ui('send.quote', { to: used[0], assets: [{ unit: 'lovelace', quantity: '1000000' }] }), { code: 'REFUSED' });
  await assert.rejects(h.ui('staking.quote', { action: 'withdraw' }), { code: 'REFUSED' });
  await assert.rejects(h.ui('cardafin.link', { password: PASSWORD, server: 'https://cardafin.com' }), { code: 'REFUSED' });
  await assert.rejects(h.ui('accounts.add', { walletId, password: PASSWORD }), { code: 'REFUSED' });
  await assert.rejects(h.ui('vault.revealMnemonic', { walletId, password: PASSWORD }), { code: 'REFUSED' });
});

test('accounts, reveal, change password, remove', async () => {
  const h = await aliceHarness();
  await assert.rejects(h.ui('accounts.add', { walletId: h.walletId, password: 'x' }), { code: 'BAD_PASSWORD' });
  assert.deepEqual(await h.ui('accounts.add', { walletId: h.walletId, password: PASSWORD }), { index: 1 });
  await h.ui('accounts.rename', { walletId: h.walletId, index: 1, name: 'Savings' });
  await h.ui('wallets.rename', { walletId: h.walletId, name: 'Alice 2' });
  const state = await h.ui('state.get');
  assert.deepEqual(state.wallets[0].accounts, [{ index: 0, name: 'Account 0' }, { index: 1, name: 'Savings' }]);
  assert.equal(state.wallets[0].name, 'Alice 2');
  const stored = (await h.storage.get('wallet')).wallet.vault.wallets[0].accounts[1].xvk;
  assert.equal(stored, (await aliceAccount(1)).xvk);
  assert.deepEqual((await h.ui('vault.revealMnemonic', { walletId: h.walletId, password: PASSWORD })).words, ALICE);
  await assert.rejects(h.ui('vault.revealMnemonic', { walletId: h.walletId, password: 'x' }), { code: 'BAD_PASSWORD' });
  await h.ui('vault.changePassword', { oldPassword: PASSWORD, newPassword: 'new one' });
  await assert.rejects(h.ui('vault.revealMnemonic', { walletId: h.walletId, password: PASSWORD }), { code: 'BAD_PASSWORD' });
  assert.deepEqual((await h.ui('vault.revealMnemonic', { walletId: h.walletId, password: 'new one' })).words, ALICE);
  await assert.rejects(h.ui('wallets.remove', { walletId: h.walletId, password: PASSWORD }), { code: 'BAD_PASSWORD' });
  await h.ui('wallets.remove', { walletId: h.walletId, password: 'new one' });
  const after = await h.ui('state.get');
  assert.equal(after.status, 'new');
  assert.equal(after.active, null);
});

test('address book and sites', async () => {
  const h = await aliceHarness();
  await assert.rejects(h.ui('addressBook.add', { name: 'X', address: 'not an address' }), { code: 'INVALID' });
  const { id } = await h.ui('addressBook.add', { name: 'Heidi', address: '@heidi' });
  await h.ui('addressBook.add', { name: 'Shop', address: h.addrs.e0 });
  assert.equal((await h.ui('addressBook.list')).entries.length, 2);
  await h.ui('addressBook.remove', { id });
  assert.deepEqual((await h.ui('addressBook.list')).entries.map((e) => e.name), ['Shop']);
  assert.deepEqual(await h.ui('sites.list'), { sites: [] });
});

test('cardafin: link signs with the stake key, keeps the token out of state.get, pays @username, pages notifications', async () => {
  const h = await aliceHarness();
  await assert.rejects(h.ui('cardafin.profile'), { code: 'NOT_FOUND' });
  await assert.rejects(h.ui('cardafin.link', { password: 'x', server: 'https://cardafin.com' }), { code: 'BAD_PASSWORD' });
  assert.deepEqual(await h.ui('cardafin.link', { password: PASSWORD, server: 'https://cardafin.com' }), { username: 'alice' });
  const signed = h.cardafin.calls.find((c) => c.signed).signed;
  assert.match(signed.signature, /^84/);
  assert.equal(h.cardafin.calls[0].stakeAddress, h.alice.stake);
  const state = await h.ui('state.get');
  assert.deepEqual(state.cardafin, { linked: true, username: 'alice', server: 'https://cardafin.com' });
  assert.equal(JSON.stringify(state).includes('tok-123'), false);
  assert.equal((await h.ui('cardafin.profile')).username, 'alice');
  await h.ui('cardafin.notifications');
  await h.ui('cardafin.notifications');
  assert.deepEqual(h.cardafin.calls.filter((c) => 'since' in c).map((c) => c.since), [undefined, 'c2']);
  h.cardafin.payeeAddress = h.addrs.e3;
  const quote = await h.ui('send.quote', { to: '@bob', assets: [{ unit: 'lovelace', quantity: '1500000' }] });
  assert.deepEqual(quote.to, { display: '@bob', address: h.addrs.e3, via: 'cardafin' });
  await h.ui('cardafin.unlink');
  assert.equal((await h.ui('state.get')).cardafin.linked, false);
});

test('no private key, entropy or phrase in storage, a response, or a log', async () => {
  const logged = [];
  const originals = {};
  for (const level of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
    originals[level] = console[level];
    console[level] = (...args) => logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a, (_, v) => (typeof v === 'bigint' ? String(v) : v)))).join(' '));
  }
  try {
    const h = await aliceHarness();
    const responses = [];
    const ui = async (method, params) => {
      try {
        const out = await h.ui(method, params);
        responses.push(out);
        return out;
      } catch (error) {
        responses.push({ code: error.code, message: error.message });
        return undefined;
      }
    };
    await ui('state.get');
    await ui('portfolio.get');
    await ui('addresses.get');
    await ui('accounts.add', { walletId: h.walletId, password: PASSWORD });
    const q = await ui('send.quote', { to: h.addrs.e0, assets: [{ unit: 'lovelace', quantity: '2000000' }] });
    await ui('send.submit', { quoteId: q.quoteId, password: 'wrong' });
    await ui('send.submit', { quoteId: q.quoteId, password: PASSWORD });
    const s = await ui('staking.quote', { action: 'withdraw' });
    await ui('staking.submit', { quoteId: s.quoteId, password: PASSWORD });
    await ui('cardafin.link', { password: PASSWORD, server: 'https://cardafin.com' });
    await ui('vault.changePassword', { oldPassword: PASSWORD, newPassword: 'another' });
    await ui('vault.lock');

    const entropy = await wordsToEntropy(ALICE);
    const account = await hdAccount(entropy, 0);
    const secrets = [toHex(entropy), ALICE.join(' '), ALICE.slice(0, 6).join(' ')];
    for (const [role, index] of [[0, 0], [0, 3], [1, 0], [2, 0]]) {
      const k = await account.key(role, index);
      secrets.push(toHex(k.extended.slice(0, 32)), toHex(k.extended.slice(32, 64)));
    }
    const everything = JSON.stringify({
      storage: (await h.storage.get(null)),
      session: (await h.session.get(null)),
      responses,
      logged,
      sent: h.provider.calls.submit,
    });
    for (const secret of secrets) assert.equal(everything.includes(secret), false, 'a secret leaked');
    assert.equal(logged.length, 0);
  } finally {
    Object.assign(console, originals);
  }
});

test('with the real lib/tx.js: send and withdraw are built, signed by every key they need, and submitted', async () => {
  const realTx = await import('../lib/tx.js');
  const h = await aliceHarness({ tx: realTx });
  const quote = await h.ui('send.quote', { to: h.addrs.e3, assets: [{ unit: 'lovelace', quantity: '12000000' }] });
  assert.equal(quote.kind, 'send');
  assert.ok(BigInt(quote.fee) > 150000n);
  await h.ui('send.submit', { quoteId: quote.quoteId, password: PASSWORD });
  const signed = h.provider.calls.submit[0];
  const { decodeTx } = await import('../vendor/core/tx.js');
  const decoded = decodeTx(fromHex(signed));
  assert.ok(decoded.ok);
  assert.ok(decoded.value.witnesses.length >= 1);
  for (const w of decoded.value.witnesses) assert.ok(ed25519Verify(w.vkey, fromHex(decoded.value.hash), w.signature));
  const s = await h.ui('staking.quote', { action: 'withdraw' });
  await h.ui('staking.submit', { quoteId: s.quoteId, password: PASSWORD });
  const shape = analyseTx(h.provider.calls.submit[1]);
  assert.deepEqual(shape.stakeHashes, [h.alice.stakeHash]);
});
