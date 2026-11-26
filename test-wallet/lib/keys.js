// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Reading a private key the way people actually have one.
//
// Accepted, and what each becomes:
//   64 hex characters                      32-byte seed
//   128 / 192 hex characters               extended key (‖ chain code, dropped)
//   ed25519_sk1… stake_sk1… addr_sk1…      32-byte seed           (CIP-5)
//   ed25519e_sk1…                          64-byte extended key   (CIP-5)
//   stake_xsk1… addr_xsk1… acct_xsk1…      extended key ‖ chain code
//   cardano-cli .skey JSON                 "…SigningKeyShelley_ed25519" → seed,
//                                          "…ExtendedSigningKeyShelley_ed25519_bip32" → extended
//
// Root and account keys are wallets, not single keys: `identifySecret`
// below turns a root_xsk / xprv into an HD wallet (every account, as from
// its recovery phrase) and an acct_xsk into a one-account wallet.

import { decode as decodeBech32 } from './bech32.js';
import { mnemonicToEntropy } from './bip39.js';
import { fromHex, toHex } from './bytes.js';
import { expandSeed, publicKeyOfExtended } from './ed25519.js';

const SEED_HRPS = ['ed25519_sk', 'stake_sk', 'addr_sk'];
const EXTENDED_HRPS = ['ed25519e_sk', 'stake_xsk', 'addr_xsk', 'acct_xsk'];
const ROOT_HRPS = ['root_xsk', 'xprv'];

function fromSeed(seed, format) {
  return { kind: 'seed', format, secret: seed };
}

function fromExtended(bytes, format) {
  const extended = bytes.slice(0, 64);
  // An Ed25519 scalar has its low three bits and its top bit clear. A key
  // that does not is not an extended Ed25519 key, whatever it is labelled.
  if ((extended[0] & 7) !== 0 || (extended[31] & 0x80) !== 0) {
    throw new Error('this is not an extended Ed25519 key (its scalar is not clamped)');
  }
  return { kind: 'extended', format, secret: extended };
}

function fromEnvelope(text) {
  let envelope;
  try {
    envelope = JSON.parse(text);
  } catch {
    throw new Error('this looks like JSON but does not parse');
  }
  const type = String(envelope?.type ?? '');
  const cbor = String(envelope?.cborHex ?? '').toLowerCase();
  if (type.includes('Extended') && cbor.startsWith('5880') && cbor.length === 4 + 256) {
    return fromExtended(fromHex(cbor.slice(4)), 'cardano-cli extended .skey');
  }
  if (type.includes('SigningKey') && cbor.startsWith('5820') && cbor.length === 4 + 64) {
    return fromSeed(fromHex(cbor.slice(4)), 'cardano-cli .skey');
  }
  throw new Error(`a cardano-cli key file of type "${type || 'unknown'}" is not a signing key this wallet can use`);
}

/** Parse what a person pasted. Throws an Error whose message can be shown to them. */
export function parsePrivateKey(input) {
  const text = String(input ?? '').trim();
  if (text === '') throw new Error('paste a private key first');

  if (text.startsWith('{')) return fromEnvelope(text);

  if (/^[0-9a-fA-F]+$/.test(text)) {
    if (text.length === 64) return fromSeed(fromHex(text), 'hex seed');
    if (text.length === 128 || text.length === 192) return fromExtended(fromHex(text), 'hex extended key');
    throw new Error(`a hex key is 64 (seed) or 128 (extended) characters; this is ${text.length}`);
  }

  let decoded;
  try {
    decoded = decodeBech32(text);
  } catch (error) {
    throw new Error(`not a key this wallet recognises (${error.message})`);
  }
  const { hrp, bytes } = decoded;
  if (hrp === 'root_xsk') {
    throw new Error('this is a root key; derive a stake key from it first (e.g. cardano-address key child 1852H/1815H/0H/2/0)');
  }
  if (SEED_HRPS.includes(hrp)) {
    if (bytes.length !== 32) throw new Error(`${hrp} should hold 32 bytes, this holds ${bytes.length}`);
    return fromSeed(bytes, hrp);
  }
  if (EXTENDED_HRPS.includes(hrp)) {
    if (bytes.length !== 64 && bytes.length !== 96) throw new Error(`${hrp} should hold 64 or 96 bytes, this holds ${bytes.length}`);
    return fromExtended(bytes, hrp);
  }
  if (hrp.endsWith('_vk') || hrp.endsWith('_xvk')) {
    throw new Error('this is a public (verification) key; signing needs the private key');
  }
  throw new Error(`"${hrp}" keys are not supported; use an ed25519_sk, ed25519e_sk, stake_xsk or a cardano-cli .skey`);
}

