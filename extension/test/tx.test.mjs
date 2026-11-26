// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// lib/tx.js: sends and stake changes built from the core, quotes in the
// message API's shape, transactions read from the wallet's side, and
// signatures added without touching the body.

import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign as edSign, verify as edVerify, createPublicKey } from 'node:crypto';

import { encodeBaseAddress, encodeEnterpriseAddress, encodeRewardAddress } from '../vendor/core/address.js';
import { blake2b224 } from '../vendor/core/blake2b.js';
import { bytesToHex, hexToBytes } from '../vendor/core/assets.js';
import { inspectTx } from '../vendor/core/tx.js';
import { addWitnesses, buildSend, buildStake, decodeForApproval, TxError, witnessSetHex } from '../lib/tx.js';

const POOL = 'pool1pu5jlj4q9w9jlxeu370a3c9myx47md5j5m2str0naunn2q3lkdy';
const UNIT = `${'ab'.repeat(28)}44524950`;
const PARAMS = { minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, maxValSize: 5000, keyDeposit: 2_000_000, poolDeposit: 500_000_000 };

function key() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
  return { vkey: bytesToHex(raw), hash: bytesToHex(blake2b224(raw)), sign: (m) => bytesToHex(edSign(null, m, privateKey)), publicKey };
}

function account(extra = {}) {
  const pay = key();
  const stake = key();
  const address = encodeBaseAddress(0, pay.hash, stake.hash).value;
  const stakeAddress = encodeRewardAddress(0, stake.hash).value;
  const utxos = [
    { txHash: '11'.repeat(32), outputIndex: 0, address, assets: { lovelace: 20_000_000n, [UNIT]: 50n } },
    { txHash: '22'.repeat(32), outputIndex: 1, address, assets: { lovelace: 3_000_000n } },
  ];
  return { pay, stake, account: { utxos, changeAddress: address, stakeAddress, stakeKeyHashHex: stake.hash, registered: false, rewards: '0', ...extra } };
}

const provider = {
  networkId: 0,
  params: async () => PARAMS,
  tip: async () => ({ slot: 1_000_000, epoch: 500, time: 1_700_000_000_000, block: 50_000 }),
  assets: async (units) => Object.fromEntries(units.map((u) => [u, { name: 'Drip', ticker: 'DRIP', decimals: 6, image: null, isNft: false }])),
};

const other = encodeEnterpriseAddress(0, 'ee'.repeat(28)).value;

test('buildSend: a quote in the message API shape, and an unsigned transaction with a time limit', async () => {
  const { account: a, pay } = account();
  const { quote, unsigned } = await buildSend({ provider, account: a, to: other, assets: [{ unit: 'lovelace', quantity: '5000000' }, { unit: UNIT, quantity: '20' }] });
  assert.equal(quote.kind, 'send');
  assert.deepEqual(quote.to, { display: other, address: other, via: 'address' });
  assert.equal(quote.quoteId, unsigned.hash);
  assert.equal(quote.deposit, '0');
  assert.deepEqual(quote.leaving, [
    { unit: 'lovelace', name: 'ADA', decimals: 6, quantity: '5000000' },
    { unit: UNIT, name: 'Drip', decimals: 6, quantity: '20' },
  ]);
  assert.ok(BigInt(quote.fee) > 155_381n);
  assert.equal(quote.minAdaAdded, '0');
  assert.equal(quote.expiresAt, 1_700_000_000_000 + 7200 * 1000);
  const tx = inspectTx(hexToBytes(unsigned.txHex));
  assert.ok(tx.ok);
  assert.equal(tx.value.ttl, 1_007_200);
  assert.equal(tx.value.hash, unsigned.hash);
  assert.equal(bytesToHex(tx.value.bodyBytes), unsigned.bodyHex);
  assert.deepEqual(unsigned.requiredSigners, [pay.hash]);
  assert.ok(unsigned.inputs.every((i) => i.address === a.changeAddress));
});

test('buildSend: min-ada added to a token-only send is reported; a resolved @username keeps its display', async () => {
  const { account: a } = account();
  const { quote } = await buildSend({ provider, account: a, to: { address: other, display: '@grace', via: 'cardafin' }, assets: [{ unit: UNIT, quantity: '1' }] });
  assert.ok(BigInt(quote.minAdaAdded) > 1_000_000n);
  assert.deepEqual(quote.to, { display: '@grace', address: other, via: 'cardafin' });
  assert.equal(quote.leaving[0].unit, 'lovelace');
  assert.equal(quote.leaving[0].quantity, quote.minAdaAdded);
});

