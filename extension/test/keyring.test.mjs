// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The keyring against known answers: the BIP-39 word list and reference
// vectors, the keys CML derives for "abandon ×23 art", and — for the ten test
// wallets — the independent implementation in test-wallet/lib (which the
// interop suite checks against CML). Signatures are verified by node:crypto.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { TEST_WALLETS } from '../../test-wallet/fixtures/test-wallets.js';
import { createHdWallet } from '../../test-wallet/lib/cip30.js';
import { decodeCbor } from '../vendor/core/cbor.js';
import { ROLE, accountView, accountXvk, entropyToWords, fromHex, newWords, openSigner, parseXvk, toHex, wordsToEntropy } from '../lib/keyring.js';
import { ENGLISH } from '../lib/wordlist.js';
import { ed25519Verify } from './service-harness.mjs';

const ABANDON_ART = `${'abandon '.repeat(23)}art`;

test('the word list is BIP-39\'s, word for word', () => {
  assert.equal(ENGLISH.length, 2048);
  assert.equal(createHash('sha256').update(`${ENGLISH.join('\n')}\n`).digest('hex'), '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
});

test('BIP-39 vectors round trip; a wrong word or checksum is INVALID', async () => {
  for (const [entropy, words] of [
    ['00000000000000000000000000000000', `${'abandon '.repeat(11)}about`],
    ['7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f', 'legal winner thank year wave sausage worth useful legal winner thank yellow'],
    ['0000000000000000000000000000000000000000000000000000000000000000', ABANDON_ART],
  ]) {
    assert.equal((await entropyToWords(fromHex(entropy))).join(' '), words);
    assert.equal(toHex(await wordsToEntropy(words.split(' '))), entropy);
  }
  await assert.rejects(wordsToEntropy(`${'abandon '.repeat(11)}zoo`), { code: 'INVALID', message: /checksum/ });
  await assert.rejects(wordsToEntropy('abandon about'), { code: 'INVALID' });
  const fresh = await newWords();
  assert.equal(fresh.length, 24);
  assert.equal((await wordsToEntropy(fresh)).length, 32);
});

test('"abandon … art" account 0: the account key, stake address and keys CML derives', async () => {
  const entropy = await wordsToEntropy(ABANDON_ART);
  const xvk = await accountXvk(entropy, 0);
  assert.equal(toHex(parseXvk(xvk).publicKey) + toHex(parseXvk(xvk).chainCode), 'b3f8aad750c8f498d2882d1ecd74bf550e81870e89acaed82e8e10ef5871887091286d601ecfe0aafc2121154db787bf489ccf35c6b5db5d60096052c8b34c2f');
  const view = accountView(xvk);
  assert.equal(await view.rewardAddress(0), 'stake_test1urp0gksk5e59v9h9vmqqlsyplevl30t6keu7u90fecsrg3stmmepg');
  // Key hashes from the public side equal the hashes of the private side's keys.
  // Within the signing window it is searched for; beyond it, a known path finds it.
  const signer = await openSigner(entropy, 0);
  assert.equal(await signer.keyFor(toHex(await view.hashAt(ROLE.external, 40))), true);
  assert.equal(await signer.keyFor(toHex(await view.hashAt(ROLE.external, 99))), false);
  signer.wipe();
  const hinted = await openSigner(entropy, 0, { paths: [{ role: ROLE.external, index: 99 }] });
  assert.equal(await hinted.keyFor(toHex(await view.hashAt(ROLE.external, 99))), true);
  hinted.wipe();
  await assert.rejects(accountXvk(entropy, -1), { code: 'INVALID' });
});

test('every test wallet: addresses and stake address agree with test-wallet/lib', async () => {
  for (const w of TEST_WALLETS) {
    const entropy = await wordsToEntropy(w.mnemonic);
    for (let account = 0; account < Math.min(w.accounts, 2); account += 1) {
      const reference = await createHdWallet(entropy, account, 0);
      const view = accountView(await accountXvk(entropy, account));
      assert.equal(await view.rewardAddress(0), reference.rewardAddress, `${w.id} ${account}`);
      assert.equal(await view.baseAddress(0, ROLE.external, 0), reference.paymentAddress, `${w.id} ${account}`);
      assert.match(await view.baseAddress(1, ROLE.internal, 5), /^addr1q/);
    }
  }
});

test('a vkey witness verifies against the body hash, for a key found by hash', async () => {
  const entropy = await wordsToEntropy(TEST_WALLETS[0].mnemonic);
  const view = accountView(await accountXvk(entropy, 0));
  const want = toHex(await view.hashAt(ROLE.internal, 7));
  const signer = await openSigner(entropy, 0, { paths: [{ role: ROLE.internal, index: 7 }] });
  const bodyHash = 'ab'.repeat(32);
  const { witnesses, missing } = await signer.witness(bodyHash, [want, 'cd'.repeat(28)]);
  signer.wipe();
  assert.deepEqual(missing, ['cd'.repeat(28)]);
  assert.equal(witnesses.length, 1);
  assert.ok(ed25519Verify(witnesses[0].vkey, fromHex(bodyHash), witnesses[0].signature));
  await assert.rejects(signer.witness(bodyHash, [want]), /wiped/);
});

test('signData: a CIP-8 COSE_Sign1 over the payload, with the address in the protected header', async () => {
  const entropy = await wordsToEntropy(TEST_WALLETS[0].mnemonic);
  const reference = await createHdWallet(entropy, 0, 0);
  const signer = await openSigner(entropy, 0);
  const payload = toHex(new TextEncoder().encode('sign me'));
  const address = fromHex(reference.rewardAddressHex);
  const out = await signer.signData(address, payload);
  // Deterministic Ed25519: the same bytes the test wallet produces.
  assert.deepEqual(out, await reference.signData(reference.rewardAddress, payload));
  const sign1 = decodeCbor(fromHex(out.signature));
  assert.ok(sign1.ok);
  const [protectedBytes, , body, signature] = sign1.value;
  assert.equal(toHex(body), payload);
  const key = decodeCbor(fromHex(out.key)).value;
  const sigStructure = Buffer.from(
    // ['Signature1', protected, h'', payload]
    [0x84, 0x6a, ...Buffer.from('Signature1'), 0x58, protectedBytes.length, ...protectedBytes, 0x40, 0x47, ...fromHex(payload)],
  );
  assert.ok(ed25519Verify(toHex(key.get(-2)), sigStructure, toHex(signature)));
  // Not this account's key: undefined.
  assert.equal(await signer.signData(fromHex(`e0${'00'.repeat(28)}`), payload), undefined);
  signer.wipe();
});
