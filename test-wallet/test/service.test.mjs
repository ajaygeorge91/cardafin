// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's rules, with a fake storage and a fake person. The person is
// the point: nothing is connected or signed unless `askUser` said yes.

import assert from 'node:assert/strict';
import test from 'node:test';

import { createWalletService, toWireError } from '../lib/service.js';
import { toHex } from '../lib/bytes.js';

const ORIGIN = 'http://localhost:8787';
const SEED = 'ab'.repeat(32);

function setup({ answers = [] } = {}) {
  let data = {};
  const asked = [];
  const storage = {
    async get() { return structuredClone(data); },
    async set(patch) { data = { ...data, ...structuredClone(patch) }; },
  };
  const askUser = async (request) => {
    asked.push(request);
    const answer = answers.shift();
    if (typeof answer === 'function') return answer(request);
    return answer && typeof answer === 'object' ? answer : Boolean(answer);
  };
  const service = createWalletService({ storage, askUser, now: () => 1000 });
  return { service, asked, data: () => data };
}

async function refusal(promise) {
  try {
    await promise;
  } catch (error) {
    return toWireError(error);
  }
  assert.fail('expected a refusal');
}

test('with no key, a connection is refused even if approved', async () => {
  const { service, asked } = setup({ answers: [true] });
  assert.deepEqual(await refusal(service.page(ORIGIN, 'enable')), { code: -3, info: 'the connection was declined' });
  assert.equal(asked[0].kind, 'connect');
});

test('a key imported from the approval window lets that same connection through', async () => {
  let svc;
  const { service } = setup({
    answers: [async () => { await svc.wallet('importKey', [SEED]); return true; }],
  });
  svc = service;
  assert.equal(await service.page(ORIGIN, 'enable'), true);
  assert.equal(await service.page(ORIGIN, 'isEnabled'), true);
});

test('connect once, then the API answers without asking again', async () => {
  const { service, asked } = setup({ answers: [true] });
  await service.wallet('importKey', [SEED]);
  assert.equal(await service.page(ORIGIN, 'isEnabled'), false);
  assert.equal(await service.page(ORIGIN, 'enable'), true);
  assert.equal(await service.page(ORIGIN, 'enable'), true);
  assert.equal(asked.length, 1, 'a connected site is not asked twice');

  const status = await service.wallet('status');
  assert.equal(await service.page(ORIGIN, 'getNetworkId'), 0);
  const [reward] = await service.page(ORIGIN, 'getRewardAddresses');
  assert.match(reward, /^e0[0-9a-f]{56}$/);
  assert.deepEqual(await service.page(ORIGIN, 'getUtxos'), []);
  assert.equal(await service.page(ORIGIN, 'getBalance'), '00');
  assert.equal((await service.page(ORIGIN, 'getUsedAddresses'))[0], await service.page(ORIGIN, 'getChangeAddress'));
  assert.match(status.rewardAddress, /^stake_test1/);
});

test('a declined connection is a CIP-30 Refused, and is logged', async () => {
  const { service } = setup({ answers: [false] });
  await service.wallet('importKey', [SEED]);
  assert.equal((await refusal(service.page(ORIGIN, 'enable'))).code, -3);
  const { activity } = await service.wallet('status');
  assert.deepEqual(activity[0], { at: 1000, origin: ORIGIN, kind: 'connect', outcome: 'declined' });
});

test('a site that never connected cannot read anything', async () => {
  const { service } = setup();
  await service.wallet('importKey', [SEED]);
  for (const method of ['getNetworkId', 'getRewardAddresses', 'getUsedAddresses', 'signData']) {
    assert.equal((await refusal(service.page('http://127.0.0.1:9999', method))).code, -3, method);
  }
});

