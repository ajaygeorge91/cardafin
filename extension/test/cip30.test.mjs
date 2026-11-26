// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The CIP-30 surface, through the service as a page reaches it: every method,
// refusals before connecting and while locked, the error codes, pagination,
// CBOR values, and the approve window (approve, reject, closed).

import assert from 'node:assert/strict';
import test from 'node:test';

import { encodeCbor } from '../vendor/core/cbor.js';
import { encodeTx, encodeTxBody, txHash } from '../vendor/core/tx.js';
import { analyseTx, decodeValue, encodeValue, paginate, readCbor, selectCollateral } from '../lib/cip30.js';
import { addressBytes, fromHex, toHex } from '../lib/keyring.js';
import { PASSWORD, TOKEN, aliceAccount, aliceHarness, ed25519Verify, fakeProvider } from './service-harness.mjs';

const SITE = 'https://dapp.example';

async function connected(options) {
  const h = await aliceHarness(options);
  const enabling = h.service.cip30(SITE, 'enable', []);
  const { id } = await h.nextApproval();
  const request = await h.ui('approvals.current', { id });
  assert.equal(request.kind, 'connect');
  assert.equal(request.origin, SITE);
  assert.deepEqual(request.account, { walletId: h.walletId, index: 0, name: 'Alice · Account 0' });
  await h.ui('approvals.resolve', { id, approve: true });
  assert.equal(await enabling, true);
  return { ...h, page: (method, ...args) => h.service.cip30(SITE, method, args) };
}

const rejects = (promise, expected) => assert.rejects(promise, (e) => {
  for (const [k, v] of Object.entries(expected)) assert.equal(e[k], v, k);
  return true;
});

test('before connecting: isEnabled is false and every other method is APIError Refused', async () => {
  const h = await aliceHarness();
  assert.equal(await h.service.cip30(SITE, 'isEnabled', []), false);
  for (const m of ['getNetworkId', 'getUtxos', 'getBalance', 'getUsedAddresses', 'getUnusedAddresses', 'getChangeAddress', 'getRewardAddresses', 'signTx', 'signData', 'submitTx', 'getCollateral', 'getExtensions']) {
    await rejects(h.service.cip30(SITE, m, []), { kind: 'APIError', code: -3 });
  }
  await rejects(h.service.cip30(SITE, 'nope', []), { kind: 'APIError', code: -1 });
  await rejects(h.service.cip30('chrome-extension://x', 'isEnabled', []), { kind: 'APIError', code: -3 });
});

test('enable: declined is Refused; closing the window is Refused; approved connects for this network only', async () => {
  const h = await aliceHarness();
  const first = h.service.cip30(SITE, 'enable', []);
  const w1 = await h.nextApproval();
  await h.ui('approvals.resolve', { id: w1.id, approve: false });
  await rejects(first, { kind: 'APIError', code: -3 });
  assert.deepEqual(h.closed, [w1.windowId]);

  const second = h.service.cip30(SITE, 'enable', []);
  const w2 = await h.nextApproval(2);
  h.service.windowClosed(w2.windowId);
  await rejects(second, { kind: 'APIError', code: -3 });

  const third = h.service.cip30(SITE, 'enable', []);
  const w3 = await h.nextApproval(3);
  await h.ui('approvals.resolve', { id: w3.id, approve: true });
  assert.equal(await third, true);
  assert.equal(await h.service.cip30(SITE, 'isEnabled', []), true);
  assert.deepEqual((await h.ui('sites.list')).sites.map((s) => [s.origin, s.networks]), [[SITE, ['preview']]]);
  await h.ui('network.set', { network: 'preprod' });
  assert.equal(await h.service.cip30(SITE, 'isEnabled', []), false);
  await h.ui('network.set', { network: 'preview' });
  await h.ui('sites.revoke', { origin: SITE });
  assert.equal(await h.service.cip30(SITE, 'isEnabled', []), false);
});

test('enable while locked: the approval unlocks with the password', async () => {
  const h = await aliceHarness();
  await h.ui('vault.lock');
  const enabling = h.service.cip30(SITE, 'enable', []);
  const { id } = await h.nextApproval();
  await assert.rejects(h.ui('approvals.resolve', { id, approve: true }), { code: 'INVALID' });
  await assert.rejects(h.ui('approvals.resolve', { id, approve: true, password: 'nope' }), { code: 'BAD_PASSWORD' });
  await h.ui('approvals.resolve', { id, approve: true, password: PASSWORD });
  assert.equal(await enabling, true);
  assert.equal((await h.ui('state.get')).status, 'unlocked');
});

