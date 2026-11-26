// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Key import and CIP-30 signData, checked from the outside: the COSE bytes
// are taken apart by hand here and the signature verified by node:crypto.

import assert from 'node:assert/strict';
import { createPublicKey, randomBytes, verify } from 'node:crypto';
import test from 'node:test';

import { encode as encodeBech32 } from '../lib/bech32.js';
import { blake2b224 } from '../lib/blake2b.js';
import { fromHex, toHex } from '../lib/bytes.js';
import { DataSignError, createWallet, describePayload } from '../lib/cip30.js';
import { expandSeed } from '../lib/ed25519.js';
import { deserialiseKey, generateKey, parsePrivateKey, publicKeyOf, serialiseKey } from '../lib/keys.js';

const SEED_HEX = 'ab'.repeat(32);

function clampedExtendedHex() {
  const bytes = new Uint8Array(randomBytes(64));
  bytes[0] &= 248;
  bytes[31] &= 127;
  bytes[31] |= 64;
  return toHex(bytes);
}

test('keys: every accepted format, and what it becomes', async () => {
  const seed = fromHex(SEED_HEX);
  const asSeed = [
    SEED_HEX,
    encodeBech32('ed25519_sk', seed),
    encodeBech32('stake_sk', seed),
    JSON.stringify({ type: 'StakeSigningKeyShelley_ed25519', description: '', cborHex: `5820${SEED_HEX}` }),
  ];
  const expected = toHex(await publicKeyOf(parsePrivateKey(SEED_HEX)));
  for (const input of asSeed) {
    const parsed = parsePrivateKey(input);
    assert.equal(parsed.kind, 'seed', input.slice(0, 20));
    assert.equal(toHex(await publicKeyOf(parsed)), expected, input.slice(0, 20));
  }

  const ext = clampedExtendedHex();
  const chain = 'cd'.repeat(32);
  const asExtended = [
    ext,
    `${ext}${chain}`,
    encodeBech32('ed25519e_sk', fromHex(ext)),
    encodeBech32('stake_xsk', fromHex(`${ext}${chain}`)),
    JSON.stringify({ type: 'StakeExtendedSigningKeyShelley_ed25519_bip32', cborHex: `5880${ext}${'00'.repeat(32)}${chain}` }),
  ];
  for (const input of asExtended) {
    const parsed = parsePrivateKey(input);
    assert.equal(parsed.kind, 'extended', input.slice(0, 20));
    assert.equal(toHex(parsed.secret), ext, input.slice(0, 20));
  }

  // A seed's expansion, pasted as an extended key, is the same wallet.
  const expanded = toHex(await expandSeed(seed));
  assert.equal(toHex(await publicKeyOf(parsePrivateKey(expanded))), expected);
});

test('keys: what is refused says why', () => {
  const refusals = [
    ['', /paste a private key/],
    ['abc', /64 \(seed\) or 128/],
    ['nothex!', /not a key this wallet recognises/],
    ['ab'.repeat(20), /64 \(seed\) or 128/],
    [encodeBech32('root_xsk', new Uint8Array(96)), /root key/],
    [encodeBech32('stake_vk', new Uint8Array(32)), /public \(verification\) key/],
    [encodeBech32('ed25519_sk', new Uint8Array(31)), /should hold 32 bytes/],
    [encodeBech32('drep_sk', new Uint8Array(32)), /not supported/],
    ['ff'.repeat(64), /not clamped/],
    ['{"type":"PaymentVerificationKeyShelley_ed25519","cborHex":"5820' + '00'.repeat(32) + '"}', /not a signing key/],
    ['{nope', /does not parse/],
  ];
  for (const [input, message] of refusals) assert.throws(() => parsePrivateKey(input), message, String(input).slice(0, 24));
});

test('keys: stored and restored unchanged; generated keys differ', async () => {
  const parsed = parsePrivateKey(SEED_HEX);
  const restored = deserialiseKey(JSON.parse(JSON.stringify(serialiseKey(parsed))));
  assert.equal(toHex(await publicKeyOf(restored)), toHex(await publicKeyOf(parsed)));
  assert.notEqual(toHex(generateKey().secret), toHex(generateKey().secret));
  assert.throws(() => deserialiseKey(undefined), /no key stored/);
});

test('wallet: addresses are built from blake2b-224 of the public key', async () => {
  const parsed = parsePrivateKey(SEED_HEX);
  const pub = await publicKeyOf(parsed);
  const hash = toHex(blake2b224(pub));

  const testnet = await createWallet(parsed, 0);
  assert.equal(testnet.keyHashHex, hash);
  assert.equal(testnet.rewardAddressHex, `e0${hash}`);
  assert.equal(testnet.paymentAddressHex, `00${hash}${hash}`);
  assert.match(testnet.rewardAddress, /^stake_test1/);
  assert.match(testnet.paymentAddress, /^addr_test1/);

  const mainnet = await createWallet(parsed, 1);
  assert.equal(mainnet.rewardAddressHex, `e1${hash}`);
  assert.match(mainnet.rewardAddress, /^stake1/);
  await assert.rejects(createWallet(parsed, 2), /network id/);
});

