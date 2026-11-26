// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Ed25519 signing (RFC 8032), in plain JavaScript with BigInt.
//
// Why hand-written: the test wallet runs inside Chrome, and WebCrypto only
// gained Ed25519 in Chrome 137. This works in any Chrome, in Node, and in
// an extension service worker. SHA-512 comes from WebCrypto, which all
// three have.
//
// Two ways in, because Cardano has two kinds of private key:
//   * a 32-byte seed (`ed25519_sk`, cardano-cli's normal `.skey`) — hashed
//     and clamped into a scalar, as RFC 8032 says;
//   * a 64-byte extended key (`ed25519e_sk`, `stake_xsk`, BIP32-Ed25519) —
//     already the scalar and the nonce prefix, used as they are.
//
// NOT constant-time. This is a test wallet for keys that hold nothing; it
// must never be used with a key that matters.

const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const GX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const GY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;

const mod = (a, m = P) => {
  const r = a % m;
  return r >= 0n ? r : r + m;
};

function pow(base, exp, m = P) {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

const invert = (a) => pow(a, P - 2n);

// Points in extended coordinates (X, Y, Z, T), x = X/Z, y = Y/Z, xy = T/Z.
const ZERO = { X: 0n, Y: 1n, Z: 1n, T: 0n };
const BASE = { X: GX, Y: GY, Z: 1n, T: mod(GX * GY) };

// "add-2008-hwcd-3": unified addition for a = -1, so it doubles too.
function add(p, q) {
  const a = mod((p.Y - p.X) * (q.Y - q.X));
  const b = mod((p.Y + p.X) * (q.Y + q.X));
  const c = mod(p.T * 2n * D * q.T);
  const d = mod(p.Z * 2n * q.Z);
  const e = b - a;
  const f = d - c;
  const g = d + c;
  const h = b + a;
  return { X: mod(e * f), Y: mod(g * h), Z: mod(f * g), T: mod(e * h) };
}

function multiply(scalar, point = BASE) {
  let result = ZERO;
  let addend = point;
  let k = scalar;
  while (k > 0n) {
    if (k & 1n) result = add(result, addend);
    addend = add(addend, addend);
    k >>= 1n;
  }
  return result;
}

function encodePoint(p) {
  const zInv = invert(p.Z);
  const x = mod(p.X * zInv);
  const y = mod(p.Y * zInv);
  const out = numberToBytesLE(y, 32);
  if (x & 1n) out[31] |= 0x80;
  return out;
}

function bytesToNumberLE(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function numberToBytesLE(n, length) {
  const out = new Uint8Array(length);
  let v = n;
  for (let i = 0; i < length; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

async function sha512(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-512', joined));
}

/**
 * A 32-byte seed → the 64-byte extended key RFC 8032 derives from it:
 * the clamped scalar, then the nonce prefix.
 */
export async function expandSeed(seed) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) {
    throw new Error('an Ed25519 seed is 32 bytes');
  }
  const h = await sha512(seed);
  h[0] &= 248;
  h[31] &= 127;
  h[31] |= 64;
  return h;
}

/** The 32-byte public key of a 64-byte extended key. */
export function publicKeyOfExtended(extended) {
  if (!(extended instanceof Uint8Array) || extended.length !== 64) {
    throw new Error('an extended Ed25519 key is 64 bytes');
  }
  const scalar = mod(bytesToNumberLE(extended.subarray(0, 32)), L);
  return encodePoint(multiply(scalar));
}

/** Sign with a 64-byte extended key (scalar ‖ prefix). */
export async function signExtended(extended, message) {
  if (!(extended instanceof Uint8Array) || extended.length !== 64) {
    throw new Error('an extended Ed25519 key is 64 bytes');
  }
  const scalar = mod(bytesToNumberLE(extended.subarray(0, 32)), L);
  const prefix = extended.subarray(32, 64);
  const publicKey = encodePoint(multiply(scalar));

  const r = mod(bytesToNumberLE(await sha512(prefix, message)), L);
  const R = encodePoint(multiply(r));
  const k = mod(bytesToNumberLE(await sha512(R, publicKey, message)), L);
  const S = mod(r + k * scalar, L);

  const signature = new Uint8Array(64);
  signature.set(R, 0);
  signature.set(numberToBytesLE(S, 32), 32);
  return signature;
}

/** Sign with a 32-byte seed, exactly as RFC 8032 §5.1.6. */
export async function signSeed(seed, message) {
  return signExtended(await expandSeed(seed), message);
}

export async function publicKeyOfSeed(seed) {
  return publicKeyOfExtended(await expandSeed(seed));
}
