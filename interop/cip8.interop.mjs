// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Cross-implementation checks: cardafin's verifier and the test wallet,
// each against Emurgo's cardano-message-signing — the library browser
// wallets (Nami, Eternl, Lucid's own signData) build CIP-8 signatures with.
//
// Everything else in this repo checks our code against our code, published
// vectors, and node:crypto. This is the check against the outside world:
// if a real wallet's signature would not verify here, or the test wallet's
// output differs from a real wallet's by a single byte, it fails.
//
// Needs node_modules (npm ci), so it is not part of `npm test`:
//   npm run test:interop

import assert from 'node:assert/strict';
import test from 'node:test';

import * as CML from '@lucid-evolution/cml';
import { signData, verifyData } from '@lucid-evolution/sign_data';

import { MemoryChallengeStore } from '../src/capabilities/identity/memory.ts';
import { IdentityService } from '../src/capabilities/identity/service.ts';
import { blake2b224 } from '../src/core/blake2b.ts';
import { createWallet } from '../test-wallet/lib/cip30.js';
import { parsePrivateKey } from '../test-wallet/lib/keys.js';

const DOMAIN = 'cardafin.example.com';
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const utf8Hex = (text) => Buffer.from(text, 'utf8').toString('hex');

/** A throwaway key of each kind real wallets use. Generated per run, never written down. */
const KEY_KINDS = {
  'ed25519_sk (32-byte seed)': () => CML.PrivateKey.generate_ed25519(),
  'ed25519e_sk (BIP32-Ed25519 extended)': () => CML.PrivateKey.generate_ed25519extended(),
};

function cmlRewardAddress(privateKey, networkId) {
  const credential = CML.Credential.new_pub_key(privateKey.to_public().hash());
  return CML.RewardAddress.new(networkId, credential).to_address();
}

function cmlBaseAddress(privateKey, networkId) {
  const credential = CML.Credential.new_pub_key(privateKey.to_public().hash());
  return CML.BaseAddress.new(networkId, credential, credential).to_address();
}

function service(network = 'Preview') {
  let now = Date.parse('2026-11-20T12:00:00Z');
  return new IdentityService({ store: new MemoryChallengeStore(), clock: { now: () => now++ }, network });
}

for (const [kind, generate] of Object.entries(KEY_KINDS)) {
  test(`a signature made by Emurgo's library logs in to cardafin — ${kind}`, async () => {
    for (let i = 0; i < 5; i += 1) {
      const key = generate();
      const identity = service();
      const challenge = await identity.issue({ domain: DOMAIN, purpose: 'login' });
      const address = cmlRewardAddress(key, 0);

      const signed = signData(address.to_hex(), utf8Hex(challenge.message), key.to_bech32());
      const result = await identity.verify({ nonce: challenge.nonce, domain: DOMAIN, signature: signed });

      assert.ok(result.ok, result.ok ? '' : `${result.error.code}: ${result.error.message}`);
      assert.equal(result.value.rewardAddress, address.to_bech32());
      assert.equal(result.value.publicKeyHex, hex(key.to_public().to_raw_bytes()));
    }
  });

  test(`the test wallet's addresses are the ones CML derives — ${kind}`, async () => {
    const key = generate();
    for (const networkId of [0, 1]) {
      const wallet = await createWallet(parsePrivateKey(key.to_bech32()), networkId);
      assert.equal(wallet.publicKeyHex, hex(key.to_public().to_raw_bytes()));
      assert.equal(wallet.rewardAddress, cmlRewardAddress(key, networkId).to_bech32());
      assert.equal(wallet.paymentAddress, cmlBaseAddress(key, networkId).to_bech32());
    }
  });

  test(`the test wallet signs byte-for-byte what Emurgo's library signs — ${kind}`, async () => {
    // Ed25519 is deterministic, so one key and one message have exactly one
    // correct DataSignature. Equal bytes means equal COSE, key and signature.
    for (let i = 0; i < 5; i += 1) {
      const key = generate();
      const wallet = await createWallet(parsePrivateKey(key.to_bech32()), 0);
      const payload = utf8Hex(`cardafin interop ${i}\nNonce: ${'ab'.repeat(32)}`);
      const ours = await wallet.signData(wallet.rewardAddressHex, payload);
      const theirs = signData(wallet.rewardAddressHex, payload, key.to_bech32());
      assert.deepEqual(ours, theirs);
      assert.ok(verifyData(wallet.rewardAddressHex, wallet.keyHashHex, payload, ours), 'Emurgo verifies the test wallet');
    }
  });
}

test('cardafin\'s blake2b-224 is CML\'s key hash', () => {
  for (let i = 0; i < 20; i += 1) {
    const publicKey = CML.PrivateKey.generate_ed25519().to_public();
    assert.equal(hex(blake2b224(publicKey.to_raw_bytes())), publicKey.hash().to_hex());
  }
});

test('Emurgo\'s verifier rejects what cardafin rejects: another key\'s address in the header', async () => {
  const key = CML.PrivateKey.generate_ed25519();
  const victim = cmlRewardAddress(CML.PrivateKey.generate_ed25519(), 0);
  const identity = service();
  const challenge = await identity.issue({ domain: DOMAIN, purpose: 'login' });
  const signed = signData(victim.to_hex(), utf8Hex(challenge.message), key.to_bech32());
  const result = await identity.verify({ nonce: challenge.nonce, domain: DOMAIN, signature: signed });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'INVALID_SIGNATURE');
});