test('locked: a connected site is refused until unlocked', async () => {
  const h = await connected();
  await h.ui('vault.lock');
  await rejects(h.page('getBalance'), { kind: 'APIError', code: -3 });
  assert.equal(await h.page('isEnabled'), true);
});

test('read methods: network id, addresses as hex, balance and UTxOs as CBOR', async () => {
  const h = await connected();
  assert.equal(await h.page('getNetworkId'), 0);
  assert.deepEqual(await h.page('getExtensions'), []);
  const used = await h.page('getUsedAddresses');
  assert.deepEqual(used, [h.addrs.e0, h.addrs.e3, h.addrs.i0].map((a) => toHex(addressBytes(a))));
  assert.deepEqual(await h.page('getUnusedAddresses'), [toHex(addressBytes(await h.alice.ext(1)))]);
  assert.equal(await h.page('getChangeAddress'), toHex(addressBytes(await h.alice.int(1))));
  assert.deepEqual(await h.page('getRewardAddresses'), [toHex(addressBytes(h.alice.stake))]);

  const balance = decodeValue(await h.page('getBalance'));
  assert.deepEqual(balance, { lovelace: 20000000n, [TOKEN]: 50n });

  const utxos = await h.page('getUtxos');
  assert.equal(utxos.length, 3);
  const [[ref, output]] = [readCbor(fromHex(utxos[1])).value];
  assert.equal(toHex(ref[0]), '22'.repeat(32));
  assert.equal(ref[1], 1n);
  assert.equal(toHex(output[0]), toHex(addressBytes(h.addrs.e3)));
  assert.equal(output[1][0], 3000000n);

  // amount: UTxOs that cover it, or null.
  const want = toHex(encodeCbor([1000000, new Map([[fromHex(TOKEN.slice(0, 56)), new Map([[fromHex(TOKEN.slice(56)), 10]])]])]));
  const covering = await h.page('getUtxos', want);
  assert.ok(covering.length >= 1 && covering.some((u) => u.includes('22'.repeat(32))));
  assert.equal(await h.page('getUtxos', toHex(encodeCbor(999000000))), null);
  await rejects(h.page('getUtxos', 'zz'), { kind: 'APIError', code: -1 });

  // Collateral: pure ada, the smallest single UTxO over 5 ada.
  const collateral = await h.page('getCollateral');
  assert.equal(collateral.length, 1);
  assert.equal(toHex(readCbor(fromHex(collateral[0])).value[0][0]), '33'.repeat(32));
  assert.equal(await h.page('getCollateral', { amount: '50000000' }), null);
});

test('pagination: pages, and PaginateError { maxSize } past the end', async () => {
  const h = await connected();
  assert.equal((await h.page('getUtxos', undefined, { page: 0, limit: 2 })).length, 2);
  assert.equal((await h.page('getUtxos', undefined, { page: 1, limit: 2 })).length, 1);
  await assert.rejects(h.page('getUtxos', undefined, { page: 2, limit: 2 }), (e) => e.kind === 'PaginateError' && e.maxSize === 2 && JSON.stringify(e.toWire()) === '{"kind":"PaginateError","maxSize":2}');
  assert.equal((await h.page('getUsedAddresses', { page: 0, limit: 1 })).length, 1);
  await rejects(h.page('getUsedAddresses', { page: 9, limit: 1 }), { kind: 'PaginateError', maxSize: 3 });
  await rejects(h.page('getUsedAddresses', { page: -1, limit: 1 }), { kind: 'APIError', code: -1 });
  assert.deepEqual(paginate([], { page: 0, limit: 5 }), []);
});

function dappTx(h, { inputs, requiredSigners = [] }) {
  const body = { inputs, outputs: [{ address: h.addrs.e0, assets: { lovelace: 1500000n } }], fee: 180000n, requiredSigners };
  const bytes = encodeTxBody(body);
  return { hex: toHex(encodeTx(bytes, [])), hash: txHash(bytes) };
}

test('signTx: the approve window shows a summary; approve signs with the input\'s key; returns a witness set', async () => {
  const h = await connected();
  const tx = dappTx(h, { inputs: [{ txHash: '22'.repeat(32), outputIndex: 1 }] });
  const signing = h.page('signTx', tx.hex);
  const { id } = await h.nextApproval(2);
  const request = await h.ui('approvals.current', { id });
  assert.equal(request.kind, 'signTx');
  assert.equal(request.summary.raw, tx.hex);
  assert.equal(request.summary.fee, '170000'); // from lib/tx.js decodeForApproval (faked)
  await assert.rejects(h.ui('approvals.resolve', { id, approve: true, password: 'nope' }), { code: 'BAD_PASSWORD' });
  await h.ui('approvals.resolve', { id, approve: true, password: PASSWORD });
  const witnessSet = readCbor(fromHex(await signing)).value;
  const [[key, [[vkey, sig]]]] = witnessSet.map;
  assert.equal(key, 0n);
  assert.ok(ed25519Verify(toHex(vkey), fromHex(tx.hash), toHex(sig)));
});

