// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Recovery phrases and HD derivation, offline: the published word list,
// the BIP-39 reference vectors, and keys CML derived for the public test
// phrase "abandon ×23 art" (all-zero entropy; never funded, never will be).
// The live comparison with CML for random phrases is in npm run test:interop.

import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import test from 'node:test';

import { entropyToMnemonic, generateMnemonic, mnemonicToEntropy } from '../lib/bip39.js';
import { HARDENED, derivePath, formatPath, masterKeyFromEntropy, publicKeyOf } from '../lib/bip32.js';
import { fromHex, toHex } from '../lib/bytes.js';
import { createHdWallet } from '../lib/cip30.js';
import { signExtended } from '../lib/ed25519.js';
import { hdAccount } from '../lib/hd.js';
import { ENGLISH } from '../lib/wordlist-english.js';

const ABANDON_ART = `${'abandon '.repeat(23)}art`;

test('the word list is BIP-39\'s, word for word', () => {
  assert.equal(ENGLISH.length, 2048);
  const digest = createHash('sha256').update(`${ENGLISH.join('\n')}\n`).digest('hex');
  assert.equal(digest, '2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
});

test('BIP-39 reference vectors: entropy ↔ words', async () => {
  const vectors = [
    ['00000000000000000000000000000000', `${'abandon '.repeat(11)}about`],
    ['7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f', 'legal winner thank year wave sausage worth useful legal winner thank yellow'],
    ['ffffffffffffffffffffffffffffffff', `${'zoo '.repeat(11)}wrong`],
    ['0000000000000000000000000000000000000000000000000000000000000000', ABANDON_ART],
  ];
  for (const [entropy, words] of vectors) {
    assert.equal(await entropyToMnemonic(fromHex(entropy)), words);
    assert.equal(toHex(await mnemonicToEntropy(words)), entropy);
  }
});

test('a wrong word or a wrong order is caught', async () => {
  await assert.rejects(mnemonicToEntropy(`${'abandon '.repeat(11)}zoo`), /checksum/);
  await assert.rejects(mnemonicToEntropy(`${'abandon '.repeat(11)}abouts`), /not in the BIP-39 word list: abouts/);
  await assert.rejects(mnemonicToEntropy('abandon about'), /12, 15, 18, 21 or 24 words/);
  const fresh = await generateMnemonic(24);
  assert.equal(fresh.split(' ').length, 24);
  assert.equal((await mnemonicToEntropy(fresh)).length, 32);
});

test('the account key of "abandon … art", account 0, is the one CML derives', async () => {
  const account = await hdAccount(await mnemonicToEntropy(ABANDON_ART), 0);
  assert.equal(account.path, "m/1852'/1815'/0'");
  assert.equal(account.publicKeyHex, 'b3f8aad750c8f498d2882d1ecd74bf550e81870e89acaed82e8e10ef5871887091286d601ecfe0aafc2121154db787bf489ccf35c6b5db5d60096052c8b34c2f');
  assert.equal(toHex((await account.key(0, 0)).publicKey), '63c5d69570349e4233a0575811464f0e8a3fd329abe76e9bdc3d3f1b95982179');
  assert.equal(toHex((await account.key(0, 99)).publicKey), '932ac508ddeb7110bef7425f958a9e964558cbc6827f47b3106b70e1d10545a0');
  assert.equal(toHex((await account.key(1, 57)).publicKey), 'f9f802566575b56ad7497b852969f95ba40c615c380077710f2c8f4a0ed9403f');
  assert.equal(toHex((await account.stakeKey()).publicKey), '366598ec425ab8140830c4b5f91716d0f7b113fd7013ef3c90487e9dd1535437');
  const wallet = await createHdWallet(await mnemonicToEntropy(ABANDON_ART), 0, 0);
  assert.equal(wallet.rewardAddress, 'stake_test1urp0gksk5e59v9h9vmqqlsyplevl30t6keu7u90fecsrg3stmmepg');
});

test('a derived key signs what its public key verifies', async () => {
  const account = await hdAccount(await mnemonicToEntropy(ABANDON_ART), 0);
  const key = await account.key(1, 7);
  const message = new TextEncoder().encode('derived keys sign');
  const signature = await signExtended(key.extended, message);
  const spki = Buffer.concat([fromHex('302a300506032b6570032100'), key.publicKey]);
  assert.ok(verify(null, message, createPublicKey({ key: spki, format: 'der', type: 'spki' }), signature));
  assert.equal(key.path, "m/1852'/1815'/0'/1/7");
});

test('hardened and soft children differ, and paths print the CIP-1852 way', async () => {
  const master = await masterKeyFromEntropy(new Uint8Array(32));
  const soft = await derivePath(master, [0]);
  const hard = await derivePath(master, [HARDENED]);
  assert.notEqual(toHex(publicKeyOf(soft)), toHex(publicKeyOf(hard)));
  assert.equal(formatPath([1852 + HARDENED, 1815 + HARDENED, HARDENED, 2, 0]), "m/1852'/1815'/0'/2/0");
  await assert.rejects(hdAccount(new Uint8Array(32), -1), /account index/);
});
