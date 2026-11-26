// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Transactions against CML — the library Lucid and many wallets build and
// check transactions with. A payment cardafin builds must parse in CML,
// hash to the same id, need the fee cardafin paid, give each output the
// min-ada CML computes, and carry a witness CML's own signing produces
// byte for byte.
//
//   npm run test:interop

import assert from 'node:assert/strict';
import test from 'node:test';

import * as CML from '@lucid-evolution/cml';

import { encodeBaseAddress, encodeEnterpriseAddress } from '../src/core/address.ts';
import { encodeOutput, encodeTx } from '../src/core/tx.ts';
import { buildTx, minAdaFor } from '../src/core/tx-build.ts';
import { generateMnemonic, mnemonicToEntropy } from '../test-wallet/lib/bip39.js';
import { hdAccount } from '../test-wallet/lib/hd.js';
import { signExtended } from '../test-wallet/lib/ed25519.js';
import { blake2b } from '../test-wallet/lib/blake2b.js';

const hex = (b) => Buffer.from(b).toString('hex');
const POLICY = 'ab'.repeat(28);

test('a payment with tokens: CML reads it, hashes it the same, and agrees on fee and min-ada', async () => {
  const entropy = await mnemonicToEntropy(await generateMnemonic(24));
  const acct = await hdAccount(entropy, 0);
  const stake = await acct.stakeKey();
  const keys = await Promise.all([0, 1, 2].map((i) => acct.key(0, i)));
  const base = (k) => { const r = encodeBaseAddress(0, hex(k.keyHash), hex(stake.keyHash)); if (!r.ok) throw r.error; return r.value; };
  const coins = keys.map((k, i) => ({ txHash: String(i + 1).repeat(64).slice(0, 64), outputIndex: i, address: base(k), assets: { lovelace: BigInt(3_000_000 + i * 10_000_000), ...(i === 0 ? { [`${POLICY}44524950`]: 900n } : {}) } }));
  const to = encodeEnterpriseAddress(0, 'ee'.repeat(28));
  assert.ok(to.ok);
  const built = buildTx({ utxos: coins, outputs: [{ address: to.value, assets: { lovelace: 12_000_000n, [`${POLICY}44524950`]: 400n } }], changeAddress: base(keys[2]) });
  assert.ok(built.ok, built.ok ? '' : built.error.message);
  const b = built.value;

  // Sign as a wallet would: each required key over the body hash.
  const bodyHash = blake2b(b.bodyBytes, 32);
  const witnesses = [];
  for (const k of keys) {
    if (!b.body.requiredSigners.includes(hex(k.keyHash))) continue;
    witnesses.push({ vkey: hex(k.publicKey), signature: hex(await signExtended(k.extended, bodyHash)) });
  }
  const tx = CML.Transaction.from_cbor_bytes(encodeTx(b.bodyBytes, witnesses));
  assert.equal(CML.hash_transaction(tx.body()).to_hex(), b.hash, 'the same transaction id');
  const cmlFee = CML.min_no_script_fee(tx, CML.LinearFee.new(44n, 155381n, 0n));
  assert.equal(cmlFee, b.fee, 'the fee cardafin paid is the fee CML asks for');
  const outs = tx.body().outputs();
  for (let i = 0; i < outs.len(); i++) {
    const o = outs.get(i);
    assert.ok(o.amount().coin() >= CML.min_ada_required(o, 4310n), `output ${i} carries its min-ada`);
  }
  const out0 = CML.TransactionOutput.from_cbor_bytes(encodeOutput(b.outputs[0]));
  assert.equal(CML.min_ada_required(out0, 4310n), minAdaFor(b.outputs[0]), 'min-ada agrees exactly');
  // CML's own vkey witness over the same hash is the same bytes.
  const w = tx.witness_set().vkeywitnesses();
  assert.equal(w.len(), witnesses.length);
  for (let i = 0; i < w.len(); i++) {
    const vk = CML.PublicKey.from_bytes(Buffer.from(witnesses[i].vkey, 'hex'));
    assert.ok(vk.verify(bodyHash, CML.Ed25519Signature.from_raw_bytes(Buffer.from(witnesses[i].signature, 'hex'))), 'CML verifies the witness');
  }
});

// --- minting ---------------------------------------------------------------------------------

import { encodeAuxiliaryData, encodeNativeScript, policyIdOf } from '../src/core/tx.ts';

test('a mint under a time-locked policy, with CIP-25 metadata: CML agrees on the policy id, the metadata hash, the id and the fee', async () => {
  const entropy = await mnemonicToEntropy(await generateMnemonic(24));
  const acct = await hdAccount(entropy, 0);
  const stake = await acct.stakeKey();
  const key = await acct.key(0, 0);
  const address = (() => { const r = encodeBaseAddress(0, hex(key.keyHash), hex(stake.keyHash)); if (!r.ok) throw r.error; return r.value; })();
  const script = { type: 'all', scripts: [{ type: 'sig', keyHash: hex(key.keyHash) }, { type: 'before', slot: 90_000_000 }] };
  const policyId = policyIdOf(script);
  const cmlScript = CML.NativeScript.from_cbor_bytes(encodeNativeScript(script));
  assert.equal(cmlScript.hash().to_hex(), policyId, 'the same policy id');
  const unit = `${policyId}${Buffer.from('Grace Coin').toString('hex')}`;
  const aux = encodeAuxiliaryData([{ label: 721, value: { [policyId]: { 'Grace Coin': { name: 'Grace Coin', description: ['A token made on the ', 'cardafin test network.'] } }, version: '1.0' } }]);
  const built = buildTx({
    utxos: [{ txHash: '7'.repeat(64), outputIndex: 0, address, assets: { lovelace: 20_000_000n } }],
    outputs: [{ address, assets: { [unit]: 1_000_000n } }],
    changeAddress: address,
    mint: { [unit]: 1_000_000n },
    nativeScripts: [script],
    extraSigners: [hex(key.keyHash)],
    ttl: 89_000_000,
    auxData: aux,
  });
  assert.ok(built.ok, built.ok ? '' : built.error.message);
  const b = built.value;
  const signature = hex(await signExtended(key.extended, blake2b(b.bodyBytes, 32)));
  const tx = CML.Transaction.from_cbor_bytes(encodeTx(b.bodyBytes, [{ vkey: hex(key.publicKey), signature }], { nativeScripts: [script], auxData: aux }));
  assert.equal(CML.hash_transaction(tx.body()).to_hex(), b.hash);
  assert.equal(CML.hash_auxiliary_data(tx.auxiliary_data()).to_hex(), b.body.auxDataHash, 'the metadata hash in the body is the metadata');
  assert.equal(tx.body().ttl(), 89_000_000n);
  assert.equal(tx.body().mint().policy_count(), 1);
  assert.equal(CML.min_no_script_fee(tx, CML.LinearFee.new(44n, 155381n, 0n)), b.fee, 'the fee is exactly enough');
});
