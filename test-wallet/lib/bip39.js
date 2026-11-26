// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// BIP-39: recovery phrases ↔ entropy. Cardano wallets (Icarus/Shelley)
// derive keys from the entropy itself, not from the BIP-39 seed, so this is
// all the wallet needs: the words, the checksum, and the entropy.

import { ENGLISH } from './wordlist-english.js';

const INDEX = new Map(ENGLISH.map((word, i) => [word, i]));
const WORD_COUNTS = [12, 15, 18, 21, 24];

async function sha256(bytes) {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
}

function bitsOf(bytes) {
  return Array.from(bytes, (b) => b.toString(2).padStart(8, '0')).join('');
}

/** 16–32 bytes of entropy (a multiple of 4) → words. */
export async function entropyToMnemonic(entropy) {
  if (!(entropy instanceof Uint8Array) || entropy.length < 16 || entropy.length > 32 || entropy.length % 4 !== 0) {
    throw new Error('entropy must be 16, 20, 24, 28 or 32 bytes');
  }
  const checksumBits = entropy.length / 4;
  const bits = bitsOf(entropy) + bitsOf(await sha256(entropy)).slice(0, checksumBits);
  const words = [];
  for (let i = 0; i < bits.length; i += 11) words.push(ENGLISH[Number.parseInt(bits.slice(i, i + 11), 2)]);
  return words.join(' ');
}

/** Words → entropy. Throws, with a message a person can act on, if a word or the checksum is wrong. */
export async function mnemonicToEntropy(mnemonic) {
  const words = String(mnemonic ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!WORD_COUNTS.includes(words.length)) {
    throw new Error(`a recovery phrase has 12, 15, 18, 21 or 24 words; this has ${words.length}`);
  }
  const unknown = words.filter((w) => !INDEX.has(w));
  if (unknown.length > 0) throw new Error(`not in the BIP-39 word list: ${unknown.slice(0, 3).join(', ')}`);
  const bits = words.map((w) => INDEX.get(w).toString(2).padStart(11, '0')).join('');
  const entropyBits = (words.length * 11 * 32) / 33;
  const entropy = new Uint8Array(entropyBits / 8);
  for (let i = 0; i < entropy.length; i += 1) entropy[i] = Number.parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  const expected = bitsOf(await sha256(entropy)).slice(0, entropyBits / 32);
  if (bits.slice(entropyBits) !== expected) {
    throw new Error('the checksum does not match: a word is wrong or out of order');
  }
  return entropy;
}

/** A new random phrase, 24 words by default. */
export async function generateMnemonic(words = 24) {
  if (!WORD_COUNTS.includes(words)) throw new Error('12, 15, 18, 21 or 24 words');
  return entropyToMnemonic(globalThis.crypto.getRandomValues(new Uint8Array((words / 3) * 4)));
}
