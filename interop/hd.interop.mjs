// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// HD derivation against CML, for random recovery phrases: the test wallet's
// private derivation, cardafin's public derivation, and the addresses both
// build — byte for byte. This is what guarantees that the account key a
// wallet shares lists the same addresses the wallet itself uses.
//
//   npm run test:interop

import assert from 'node:assert/strict';
import test from 'node:test';

import * as CML from '@lucid-evolution/cml';
import { verifyData } from '@lucid-evolution/sign_data';

import { parseBip32PublicKey, derivePublicPath } from '../src/core/bip32.ts';
import { AccountAddresses } from '../src/core/cip1852.ts';
import { generateMnemonic, mnemonicToEntropy } from '../test-wallet/lib/bip39.js';
import { toHex } from '../test-wallet/lib/bytes.js';
import { createHdWallet } from '../test-wallet/lib/cip30.js';
import { signExtended } from '../test-wallet/lib/ed25519.js';
import { hdAccount } from '../test-wallet/lib/hd.js';

const H = 0x80000000;
const hex = (b) => Buffer.from(b).toString('hex');

function cmlAccount(entropy, account) {
  return CML.Bip32PrivateKey.from_bip39_entropy(entropy, new Uint8Array(0)).derive(1852 + H).derive(1815 + H).derive(account + H);
}

test('the test wallet derives the same private keys as CML, and signs the same bytes', async () => {
  for (let n = 0; n < 3; n++) {
    const entropy = await mnemonicToEntropy(await generateMnemonic(n === 0 ? 12 : 24));
    for (const account of [0, 3]) {
      const ours = await hdAccount(entropy, account);
      const theirs = cmlAccount(entropy, account);
      assert.equal(ours.publicKeyHex, hex(theirs.to_public().to_raw_bytes()), `account ${account} public key`);
      for (const [role, index] of [[0, 0], [1, 5], [2, 0], [0, 99]]) {
        const k = await ours.key(role, index);
        const c = theirs.derive(role).derive(index);
        assert.equal(toHex(k.extended), hex(c.to_raw_bytes()).slice(0, 128), `${role}/${index} private key`);
        const message = new TextEncoder().encode(`sign ${role}/${index}`);
        assert.equal(toHex(await signExtended(k.extended, message)), c.to_raw_key().sign(message).to_hex(), `${role}/${index} signature`);
      }
    }
  }
});

test('cardafin\'s public derivation lists the same addresses CML builds, in all three kinds', async () => {
  for (let n = 0; n < 3; n++) {
    const entropy = await mnemonicToEntropy(await generateMnemonic(24));
    for (const account of [0, 1]) {
      const theirs = cmlAccount(entropy, account).to_public();
      const key = parseBip32PublicKey(hex(theirs.to_raw_bytes()));
      assert.ok(key.ok);
      const ours = new AccountAddresses(key.value, account, 0);
      const cred = (k) => CML.Credential.new_pub_key(k.to_raw_key().hash());
      const stake = theirs.derive(2).derive(0);
      assert.equal(ours.rewardAddress, CML.RewardAddress.new(0, cred(stake)).to_address().to_bech32());
      for (const [role, r, index] of [['external', 0, 0], ['external', 0, 57], ['internal', 1, 12], ['external', 0, 99]]) {
        const pay = theirs.derive(r).derive(index);
        assert.equal(ours.address('base', role, index).address, CML.BaseAddress.new(0, cred(pay), cred(stake)).to_address().to_bech32(), `base ${role}/${index}`);
        assert.equal(ours.address('enterprise', role, index).address, CML.EnterpriseAddress.new(0, cred(pay)).to_address().to_bech32(), `enterprise ${role}/${index}`);
        assert.equal(hex(derivePublicPath(key.value, [r, index]).publicKey), hex(pay.to_raw_key().to_raw_bytes()));
      }
    }
  }
});

test('a wallet account\'s signData verifies in Emurgo\'s library, for the stake and a change address', async () => {
  const entropy = await mnemonicToEntropy(await generateMnemonic(24));
  const wallet = await createHdWallet(entropy, 2, 0);
  const payload = Buffer.from('cardafin: hd interop').toString('hex');
  const signed = await wallet.signData(wallet.rewardAddressHex, payload);
  assert.ok(verifyData(wallet.rewardAddressHex, wallet.keyHashHex, payload, signed));

  const account = await hdAccount(entropy, 2);
  const change = await account.key(1, 4);
  const stake = await account.stakeKey();
  const base = `00${toHex(change.keyHash)}${toHex(stake.keyHash)}`;
  const signedChange = await wallet.signData(base, payload);
  assert.ok(verifyData(base, toHex(change.keyHash), payload, signedChange));
});