test('signTx: declined or window closed is TxSignError UserDeclined (2)', async () => {
  const h = await connected();
  const tx = dappTx(h, { inputs: [{ txHash: '11'.repeat(32), outputIndex: 0 }] });
  const a = h.page('signTx', tx.hex);
  const w = await h.nextApproval(2);
  await h.ui('approvals.resolve', { id: w.id, approve: false });
  await rejects(a, { kind: 'TxSignError', code: 2 });
  const b = h.page('signTx', tx.hex);
  const w2 = await h.nextApproval(3);
  h.service.windowClosed(w2.windowId);
  await rejects(b, { kind: 'TxSignError', code: 2 });
});

test('signTx: nothing of ours to sign is ProofGeneration (1) unless partialSign; foreign required signer too', async () => {
  const h = await connected();
  const foreign = dappTx(h, { inputs: [{ txHash: '99'.repeat(32), outputIndex: 0 }] });
  await rejects(h.page('signTx', foreign.hex), { kind: 'TxSignError', code: 1 });
  await rejects(h.page('signTx', 'nothex'), { kind: 'APIError', code: -1 });
  const mixed = dappTx(h, { inputs: [{ txHash: '11'.repeat(32), outputIndex: 0 }], requiredSigners: ['ab'.repeat(28)] });
  const p = h.page('signTx', mixed.hex, false);
  const w = await h.nextApproval(2);
  await h.ui('approvals.resolve', { id: w.id, approve: true, password: PASSWORD }).catch(() => {});
  await rejects(p, { kind: 'TxSignError', code: 1 });
  const q = h.page('signTx', mixed.hex, true);
  const w2 = await h.nextApproval(3);
  await h.ui('approvals.resolve', { id: w2.id, approve: true, password: PASSWORD });
  assert.equal(readCbor(fromHex(await q)).value.map[0][1].length, 1);
});

test('analyseTx: certificates and withdrawals name the stake key; the hash is over the body as sent', async () => {
  const a = await aliceAccount(0);
  const stakeHash = fromHex(a.stakeHash);
  const body = new Map([
    [0, [[fromHex('11'.repeat(32)), 0]]],
    [1, []],
    [2, 200000],
    [4, [[0, [0, fromHex('cd'.repeat(28))]], [2, [0, stakeHash], fromHex('ee'.repeat(28))]]],
    [5, new Map([[fromHex(`e0${a.stakeHash}`), 0]])],
    [13, [[fromHex('33'.repeat(32)), 0]]],
  ]);
  const bodyBytes = encodeCbor(body);
  const tx = toHex(encodeCbor([body, new Map(), true, null]));
  const shape = analyseTx(tx);
  assert.equal(shape.hash, txHash(bodyBytes));
  assert.deepEqual(shape.stakeHashes, [a.stakeHash]);
  assert.deepEqual(shape.collateral, [{ txHash: '33'.repeat(32), outputIndex: 0 }]);
  assert.equal(shape.fee, '200000');
});

test('signData: the reward address signs; a cardafin sign-in on the linked server is cardafinLogin', async () => {
  const h = await connected();
  const payload = toHex(new TextEncoder().encode('prove it'));
  const reward = toHex(addressBytes(h.alice.stake));
  const p = h.page('signData', reward, payload);
  const w = await h.nextApproval(2);
  const request = await h.ui('approvals.current', { id: w.id });
  assert.equal(request.kind, 'signData');
  assert.deepEqual(request.summary, { address: h.alice.stake, text: 'prove it' });
  await h.ui('approvals.resolve', { id: w.id, approve: true, password: PASSWORD });
  const signed = await p;
  assert.match(signed.signature, /^84/);
  assert.match(signed.key, /^a4/);

  // Declined.
  const d = h.page('signData', h.addrs.e0, payload);
  const w2 = await h.nextApproval(3);
  await h.ui('approvals.resolve', { id: w2.id, approve: false });
  await rejects(d, { kind: 'DataSignError', code: 3 });
  // Not ours; a script address.
  await rejects(h.page('signData', `e0${'00'.repeat(28)}`, payload), { kind: 'DataSignError', code: 1 });
  await rejects(h.page('signData', `70${'00'.repeat(28)}`, payload), { kind: 'DataSignError', code: 2 });

  // Linked to cardafin at this very origin: the login message gets the short screen.
  await h.ui('cardafin.link', { password: PASSWORD, server: SITE });
  const issued = new Date(h.now()).toISOString();
  const expires = new Date(h.now() + 300e3).toISOString();
  const message = [
    'dapp.example wants you to sign in with your Cardano wallet.',
    '',
    "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.",
    '',
    'Domain: dapp.example',
    'Network: Preview',
    'Purpose: login',
    `Nonce: ${'ab'.repeat(32)}`,
    `Issued At: ${issued}`,
    `Expires At: ${expires}`,
  ].join('\n');
  const login = h.page('signData', reward, toHex(new TextEncoder().encode(message)));
  const w3 = await h.nextApproval(4);
  const r3 = await h.ui('approvals.current', { id: w3.id });
  assert.equal(r3.kind, 'cardafinLogin');
  assert.equal(r3.summary.username, 'alice');
  await h.ui('approvals.resolve', { id: w3.id, approve: true, password: PASSWORD });
  assert.match((await login).signature, /^84/);
});