test('buildSend: refuses what cannot be sent, plainly', async () => {
  const { account: a } = account();
  const send = (to, assets, p = provider) => buildSend({ provider: p, account: a, to, assets });
  await assert.rejects(send('nonsense', [{ unit: 'lovelace', quantity: '1' }]), (e) => e instanceof TxError && e.code === 'INVALID');
  await assert.rejects(send(a.stakeAddress, [{ unit: 'lovelace', quantity: '1000000' }]), /stake address/);
  await assert.rejects(send(encodeEnterpriseAddress(1, 'ee'.repeat(28)).value, [{ unit: 'lovelace', quantity: '1000000' }]), /another network/);
  await assert.rejects(send(other, []), /nothing to send/);
  await assert.rejects(send(other, [{ unit: 'lovelace', quantity: '-5' }]), /more than nothing/);
  await assert.rejects(send(other, [{ unit: 'lovelace', quantity: '500000000' }]), (e) => e.code === 'INSUFFICIENT_FUNDS');
  // A provider without a tip still builds, with no time limit.
  const { quote } = await buildSend({ provider: { ...provider, tip: async () => { throw new Error('down'); } }, account: a, to: other, assets: [{ unit: 'lovelace', quantity: '1000000' }] });
  assert.equal(quote.expiresAt, null);
});

test('buildStake delegate: registers first when needed (deposit leaves), the stake key signs', async () => {
  const { account: a, stake } = account();
  const { quote, unsigned } = await buildStake({ provider, account: a, action: 'delegate', poolId: POOL });
  assert.equal(quote.kind, 'delegate');
  assert.equal(quote.deposit, '2000000');
  assert.deepEqual(quote.leaving, [{ unit: 'lovelace', name: 'ADA', decimals: 6, quantity: '2000000' }]);
  assert.deepEqual(quote.receiving, []);
  assert.equal(quote.governance, null);
  assert.ok(unsigned.requiredSigners.includes(stake.hash));
  const tx = inspectTx(hexToBytes(unsigned.txHex)).value;
  assert.deepEqual(tx.certificates.map((c) => c.type), ['stakeRegistration', 'stakeDelegation']);
  assert.equal(tx.certificates[0].deposit, 2_000_000n);

  const again = await buildStake({ provider, account: { ...a, registered: true, poolId: 'pool1other' }, action: 'delegate', poolId: POOL });
  assert.equal(again.quote.deposit, '0');
  assert.deepEqual(inspectTx(hexToBytes(again.unsigned.txHex)).value.certificates.map((c) => c.type), ['stakeDelegation']);
  await assert.rejects(buildStake({ provider, account: { ...a, registered: true, poolId: POOL }, action: 'delegate', poolId: POOL }), /already delegates/);
  await assert.rejects(buildStake({ provider, account: a, action: 'delegate', poolId: 'pool1nope' }), /not a pool id/);
});

test('buildStake withdraw: the whole balance, with a vote delegation to abstain when the account has none', async () => {
  const { account: a } = account({ registered: true, poolId: POOL, rewards: '1234567' });
  const { quote, unsigned } = await buildStake({ provider, account: a, action: 'withdraw' });
  assert.equal(quote.withdrawal, '1234567');
  assert.equal(quote.governance, 'abstain');
  assert.deepEqual(quote.receiving, [{ unit: 'lovelace', name: 'ADA', decimals: 6, quantity: '1234567' }]);
  const tx = inspectTx(hexToBytes(unsigned.txHex)).value;
  assert.deepEqual(tx.withdrawals, [{ rewardAddress: a.stakeAddress, amount: 1_234_567n }]);
  assert.deepEqual(tx.certificates.map((c) => c.type), ['voteDelegation']);
  const voted = await buildStake({ provider, account: { ...a, drep: 'drep_always_abstain' }, action: 'withdraw' });
  assert.equal(voted.quote.governance, null);
  assert.deepEqual(inspectTx(hexToBytes(voted.unsigned.txHex)).value.certificates, []);
  await assert.rejects(buildStake({ provider, account: { ...a, rewards: 0n }, action: 'withdraw' }), /no rewards/);
});

test('buildStake stop: withdraws what is left, deregisters, the deposit comes back', async () => {
  const { account: a } = account({ registered: true, poolId: POOL, rewards: 500n, drep: 'abstain' });
  const { quote, unsigned } = await buildStake({ provider, account: a, action: 'stop' });
  assert.equal(quote.deposit, '-2000000');
  assert.deepEqual(quote.receiving, [{ unit: 'lovelace', name: 'ADA', decimals: 6, quantity: '2000500' }]);
  const tx = inspectTx(hexToBytes(unsigned.txHex)).value;
  assert.deepEqual(tx.certificates.map((c) => [c.type, c.refund]), [['stakeDeregistration', 2_000_000n]]);
  assert.equal(tx.withdrawals.length, 1);
  await assert.rejects(buildStake({ provider, account: { ...a, registered: false }, action: 'stop' }), /not staking/);
  await assert.rejects(buildStake({ provider, account: a, action: 'dance' }), /unknown stake action/);
});

