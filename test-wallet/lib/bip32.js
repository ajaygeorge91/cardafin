// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// BIP32-Ed25519 (Khovratovich & Law), the Cardano "V2" scheme, with the
// Icarus master key — what Lace, Eternl, Nami and cardano-address derive.
//
//   master  = PBKDF2-HMAC-SHA512(passphrase, entropy, 4096 rounds, 96 bytes), clamped
//   child i = from HMAC-SHA512(chain code, tag ‖ key ‖ i):
//             hardened (i ≥ 2^31) uses the private key, soft uses the public key;
//             kL' = kL + 8·zL (zL: first 28 bytes), kR' = kR + zR, both mod 2^256
//
// An extended private key here is { kL, kR, chainCode }, 32 bytes each. Its
// first 64 bytes (kL ‖ kR) are exactly what ed25519.js signs with.
//
// Checked against CML's Bip32PrivateKey byte for byte (npm run test:interop),
// and against vectors CML produced, offline (test/hd.test.mjs).

import { publicKeyOfExtended } from './ed25519.js';

export const HARDENED = 0x80000000;

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

async function hmacSha512(key, data) {
  const k = await globalThis.crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  return new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', k, data));
}

function le32(i) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, i >>> 0, true);
  return out;
}

function toNumberLE(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function toBytesLE(n, length) {
  const out = new Uint8Array(length);
  let v = n;
  for (let i = 0; i < length; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

const MOD_256 = 1n << 256n;

/** The Icarus master key for some BIP-39 entropy (and optional passphrase). */
export async function masterKeyFromEntropy(entropy, passphrase = '') {
  const password = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveBits']);
  const bits = await globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: entropy, iterations: 4096 }, password, 96 * 8);
  const xprv = new Uint8Array(bits);
  xprv[0] &= 0b1111_1000;
  xprv[31] &= 0b0001_1111;
  xprv[31] |= 0b0100_0000;
  return { kL: xprv.slice(0, 32), kR: xprv.slice(32, 64), chainCode: xprv.slice(64, 96) };
}

export function publicKeyOf(key) {
  return publicKeyOfExtended(concat(key.kL, key.kR));
}

export async function deriveChild(key, index) {
  const hardened = index >= HARDENED;
  const i = le32(index);
  const material = hardened ? concat(key.kL, key.kR) : publicKeyOf(key);
  const z = await hmacSha512(key.chainCode, concat(Uint8Array.of(hardened ? 0x00 : 0x02), material, i));
  const c = await hmacSha512(key.chainCode, concat(Uint8Array.of(hardened ? 0x01 : 0x03), material, i));
  const zL = toNumberLE(z.slice(0, 28));
  const zR = toNumberLE(z.slice(32, 64));
  const kL = (toNumberLE(key.kL) + 8n * zL) % MOD_256;
  const kR = (toNumberLE(key.kR) + zR) % MOD_256;
  return { kL: toBytesLE(kL, 32), kR: toBytesLE(kR, 32), chainCode: c.slice(32, 64) };
}

export async function derivePath(key, path) {
  let k = key;
  for (const index of path) k = await deriveChild(k, index);
  return k;
}

/** "m/1852'/1815'/0'/0/3" */
export function formatPath(path) {
  return `m/${path.map((i) => (i >= HARDENED ? `${i - HARDENED}'` : String(i))).join('/')}`;
}