/** The 64-byte extended form every key is signed with. */
export async function extendedKeyOf(parsed) {
  return parsed.kind === 'seed' ? expandSeed(parsed.secret) : parsed.secret;
}

export async function publicKeyOf(parsed) {
  return publicKeyOfExtended(await extendedKeyOf(parsed));
}

/** What is stored: enough to rebuild the key, as plain JSON. */
export function serialiseKey(parsed) {
  return { kind: parsed.kind, format: parsed.format, secretHex: toHex(parsed.secret) };
}

export function deserialiseKey(stored) {
  if (!stored || (stored.kind !== 'seed' && stored.kind !== 'extended')) throw new Error('no key stored');
  return { kind: stored.kind, format: stored.format, secret: fromHex(stored.secretHex) };
}

/** A fresh random test key, as a 32-byte seed. */
export function generateKey() {
  return fromSeed(globalThis.crypto.getRandomValues(new Uint8Array(32)), 'generated');
}

// --- anything a person pastes: a phrase, a root key, an account key, a key ----------------

const split96 = (bytes) => ({ kL: bytes.slice(0, 32), kR: bytes.slice(32, 64), chainCode: bytes.slice(64, 96) });

/**
 * What was pasted, worked out — so the person never has to say:
 *   { type: 'phrase', entropy, words, label }         12–24 words (checksum checked)
 *   { type: 'root', master, label }                    root_xsk1… / xprv1… (96 bytes)
 *   { type: 'account', account, label }                acct_xsk1… with its chain code (96 bytes)
 *   { type: 'key', parsed, label }                     any single signing key parsePrivateKey reads
 * Throws an Error a person can act on for anything else (public keys included).
 */
export async function identifySecret(input) {
  const text = String(input ?? '').trim();
  if (text === '') throw new Error('paste a recovery phrase or a key first');
  // Words, however they were copied: spaces, commas, new lines, numbered ("1. abandon").
  const words = text.toLowerCase().split(/[\s,]+/).filter((w) => w && !/^\d+[.)]?$/.test(w));
  if (words.length >= 12 && words.every((w) => /^[a-z]+$/.test(w))) {
    const entropy = await mnemonicToEntropy(words.join(' '));
    return { type: 'phrase', entropy, words: words.length, label: `${words.length}-word recovery phrase` };
  }
  if (!text.startsWith('{') && !/^[0-9a-fA-F]+$/.test(text)) {
    let decoded;
    try {
      decoded = decodeBech32(text);
    } catch {
      decoded = null;
    }
    if (decoded && ROOT_HRPS.includes(decoded.hrp)) {
      if (decoded.bytes.length !== 96) throw new Error(`a root key holds 96 bytes; this holds ${decoded.bytes.length}`);
      const master = split96(decoded.bytes);
      if ((master.kL[0] & 7) !== 0) throw new Error('this is not a root key (its scalar is not clamped)');
      return { type: 'root', master, label: `root key (${decoded.hrp}) — every account, as from its recovery phrase` };
    }
    if (decoded?.hrp === 'acct_xsk' && decoded.bytes.length === 96) {
      return { type: 'account', account: split96(decoded.bytes), label: 'account key (acct_xsk) — one account, with all its addresses' };
    }
  }
  const parsed = parsePrivateKey(text);
  return { type: 'key', parsed, label: `single key (${parsed.format})` };
}