test('signData asks the person, shows them the text, and signs only on yes', async () => {
  const { service, asked } = setup({ answers: [true, true] });
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable');
  const [reward] = await service.page(ORIGIN, 'getRewardAddresses');
  const payload = Buffer.from('localhost:8787 wants you to sign in.').toString('hex');

  const signed = await service.page(ORIGIN, 'signData', [reward, payload]);
  assert.match(signed.signature, /^84/);
  assert.match(signed.key, /^a4/);

  const request = asked[1];
  assert.equal(request.kind, 'sign');
  assert.equal(request.origin, ORIGIN);
  assert.equal(request.addressKind, 'stake');
  assert.match(request.address, /^stake_test1/);
  assert.deepEqual(request.payload, { kind: 'text', text: 'localhost:8787 wants you to sign in.' });
  assert.equal((await service.wallet('status')).activity[0].outcome, 'approved');
});

test('a declined signature is DataSignError UserDeclined (3)', async () => {
  const { service } = setup({ answers: [true, false] });
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable');
  const [reward] = await service.page(ORIGIN, 'getRewardAddresses');
  assert.deepEqual(await refusal(service.page(ORIGIN, 'signData', [reward, '00'])), { code: 3, info: 'the person declined to sign' });
});

test('signing for an address the wallet does not hold never reaches the person', async () => {
  const { service, asked } = setup({ answers: [true] });
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable');
  assert.equal((await refusal(service.page(ORIGIN, 'signData', [`e0${'00'.repeat(28)}`, '00']))).code, 1);
  assert.equal((await refusal(service.page(ORIGIN, 'signData', [undefined, '00']))).code, 1);
  assert.equal(asked.length, 1, 'only the connection was shown');
});

test('a key swapped while the sign window was open is not used', async () => {
  let svc;
  const { service } = setup({
    answers: [true, async () => { await svc.wallet('importKey', ['cd'.repeat(32)]); return true; }],
  });
  svc = service;
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable');
  const [reward] = await service.page(ORIGIN, 'getRewardAddresses');
  // The new key also disconnects every site, so the refusal is "not connected".
  assert.equal((await refusal(service.page(ORIGIN, 'signData', [reward, '00']))).code, -3);
});

test('changing key or network disconnects every site; disconnect is per site', async () => {
  const { service } = setup({ answers: [true, true, true, true] });
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable');
  await service.page('http://127.0.0.1:8787', 'enable');
  assert.deepEqual((await service.wallet('disconnect', [ORIGIN])).approvedOrigins, ['http://127.0.0.1:8787']);

  await service.wallet('setNetwork', [1]);
  assert.deepEqual((await service.wallet('status')).approvedOrigins, []);
  await service.page(ORIGIN, 'enable');
  assert.equal(await service.page(ORIGIN, 'getNetworkId'), 1);
  assert.match((await service.wallet('status')).rewardAddress, /^stake1/);

  const forgotten = await service.wallet('forgetKey');
  assert.equal(forgotten.hasKey, false);
  assert.deepEqual(forgotten.approvedOrigins, []);
  await assert.rejects(service.wallet('setNetwork', [2]), /0 or 1/);
});

test('the status the wallet pages see never contains the secret', async () => {
  const { service, data } = setup();
  await service.wallet('importKey', [SEED]);
  const status = JSON.stringify(await service.wallet('status'));
  assert.ok(!status.includes(SEED));
  assert.equal(data().wallets[0].key.secretHex, SEED, 'it is in storage, and only there');
});

test('pages get CIP-30 methods only, never the wallet\'s own', async () => {
  const { service } = setup();
  for (const method of ['importKey', 'status', 'forgetKey', 'toString', '__proto__', 'constructor']) {
    assert.equal((await refusal(service.page(ORIGIN, method))).code, -1, method);
  }
  assert.equal((await refusal(service.page('null', 'enable'))).code, -3);
  await assert.rejects(service.wallet('enable'), /unknown wallet method/);
});

test('what is not a simple payment is refused plainly, and submitting is the site\'s job', async () => {
  const { service, asked } = setup({ answers: [true] });
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable');
  assert.match((await refusal(service.page(ORIGIN, 'signTx', ['84']))).info, /not a transaction this wallet can read/);
  assert.match((await refusal(service.page(ORIGIN, 'submitTx', ['84']))).info, /no chain/);
  assert.equal(asked.length, 1, 'nothing unreadable ever reaches the person');
});

// --- several wallets, accounts, the account public key -------------------------------