/** Take a COSE_Sign1 made by this wallet apart, byte by byte. */
function readSign1(hex) {
  const b = fromHex(hex);
  assert.equal(b[0], 0x84, 'a four-item array');
  assert.equal(b[1], 0x58, 'protected header: a byte string with a one-byte length');
  const protLen = b[2];
  const prot = b.subarray(3, 3 + protLen);
  let i = 3 + protLen;
  assert.equal(toHex(b.subarray(i, i + 8)), 'a166686173686564', 'unprotected: { "hashed": …');
  assert.equal(b[i + 8], 0xf4, '… false }');
  i += 9;
  let payloadLen = b[i] & 0x1f;
  let start = i + 1;
  if (payloadLen === 24) { payloadLen = b[i + 1]; start = i + 2; }
  if (payloadLen === 25) { payloadLen = (b[i + 1] << 8) | b[i + 2]; start = i + 3; }
  const payload = b.subarray(start, start + payloadLen);
  i = start + payloadLen;
  assert.equal(toHex(b.subarray(i, i + 2)), '5840', 'a 64-byte signature');
  return { prot, payload, signature: b.subarray(i + 2) };
}

test('signData: a CIP-8 COSE_Sign1 that node:crypto verifies, over the unhashed payload', async () => {
  const wallet = await createWallet(parsePrivateKey(SEED_HEX), 0);
  const message = 'localhost:8787 wants you to sign in.\nNonce: 00ff';
  const payloadHex = toHex(new TextEncoder().encode(message));

  const { signature, key } = await wallet.signData(wallet.rewardAddressHex, payloadHex);
  const { prot, payload, signature: sig } = readSign1(signature);

  // protected = { 1: -8, "address": h'e0…' }
  assert.equal(toHex(prot), `a201276761646472657373581d${wallet.rewardAddressHex}`);
  assert.equal(new TextDecoder().decode(payload), message, 'the payload is the message, not a hash of it');

  // COSE_Key = { 1: 1, 3: -8, -1: 6, -2: h'<pub>' }
  assert.equal(key, `a4010103272006215820${wallet.publicKeyHex}`);

  const sigStructure = Buffer.concat([
    fromHex('846a5369676e617475726531'), // ["Signature1",
    fromHex(`58${prot.length.toString(16)}`), prot, // protected,
    fromHex('40'), // external_aad = h'',
    fromHex(payload.length < 24 ? (0x40 + payload.length).toString(16) : `58${payload.length.toString(16).padStart(2, '0')}`), payload,
  ]);
  const spki = Buffer.concat([fromHex('302a300506032b6570032100'), fromHex(wallet.publicKeyHex)]);
  assert.ok(verify(null, sigStructure, createPublicKey({ key: spki, format: 'der', type: 'spki' }), sig));
});

test('signData: bech32 addresses work too, and the payment address can sign', async () => {
  const wallet = await createWallet(parsePrivateKey(SEED_HEX), 0);
  const a = await wallet.signData(wallet.rewardAddress, '00');
  const b = await wallet.signData(wallet.rewardAddressHex, '00');
  assert.deepEqual(a, b, 'same address, same bytes, same (deterministic) signature');
  const payment = await wallet.signData(wallet.paymentAddress, '00');
  assert.ok(payment.signature.includes(wallet.paymentAddressHex));
});

test('signData: refuses addresses it holds no key for, with CIP-30 error codes', async () => {
  const wallet = await createWallet(parsePrivateKey(SEED_HEX), 0);
  const other = await createWallet(parsePrivateKey('cd'.repeat(32)), 0);
  const mainnetSelf = await createWallet(parsePrivateKey(SEED_HEX), 1);
  for (const address of [other.rewardAddressHex, mainnetSelf.rewardAddressHex, 'nonsense']) {
    await assert.rejects(wallet.signData(address, '00'), (error) => error instanceof DataSignError && error.code === 1);
  }
  await assert.rejects(wallet.signData(wallet.rewardAddressHex, 'zz'), (error) => error.code === 1);
});

test('describePayload: text when it is text, hex when it is not', () => {
  assert.deepEqual(describePayload(toHex(new TextEncoder().encode('Sign in?\nNonce: 1'))), { kind: 'text', text: 'Sign in?\nNonce: 1' });
  assert.deepEqual(describePayload('c328'), { kind: 'hex', text: 'c328' });
  assert.deepEqual(describePayload('0001'), { kind: 'hex', text: '0001' });
});
