// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test wallet's primitives against published vectors and node:crypto.
// Nothing here imports from src/: the wallet has to be right on its own.

import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import test from 'node:test';

import { decode as decodeBech32, encode as encodeBech32 } from '../lib/bech32.js';
import { blake2b, blake2b224 } from '../lib/blake2b.js';
import { fromHex, toHex } from '../lib/bytes.js';
import { encode as encodeCbor } from '../lib/cbor.js';
import { expandSeed, publicKeyOfSeed, signExtended, signSeed } from '../lib/ed25519.js';

const PKCS8_ED25519 = fromHex('302e020100300506032b657004220420');

function nodeKey(seed) {
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
}

test('Ed25519: RFC 8032 §7.1 test 1', async () => {
  const seed = fromHex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
  assert.equal(toHex(await publicKeyOfSeed(seed)), 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
  assert.equal(
    toHex(await signSeed(seed, new Uint8Array(0))),
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
  );
});

test('Ed25519: byte-identical to node:crypto for random keys and messages', async () => {
  // Ed25519 is deterministic, so "verifies" is too weak a check: the bytes must match.
  for (let i = 0; i < 25; i += 1) {
    const seed = new Uint8Array(randomBytes(32));
    const message = new Uint8Array(randomBytes(i * 7));
    const key = nodeKey(seed);
    const expectedPub = Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url');
    assert.equal(toHex(await publicKeyOfSeed(seed)), expectedPub.toString('hex'));
    assert.equal(toHex(await signSeed(seed, message)), sign(null, message, key).toString('hex'));
  }
});

test('Ed25519: signing with the expanded key is signing with the seed', async () => {
  const seed = new Uint8Array(randomBytes(32));
  const message = new TextEncoder().encode('expanded');
  const extended = await expandSeed(seed);
  assert.equal(extended.length, 64);
  assert.equal(toHex(await signExtended(extended, message)), toHex(await signSeed(seed, message)));
});

test('Ed25519: an extended key that is not from any seed still signs verifiably', async () => {
  // BIP32-Ed25519 child keys are scalars no seed hashes to. node cannot sign
  // with one, but it can verify what we signed.
  const extended = new Uint8Array(randomBytes(64));
  extended[0] &= 248;
  extended[31] &= 127;
  extended[31] |= 64;
  const message = new TextEncoder().encode('bip32 child');
  const signature = await signExtended(extended, message);
  const { publicKeyOfExtended } = await import('../lib/ed25519.js');
  const pub = publicKeyOfExtended(extended);
  const spki = Buffer.concat([fromHex('302a300506032b6570032100'), pub]);
  assert.ok(verify(null, message, createPublicKey({ key: spki, format: 'der', type: 'spki' }), signature));
});

test('Ed25519: wrong-sized keys are refused', async () => {
  await assert.rejects(signSeed(new Uint8Array(31), new Uint8Array(0)), /32 bytes/);
  await assert.rejects(signExtended(new Uint8Array(32), new Uint8Array(0)), /64 bytes/);
});

test('BLAKE2b: RFC 7693 reference digest, and the Cardano sizes', () => {
  const abc = new TextEncoder().encode('abc');
  assert.equal(
    toHex(blake2b(abc, 64)),
    'ba80a53f981c4d0d6a2797b69f12f6e94c212f14685ac4b74b12bb6fdbffa2d17d87c5392aab792dc252d5de4533cc9518d38aa8dbf1925ab92386edd4009923',
  );
  assert.equal(toHex(blake2b224(abc)), '9bd237b02a29e43bdd6738afa5b53ff0eee178d6210b618e4511aec8');
  assert.equal(toHex(blake2b224(new Uint8Array(0))), '836cc68931c2e4e3e838602eca1902591d216837bafddfe6f0c8cb07');
  assert.equal(toHex(blake2b(abc, 20)), '384264f676f39536840523f284921cdc68b6846b');
});

test('BLAKE2b: matches node:crypto blake2b512 across block boundaries', () => {
  for (const length of [0, 1, 64, 127, 128, 129, 256, 300, 1024]) {
    const input = new Uint8Array(randomBytes(length));
    assert.equal(toHex(blake2b(input, 64)), createHash('blake2b512').update(input).digest('hex'), `length ${length}`);
  }
});

test('CBOR: the encodings a COSE message is made of (RFC 8949 Appendix A)', () => {
  const cases = [
    [0, '00'], [23, '17'], [24, '1818'], [1000, '1903e8'], [1000000, '1a000f4240'],
    [-1, '20'], [-8, '27'], [-100, '3863'], [false, 'f4'], [true, 'f5'], [null, 'f6'],
    [new Uint8Array(0), '40'], [fromHex('01020304'), '4401020304'], ['a', '6161'], ['\u00fc', '62c3bc'],
    [[1, [2, 3], [4, 5]], '8301820203820405'], [new Map([[1, 2], [3, 4]]), 'a201020304'],
    [new Map([['a', 1], ['b', [2, 3]]]), 'a26161016162820203'],
  ];
  for (const [value, hex] of cases) assert.equal(toHex(encodeCbor(value)), hex);
  assert.equal(toHex(encodeCbor(new Uint8Array(32))).slice(0, 4), '5820');
  assert.throws(() => encodeCbor(1.5), RangeError);
});

test('bech32: BIP-173 valid strings round-trip, and a flipped character is caught', () => {
  for (const valid of ['a12uel5l', 'abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw']) {
    const { hrp, bytes } = decodeBech32(valid);
    assert.equal(encodeBech32(hrp, bytes), valid);
  }
  const address = encodeBech32('stake_test', fromHex(`e0${'ab'.repeat(28)}`));
  assert.ok(address.startsWith('stake_test1'));
  assert.equal(toHex(decodeBech32(address).bytes), `e0${'ab'.repeat(28)}`);
  const flipped = address.slice(0, -1) + (address.endsWith('q') ? 'p' : 'q');
  assert.throws(() => decodeBech32(flipped), /checksum/);
  assert.throws(() => decodeBech32('Stake_test1abc'), /mixed case/);
});