import { TEST_WALLETS } from '../fixtures/test-wallets.js';
import { createHdWallet } from '../lib/cip30.js';
import { mnemonicToEntropy } from '../lib/bip39.js';

test('the ten test wallets load once, with the accounts each uses', async () => {
  const { service } = setup();
  const first = await service.wallet('loadTestWallets');
  assert.deepEqual(first.wallets.map((w) => [w.id, w.accounts.length]), [['alice', 2], ['bob', 1], ['carol', 1], ['dave', 1], ['erin', 4], ['frank', 1], ['grace', 2], ['heidi', 1], ['ivan', 1], ['judy', 2]]);
  assert.equal(first.walletId, 'alice', 'the first becomes active');
  assert.equal(first.accountPath, "m/1852'/1815'/0'");
  const again = await service.wallet('loadTestWallets');
  assert.equal(again.wallets.length, 10, 'not twice');
});

test('an update offers only the test wallets added since; one the person removed stays removed', async () => {
  const { service } = setup();
  const six = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank'];
  await service.wallet('offerTestWallets', [[]]);
  await service.wallet('removeWallet', ['bob']);
  const later = await service.wallet('offerTestWallets', [six]);
  assert.deepEqual(later.status.wallets.map((w) => w.id).sort(), ['alice', 'carol', 'dave', 'erin', 'frank', 'grace', 'heidi', 'ivan', 'judy']);
  assert.equal(later.offered.length, 10);
});