test('submitTx: the provider\'s hash; a refusal is TxSendError Failure (2)', async () => {
  const h = await connected();
  assert.equal(await h.page('submitTx', '84a0a0f5f6'), 'ff'.repeat(32));
  h.provider.submit = async () => {
    throw new Error('BadInputsUTxO');
  };
  await rejects(h.page('submitTx', '84a0a0f5f6'), { kind: 'TxSendError', code: 2 });
});

test('a watch-only site reads but cannot sign', async () => {
  const a = await aliceAccount(1);
  const addr = await a.ext(0);
  const h = await aliceHarness({ provider: fakeProvider({ used: { [a.stake]: [addr] }, utxos: [{ txHash: '55'.repeat(32), outputIndex: 0, address: addr, assets: { lovelace: 4000000n } }] }) });
  const { walletId } = await h.ui('wallets.addWatch', { name: 'W', stakeAddress: a.stake });
  await h.ui('active.set', { walletId, account: 0 });
  const enabling = h.service.cip30(SITE, 'enable', []);
  const w = await h.nextApproval();
  await h.ui('approvals.resolve', { id: w.id, approve: true });
  await enabling;
  assert.deepEqual(decodeValue(await h.service.cip30(SITE, 'getBalance', [])), { lovelace: 4000000n });
  await rejects(h.service.cip30(SITE, 'signTx', [toHex(encodeTx(encodeTxBody({ inputs: [{ txHash: '55'.repeat(32), outputIndex: 0 }], outputs: [], fee: 1n, requiredSigners: [] }), []))]), { kind: 'TxSignError', code: 1 });
  await rejects(h.service.cip30(SITE, 'signData', [a.stake, '00']), { kind: 'DataSignError', code: 1 });
  assert.equal(h.windows.length, 1); // no approve window for a refusal
});

test('values and collateral helpers', () => {
  const addr = 'addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz';
  assert.deepEqual(decodeValue(encodeValue({ lovelace: 45000000000000000n }, addr)), { lovelace: 45000000000000000n });
  assert.deepEqual(decodeValue(encodeValue({ lovelace: 2n, [TOKEN]: 7n }, addr)), { lovelace: 2n, [TOKEN]: 7n });
  assert.equal(selectCollateral([{ assets: { lovelace: 1n } }]), null);
});

test('signTx with the real lib/tx.js decodeForApproval: the summary shows what leaves this wallet', async () => {
  const h = await connected({ tx: await import('../lib/tx.js') });
  const bob = 'addr_test1vz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzerspjrlsz';
  const bytes = encodeTxBody({ inputs: [{ txHash: '11'.repeat(32), outputIndex: 0 }], outputs: [{ address: bob, assets: { lovelace: 4000000n } }, { address: h.addrs.e0, assets: { lovelace: 5800000n } }], fee: 200000n, requiredSigners: [] });
  const signing = h.page('signTx', toHex(encodeTx(bytes, [])));
  const { id } = await h.nextApproval(2);
  const { summary } = await h.ui('approvals.current', { id });
  assert.equal(summary.fee, '200000');
  assert.ok(summary.leaving.some((l) => l.unit === 'lovelace'));
  await h.ui('approvals.resolve', { id, approve: true, password: PASSWORD });
  const [[, [[vkey, sig]]]] = readCbor(fromHex(await signing)).value.map;
  assert.ok(ed25519Verify(toHex(vkey), fromHex(txHash(bytes)), toHex(sig)));
});