test('sign and addWitnesses: the body is untouched, the signatures verify over its hash', async () => {
  const { account: a, pay, stake } = account();
  const { unsigned } = await buildStake({ provider, account: a, action: 'delegate', poolId: POOL });
  const m = hexToBytes(unsigned.hash);
  const witnesses = [pay, stake].map((k) => ({ vkey: k.vkey, signature: k.sign(m) }));
  const signed = addWitnesses(unsigned.txHex, witnesses);
  const tx = inspectTx(hexToBytes(signed)).value;
  assert.equal(bytesToHex(tx.bodyBytes), unsigned.bodyHex);
  assert.equal(tx.witnesses.length, 2);
  for (const [i, k] of [pay, stake].entries()) assert.ok(edVerify(null, m, k.publicKey, hexToBytes(tx.witnesses[i].signature)));
  assert.match(witnessSetHex(witnesses), /^a10082/);
  assert.throws(() => addWitnesses('84', witnesses), (e) => e.code === 'INVALID');
});

test('decodeForApproval: a send, from the sender\'s side and from the receiver\'s', async () => {
  const { account: a } = account();
  const { unsigned, quote } = await buildSend({ provider, account: a, to: other, assets: [{ unit: 'lovelace', quantity: '5000000' }, { unit: UNIT, quantity: '20' }] });
  const resolveInputs = async (refs) => refs.map((r) => a.utxos.find((u) => u.txHash === r.txHash && u.outputIndex === r.outputIndex) ?? null);
  const mine = await decodeForApproval(unsigned.txHex, { ownAddresses: [a.changeAddress], resolveInputs });
  assert.equal(mine.fee, quote.fee);
  assert.deepEqual(mine.leaving, [{ unit: 'lovelace', quantity: '5000000' }, { unit: UNIT, quantity: '20' }]);
  assert.deepEqual(mine.receiving, []);
  assert.deepEqual(mine.to, [{ address: other, assets: { lovelace: '5000000', [UNIT]: '20' }, datum: false }]);
  assert.equal(mine.raw, unsigned.txHex);
  assert.deepEqual(mine.unresolved, []);
  assert.deepEqual(mine.signers, unsigned.requiredSigners);

  const theirs = await decodeForApproval(unsigned.txHex, { ownAddresses: [other], resolveInputs });
  assert.deepEqual(theirs.leaving, []);
  assert.deepEqual(theirs.receiving, [{ unit: 'lovelace', quantity: '5000000' }, { unit: UNIT, quantity: '20' }]);
  assert.match(theirs.notes.join(' '), /spends none of your coins/);
});

test('decodeForApproval: inputs that cannot be looked up are said plainly', async () => {
  const { account: a } = account();
  const { unsigned } = await buildSend({ provider, account: a, to: other, assets: [{ unit: 'lovelace', quantity: '5000000' }] });
  const d = await decodeForApproval(unsigned.txHex, { ownAddresses: [a.changeAddress], resolveInputs: async () => { throw new Error('offline'); } });
  assert.equal(d.unresolved.length, 1);
  assert.match(d.notes[0], /could not be looked up/);
  const none = await decodeForApproval(unsigned.txHex, { ownAddresses: [a.changeAddress] });
  assert.equal(none.unresolved.length, 1);
});

test('decodeForApproval: certificates and withdrawals, marked as the account\'s own', async () => {
  const { account: a, stake } = account({ registered: true, rewards: '10' });
  const { unsigned } = await buildStake({ provider, account: a, action: 'stop' });
  const resolveInputs = async (refs) => refs.map((r) => a.utxos.find((u) => u.txHash === r.txHash && u.outputIndex === r.outputIndex) ?? null);
  const d = await decodeForApproval(unsigned.txHex, { ownAddresses: [a.changeAddress], ownStakeAddresses: [a.stakeAddress], resolveInputs });
  assert.deepEqual(d.certs.map((c) => [c.type, c.own]), [['voteDelegation', true], ['stakeDeregistration', true]]);
  assert.equal(d.certs[0].drep, 'abstain');
  assert.equal(d.certs[1].refund, '2000000');
  assert.equal(d.certs[1].stakeAddress, a.stakeAddress);
  assert.deepEqual(d.withdrawals, [{ rewardAddress: a.stakeAddress, amount: '10', own: true }]);
  assert.ok(d.signers.includes(stake.hash));
  // The refund and the rewards come back in the change: that is what the wallet receives.
  assert.deepEqual(d.receiving, [{ unit: 'lovelace', quantity: '2000010' }]);
  assert.deepEqual(d.leaving, []);
});

test('decodeForApproval: not a transaction is INVALID', async () => {
  await assert.rejects(decodeForApproval('zz'), (e) => e.code === 'INVALID');
  await assert.rejects(decodeForApproval('8400'), (e) => e.code === 'INVALID');
});