test('switching wallet and account changes what a connected site sees, without reconnecting', async () => {
  const { service, asked } = setup({ answers: [true] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable');
  const [alice0] = await service.page(ORIGIN, 'getRewardAddresses');
  await service.wallet('selectAccount', [1]);
  const [alice1] = await service.page(ORIGIN, 'getRewardAddresses');
  assert.notEqual(alice1, alice0);
  assert.equal(await service.page(ORIGIN, 'getAccountIndex'), 1);
  await service.wallet('selectWallet', ['erin']);
  const status = await service.wallet('status');
  assert.equal(status.walletName, 'Erin');
  assert.equal(await service.page(ORIGIN, 'isEnabled'), true);
  assert.equal(asked.length, 1, 'one connection, no new prompt');
  await assert.rejects(service.wallet('selectAccount', [9]), /add it first/);
});

test('adding an account takes the next index and makes it active', async () => {
  const { service } = setup();
  await service.wallet('loadTestWallets');
  await service.wallet('selectWallet', ['dave']);
  const added = await service.wallet('addAccount');
  assert.equal(added.accountIndex, 1);
  assert.deepEqual(added.wallets.find((w) => w.id === 'dave').accounts.map((a) => a.index), [0, 1]);
  const expected = await createHdWallet(await mnemonicToEntropy(TEST_WALLETS.find((w) => w.id === 'dave').mnemonic), 1, 0);
  assert.equal(added.rewardAddress, expected.rewardAddress);
});

test('a recovery phrase pasted in becomes an HD wallet; a key stays a single key', async () => {
  const { service } = setup();
  const phrase = TEST_WALLETS.find((w) => w.id === 'bob').mnemonic;
  const hd = await service.wallet('importKey', [phrase]);
  assert.equal(hd.walletKind, 'hd');
  assert.equal(hd.keyFormat, 'recovery phrase');
  const key = await service.wallet('importKey', [SEED]);
  assert.equal(key.walletKind, 'key');
  assert.equal(key.wallets.length, 2);
  await assert.rejects(service.wallet('importKey', ['abandon '.repeat(11) + 'zoo']), /checksum/);
});

test('the account public key is shared only with approval, and only by an HD wallet', async () => {
  const { service, asked } = setup({ answers: [true, true, false] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable');
  const hex = await service.page(ORIGIN, 'getAccountPub');
  assert.match(hex, /^[0-9a-f]{128}$/);
  const alice = await createHdWallet(await mnemonicToEntropy(TEST_WALLETS[0].mnemonic), 0, 0);
  assert.equal(hex, alice.accountPublicKeyHex);
  assert.equal(asked[1].kind, 'account-key');
  assert.equal(asked[1].accountPath, "m/1852'/1815'/0'");
  assert.deepEqual(await refusal(service.page(ORIGIN, 'getAccountPub')), { code: -3, info: 'the person declined to share the account public key' });
});

test('a single-key wallet has no account key to share', async () => {
  const { service } = setup({ answers: [true] });
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable');
  assert.equal((await refusal(service.page(ORIGIN, 'getAccountPub'))).code, -1);
});

test('signData signs with whichever key owns the address: stake, receive, change or enterprise', async () => {
  const { service, asked } = setup({ answers: [true, true, true, true] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable');
  const alice = await createHdWallet(await mnemonicToEntropy(TEST_WALLETS[0].mnemonic), 0, 0);
  const { hdAccount } = await import('../lib/hd.js');
  const { addressOf } = await import('../lib/cip30.js');
  const account = await hdAccount(await mnemonicToEntropy(TEST_WALLETS[0].mnemonic), 0);
  const stake = await account.stakeKey();
  const change3 = await account.key(1, 3);
  const ext42 = await account.key(0, 42);
  const base = toHex(addressOf.base(0, change3.keyHash, stake.keyHash));
  const enterprise = toHex(addressOf.enterprise(0, ext42.keyHash));
  for (const address of [alice.rewardAddressHex, base, enterprise]) {
    const signed = await service.page(ORIGIN, 'signData', [address, '00']);
    assert.match(signed.signature, /^84/);
  }
  assert.deepEqual(asked.slice(1).map((a) => [a.addressKind, a.keyPath]), [
    ['stake', "m/1852'/1815'/0'/2/0"],
    ['payment', "m/1852'/1815'/0'/1/3"],
    ['enterprise', "m/1852'/1815'/0'/0/42"],
  ]);
});

test('a wallet kept from before there were several wallets is carried over', async () => {
  let data = { key: { kind: 'seed', format: 'hex seed', secretHex: SEED }, networkId: 0 };
  const storage = { async get() { return structuredClone(data); }, async set(patch) { data = { ...data, ...structuredClone(patch) }; } };
  const service = createWalletService({ storage, askUser: async () => true });
  const status = await service.wallet('status');
  assert.equal(status.hasKey, true);
  assert.equal(status.walletName, 'Imported key');
  assert.equal(data.key, null);
});

test('removing the active wallet moves to the next one and disconnects sites', async () => {
  const { service } = setup({ answers: [true] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable');
  const after = await service.wallet('removeWallet', ['alice']);
  assert.equal(after.walletId, 'bob');
  assert.deepEqual(after.approvedOrigins, []);
  assert.equal((await service.wallet('forgetKey')).hasKey, false);
});

// --- account keys at connect (CIP-104): one approval instead of two ---------------------

const WITH_KEYS = [{ extensions: [{ cip: 104 }] }];

test('a site asking for CIP-104 gets "share the account keys" in the connect window; yes means no second window', async () => {
  const { service, asked } = setup({ answers: [{ approved: true, shareKeys: true }] });
  await service.wallet('loadTestWallets');
  await service.wallet('selectWallet', ['erin']);
  assert.equal(await service.page(ORIGIN, 'enable', WITH_KEYS), true);
  assert.deepEqual([asked[0].kind, asked[0].shareKeys, asked[0].accounts], ['connect', true, [0, 1, 2, 3, 4]]);
  const keys = await service.page(ORIGIN, 'getAccountPubs');
  assert.equal(asked.length, 1, 'no second window');
  assert.deepEqual(keys.map((k) => k.index), [0, 1, 2, 3, 4], 'the four in use, and the next');
  for (const k of keys) {
    const hd = await createHdWallet(await mnemonicToEntropy(TEST_WALLETS.find((w) => w.id === 'erin').mnemonic), k.index, 0);
    assert.deepEqual([k.publicKeyHex, k.rewardAddress], [hd.accountPublicKeyHex, hd.rewardAddress]);
  }
  assert.match(await service.page(ORIGIN, 'getAccountPub'), /^[0-9a-f]{128}$/, 'the single-account call is covered by the same yes');
  assert.equal(asked.length, 1);
  assert.deepEqual(await service.page(ORIGIN, 'getExtensions'), [{ cip: 104 }]);
  assert.deepEqual((await service.wallet('status')).keyOrigins, [ORIGIN]);
});

test('unticking the box connects without keys; asking later opens one window for all of them', async () => {
  const { service, asked } = setup({ answers: [{ approved: true, shareKeys: false }, true] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable', WITH_KEYS);
  assert.deepEqual(await service.page(ORIGIN, 'getExtensions'), []);
  const keys = await service.page(ORIGIN, 'getAccountPubs');
  assert.deepEqual([asked.length, asked[1].kind, asked[1].walletName, asked[1].accounts.map((a) => a.index)], [2, 'account-keys', 'Alice', [0, 1, 2]]);
  assert.equal(asked[1].accounts[2].next, true);
  assert.equal(keys.length, 3);
  await service.page(ORIGIN, 'getAccountPubs');
  assert.equal(asked.length, 2, 'asked once');
});

test('a site that did not ask for CIP-104 sees no key line, and declining the keys window is Refused', async () => {
  const { service, asked } = setup({ answers: [true, false] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable');
  assert.equal(asked[0].shareKeys, false);
  assert.deepEqual(await refusal(service.page(ORIGIN, 'getAccountPubs')), { code: -3, info: 'the person declined to share the account public keys' });
});

test('a key grant is for one wallet on one site, and goes with the connection', async () => {
  const { service, asked } = setup({ answers: [{ approved: true, shareKeys: true }, true, { approved: true, shareKeys: true }] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable', WITH_KEYS);
  await service.wallet('selectWallet', ['bob']);
  await service.page(ORIGIN, 'getAccountPubs');
  assert.equal(asked.at(-1).kind, 'account-keys', "Bob's keys were never granted: asked");
  await service.wallet('disconnect', [ORIGIN]);
  assert.deepEqual((await service.wallet('status')).keyOrigins, []);
  await service.page(ORIGIN, 'enable', WITH_KEYS);
  assert.equal(asked.at(-1).kind, 'connect');
});

test('a single-key wallet has no account keys, and the window does not offer them', async () => {
  const { service, asked } = setup({ answers: [{ approved: true, shareKeys: true }] });
  await service.wallet('importKey', [SEED]);
  await service.page(ORIGIN, 'enable', WITH_KEYS);
  assert.equal(asked[0].shareKeys, false);
  assert.equal((await refusal(service.page(ORIGIN, 'getAccountPubs'))).code, -1);
});

test('the popup can export the active account key as acct_xvk, public only', async () => {
  const { service } = setup();
  await service.wallet('loadTestWallets');
  await service.wallet('selectWallet', ['frank']);
  const exported = await service.wallet('exportAccountKey');
  const frank = await createHdWallet(await mnemonicToEntropy(TEST_WALLETS.find((w) => w.id === 'frank').mnemonic), 0, 0);
  assert.equal(exported.hex, frank.accountPublicKeyHex);
  assert.match(exported.acctXvk, /^acct_xvk1[02-9ac-hj-np-z]{100,}$/);
  assert.equal(exported.path, "m/1852'/1815'/0'");
});

// --- signTx: a payment, shown to the person, signed with the right keys ------------------------

test('signTx: shows who gets what, signs with keys from any account, and the test network accepts it', async () => {
  const { Testnet } = await import('../../src/adapters/testnet/testnet.ts');
  const { testWalletAccount } = await import('../../src/adapters/testnet/scenario.ts');
  const { buildTx } = await import('../../src/core/tx-build.ts');
  const { encodeTx, decodeWitnessSet } = await import('../../src/core/tx.ts');
  const net = new Testnet('Preview');
  const a0 = testWalletAccount('alice', 0);
  const a2 = testWalletAccount('erin', 0);
  // Alice's coins on account 0 (receive 3) and on account 2 (the "next" one: an inbox, say), enterprise 7.
  const { hdAccount } = await import('../lib/hd.js');
  const { mnemonicToEntropy: toEntropy } = await import('../lib/bip39.js');
  const acct2 = await hdAccount(await toEntropy(TEST_WALLETS[0].mnemonic), 2);
  const { AccountAddresses } = await import('../../src/core/cip1852.ts');
  const { parseBip32PublicKey } = await import('../../src/core/bip32.ts');
  const a2key = parseBip32PublicKey(acct2.publicKeyHex);
  const inbox = new AccountAddresses(a2key.value, 2, 0);
  const c1 = net.fund(a0.address('base', 'external', 3).address, { lovelace: 20_000_000n });
  const c2 = net.fund(inbox.address('enterprise', 'external', 7).address, { lovelace: 5_000_000n });
  const built = buildTx({ utxos: [c1, c2], outputs: [{ address: a2.address('base', 'external', 0).address, assets: { lovelace: 22_000_000n } }], changeAddress: a0.address('base', 'internal', 0).address });
  assert.ok(built.ok);
  const hex = Buffer.from(encodeTx(built.value.bodyBytes, [])).toString('hex');

  const { service, asked } = setup({ answers: [true, true] });
  await service.wallet('loadTestWallets');
  await service.page(ORIGIN, 'enable');
  const witnessHex = await service.page(ORIGIN, 'signTx', [hex, false]);
  const request = asked.at(-1);
  assert.equal(request.kind, 'sign-tx');
  assert.deepEqual(request.outputs.map((o) => [o.yours, o.lovelace]), [[false, '22000000'], [true, String(20_000_000n + 5_000_000n - 22_000_000n - built.value.fee)]]);
  assert.deepEqual(request.accounts.sort(), [0, 2], 'keys from account 0 and account 2');
  const ws = decodeWitnessSet(Buffer.from(witnessHex, 'hex'));
  assert.ok(ws.ok);
  assert.equal(ws.value.length, 2);
  const submitted = await net.submitTx(encodeTx(built.value.bodyBytes, ws.value));
  assert.ok(submitted.ok, submitted.ok ? '' : submitted.error.message);
});

test('signTx: declined is UserDeclined (2); a key it does not hold is refused unless partial', async () => {
  const { buildTx } = await import('../../src/core/tx-build.ts');
  const { encodeTx } = await import('../../src/core/tx.ts');
  const { testWalletAccount } = await import('../../src/adapters/testnet/scenario.ts');
  const bob = testWalletAccount('bob', 0);
  const coin = { txHash: '11'.repeat(32), outputIndex: 0, address: bob.address('base', 'external', 0).address, assets: { lovelace: 10_000_000n } };
  const built = buildTx({ utxos: [coin], outputs: [{ address: bob.address('base', 'external', 1).address, assets: { lovelace: 2_000_000n } }], changeAddress: coin.address });
  const hex = Buffer.from(encodeTx(built.value.bodyBytes, [])).toString('hex');
  const { service } = setup({ answers: [true, false] });
  await service.wallet('loadTestWallets');
  await service.wallet('selectWallet', ['bob']);
  await service.page(ORIGIN, 'enable');
  assert.equal((await refusal(service.page(ORIGIN, 'signTx', [hex, false]))).code, 2);
  await service.wallet('selectWallet', ['alice']);
  assert.equal((await refusal(service.page(ORIGIN, 'signTx', [hex, false]))).code, 1, "Alice holds none of Bob's keys");
});

test('many wallets, many accounts: create (the words shown once), rename, the same words refused twice, switch wallet and account in one step', async () => {
  const { service } = setup();
  const created = await service.wallet('createWallet', ['Everyday']);
  assert.equal(created.phrase.split(' ').length, 24);
  assert.equal(created.status.walletName, 'Everyday');
  const id = created.status.walletId;
  await service.wallet('addAccount');
  let status = await service.wallet('renameWallet', [id, '  Spending  ']);
  assert.equal(status.walletName, 'Spending');
  await assert.rejects(service.wallet('importKey', [created.phrase, 'Same, again']), /already here, as “Spending”/);
  await assert.rejects(service.wallet('revealPhrase', [id]), /unknown wallet method/, 'the words are never shown again');
  status = await service.wallet('selectWalletAccount', [id, 1]);
  assert.deepEqual([status.walletId, status.accountIndex], [id, 1]);
  await assert.rejects(service.wallet('renameWallet', [id, '   ']), /needs a name/);
});
