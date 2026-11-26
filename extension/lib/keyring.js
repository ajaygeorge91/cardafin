// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Keys: recovery phrase <-> entropy (BIP-39), the Icarus root key (CIP-3),
// CIP-1852 accounts (m/1852'/1815'/n'), their payment and stake keys, the
// account public key (acct_xvk), and the two signatures a wallet makes: a vkey
// witness over a transaction body hash, and a CIP-8 COSE_Sign1 for signData.
//
// The private half — hardened derivation and Ed25519 signing — lives here and
// nowhere else, because src/core is public-key only by design (the server
// never holds a private key). Hashes, bech32 and CBOR come from the vendored
// core. Curve arithmetic is BigInt, with a fixed-base table: NOT constant time.
//
// Private keys exist only inside openSigner(): the caller decrypts the entropy,
// signs, and calls wipe(). Nothing in this module logs, stores or returns a
// private key, and no error message carries one.

import { blake2b224 } from '../vendor/core/blake2b.js';
import { encodeCbor } from '../vendor/core/cbor.js';
import { decodeBech32, encodeBech32 } from '../vendor/core/address.js';
import { entropyToMnemonic, generateMnemonic, mnemonicToEntropy } from './bip39.js';
import { fail } from './storage.js';

export const HARDENED = 0x80000000;
export const PURPOSE = 1852 + HARDENED;
export const COIN_TYPE = 1815 + HARDENED;
export const ROLE = { external: 0, internal: 1, stake: 2 };

// --- bytes -----------------------------------------------------------------------------------

export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) throw fail('INVALID', 'not a hex string');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export const equalBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

const unwrap = (r) => {
  if (!r.ok) throw fail('INVALID', r.error?.message ?? 'invalid');
  return r.value;
};

export const bech32 = {
  encode: (hrp, bytes) => unwrap(encodeBech32(hrp, bytes)),
  decode: (text) => {
    const { hrp, data } = unwrap(decodeBech32(String(text ?? '')));
    return { hrp, bytes: data };
  },
};

export const keyHash = (publicKey) => blake2b224(publicKey);

// --- BIP-39 ----------------------------------------------------------------------------------

const asWords = (words) => (Array.isArray(words) ? words.join(' ') : String(words ?? ''));

/** Words -> entropy. INVALID (with a message a person can act on) for a wrong word or checksum. */
export async function wordsToEntropy(words) {
  try {
    return await mnemonicToEntropy(asWords(words));
  } catch (error) {
    throw fail('INVALID', error.message);
  }
}

export async function entropyToWords(entropy) {
  return (await entropyToMnemonic(entropy)).split(' ');
}

export async function newWords(count = 24) {
  return (await generateMnemonic(count)).split(' ');
}

// --- Ed25519 (RFC 8032) ----------------------------------------------------------------------

const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;
const GX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const GY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;

const mod = (a, m = P) => {
  const r = a % m;
  return r >= 0n ? r : r + m;
};

function pow(base, exp) {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

const ZERO = { X: 0n, Y: 1n, Z: 1n, T: 0n };
const BASE = { X: GX, Y: GY, Z: 1n, T: mod(GX * GY) };

// add-2008-hwcd-3: unified, so it doubles too.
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

// TABLE[w][j] = j * 16^w * G: k*G in at most 64 additions.
let TABLE;
function multiplyBase(k) {
  if (!TABLE) {
    TABLE = [];
    let start = BASE;
    for (let w = 0; w < 64; w += 1) {
      const row = [ZERO];
      for (let j = 1; j < 16; j += 1) row.push(add(row[j - 1], start));
      TABLE.push(row);
      start = add(row[15], start);
    }
  }
  let result = ZERO;
  let rest = k;
  for (let w = 0; w < 64 && rest > 0n; w += 1) {
    const nibble = Number(rest & 15n);
    if (nibble !== 0) result = add(result, TABLE[w][nibble]);
    rest >>= 4n;
  }
  return result;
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

function encodePoint(p) {
  const zInv = pow(p.Z, P - 2n);
  const x = mod(p.X * zInv);
  const y = mod(p.Y * zInv);
  const out = numberToBytesLE(y, 32);
  if (x & 1n) out[31] |= 0x80;
  return out;
}

function decodePoint(bytes) {
  if (bytes.length !== 32) return undefined;
  const sign = bytes[31] >> 7;
  const yBytes = Uint8Array.from(bytes);
  yBytes[31] &= 0x7f;
  const y = bytesToNumberLE(yBytes);
  if (y >= P) return undefined;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  let x = mod(u * v3 * pow(u * v3 * v3 * v, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 !== u) {
    if (vx2 === mod(-u)) x = mod(x * SQRT_M1);
    else return undefined;
  }
  if (x === 0n && sign === 1) return undefined;
  if (Number(x & 1n) !== sign) x = mod(-x);
  return { X: x, Y: y, Z: 1n, T: mod(x * y) };
}

async function sha512(...parts) {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-512', concat(...parts)));
}

/** The 32-byte public key of a 64-byte extended key (kL ‖ kR). */
function publicKeyOfExtended(kL) {
  return encodePoint(multiplyBase(mod(bytesToNumberLE(kL), L)));
}

/** Sign with an extended key: kL is the scalar, kR the nonce prefix. */
async function signExtended(kL, kR, message) {
  const scalar = mod(bytesToNumberLE(kL), L);
  const publicKey = encodePoint(multiplyBase(scalar));
  const r = mod(bytesToNumberLE(await sha512(kR, message)), L);
  const R = encodePoint(multiplyBase(r));
  const k = mod(bytesToNumberLE(await sha512(R, publicKey, message)), L);
  const S = mod(r + k * scalar, L);
  return concat(R, numberToBytesLE(S, 32));
}

// --- BIP32-Ed25519 (Khovratovich & Law, Cardano "V2"), Icarus master key ----------------------

async function hmacSha512(key, data) {
  const k = await globalThis.crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  return new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', k, data));
}

function le32(i) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, i >>> 0, true);
  return out;
}

const MOD_256 = 1n << 256n;

/** CIP-3 Icarus: PBKDF2-HMAC-SHA512(passphrase '', entropy, 4096, 96 bytes), clamped. */
async function rootKey(entropy) {
  const password = await globalThis.crypto.subtle.importKey('raw', new Uint8Array(0), 'PBKDF2', false, ['deriveBits']);
  const xprv = new Uint8Array(await globalThis.crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: entropy, iterations: 4096 }, password, 96 * 8));
  xprv[0] &= 0b1111_1000;
  xprv[31] &= 0b0001_1111;
  xprv[31] |= 0b0100_0000;
  const key = { kL: xprv.slice(0, 32), kR: xprv.slice(32, 64), chainCode: xprv.slice(64, 96) };
  xprv.fill(0);
  return key;
}

async function derivePrivateChild(key, index) {
  const hardened = index >= HARDENED;
  const i = le32(index);
  const material = hardened ? concat(key.kL, key.kR) : publicKeyOfExtended(key.kL);
  const z = await hmacSha512(key.chainCode, concat(Uint8Array.of(hardened ? 0x00 : 0x02), material, i));
  const c = await hmacSha512(key.chainCode, concat(Uint8Array.of(hardened ? 0x01 : 0x03), material, i));
  if (hardened) material.fill(0);
  const kL = (bytesToNumberLE(key.kL) + 8n * bytesToNumberLE(z.slice(0, 28))) % MOD_256;
  const kR = (bytesToNumberLE(key.kR) + bytesToNumberLE(z.slice(32, 64))) % MOD_256;
  z.fill(0);
  return { kL: numberToBytesLE(kL, 32), kR: numberToBytesLE(kR, 32), chainCode: c.slice(32, 64) };
}

const wipeKey = (k) => {
  k?.kL?.fill(0);
  k?.kR?.fill(0);
};

async function derivePrivatePath(key, path) {
  let k = key;
  for (const index of path) {
    const next = await derivePrivateChild(k, index);
    if (k !== key) wipeKey(k);
    k = next;
  }
  return k;
}

function checkAccountIndex(index) {
  if (!Number.isInteger(index) || index < 0 || index >= HARDENED) throw fail('INVALID', 'account index must be 0 … 2^31-1');
}

async function accountPrivateKey(entropy, index) {
  checkAccountIndex(index);
  const root = await rootKey(entropy);
  try {
    return await derivePrivatePath(root, [PURPOSE, COIN_TYPE, index + HARDENED]);
  } finally {
    wipeKey(root);
  }
}

/** The account public key (CIP-5 acct_xvk: public key ‖ chain code). Public: it reveals balances, not funds. */
export async function accountXvk(entropy, index) {
  const account = await accountPrivateKey(entropy, index);
  try {
    return bech32.encode('acct_xvk', concat(publicKeyOfExtended(account.kL), account.chainCode));
  } finally {
    wipeKey(account);
  }
}

export function parseXvk(xvk) {
  const { hrp, bytes } = bech32.decode(xvk);
  if (hrp !== 'acct_xvk' || bytes.length !== 64) throw fail('INVALID', 'not an account public key (acct_xvk)');
  return { publicKey: bytes.slice(0, 32), chainCode: bytes.slice(32, 64) };
}

async function derivePublicChild(parent, index) {
  if (!Number.isInteger(index) || index < 0 || index >= HARDENED) throw fail('INVALID', 'public derivation is for soft indices');
  const a = decodePoint(parent.publicKey);
  if (!a) throw fail('INVALID', 'not a curve point');
  const data = (tag) => concat(Uint8Array.of(tag), parent.publicKey, le32(index));
  const z = await hmacSha512(parent.chainCode, data(0x02));
  const c = await hmacSha512(parent.chainCode, data(0x03));
  const child = add(a, multiplyBase(8n * bytesToNumberLE(z.slice(0, 28))));
  return { publicKey: encodePoint(child), chainCode: c.slice(32, 64) };
}

// --- addresses -------------------------------------------------------------------------------

export const networkIdOf = (network) => (network === 'mainnet' ? 1 : 0);

export function bech32Address(bytes) {
  const type = bytes[0] >> 4;
  const mainnet = (bytes[0] & 0x0f) === 1;
  const reward = type === 0x0e || type === 0x0f;
  return bech32.encode(reward ? (mainnet ? 'stake' : 'stake_test') : mainnet ? 'addr' : 'addr_test', bytes);
}

/** An address as bytes, from bech32 or hex (CIP-30 allows both). */
export function addressBytes(address) {
  const text = String(address ?? '');
  if (/^[0-9a-fA-F]+$/.test(text) && text.length % 2 === 0) return fromHex(text);
  return bech32.decode(text).bytes;
}

export const baseAddressBytes = (networkId, paymentHash, stakeHash) => concat(Uint8Array.of(0x00 | networkId), paymentHash, stakeHash);
export const rewardAddressBytes = (networkId, stakeHash) => concat(Uint8Array.of(0xe0 | networkId), stakeHash);

/**
 * One account seen from its public key: key hashes and addresses at any soft
 * path, cached. Never able to sign.
 */
export function accountView(xvk) {
  const root = parseXvk(xvk);
  const roles = new Map();
  const hashes = new Map();
  const roleKey = (role) => {
    if (!roles.has(role)) roles.set(role, derivePublicChild(root, role));
    return roles.get(role);
  };
  const hashAt = (role, index) => {
    const id = `${role}/${index}`;
    if (!hashes.has(id)) hashes.set(id, roleKey(role).then((k) => derivePublicChild(k, index)).then((k) => keyHash(k.publicKey)));
    return hashes.get(id);
  };
  return {
    xvk,
    hashAt,
    stakeHash: () => hashAt(ROLE.stake, 0),
    async baseAddress(networkId, role, index) {
      return bech32Address(baseAddressBytes(networkId, await hashAt(role, index), await hashAt(ROLE.stake, 0)));
    },
    async rewardAddress(networkId) {
      return bech32Address(rewardAddressBytes(networkId, await hashAt(ROLE.stake, 0)));
    },
  };
}

export function formatPath(accountIndex, role, index) {
  return `m/1852'/1815'/${accountIndex}'/${role}/${index}`;
}

// --- signing ---------------------------------------------------------------------------------

/** How far a signer looks for a payment key it was not told the path of. */
export const SIGNING_WINDOW = 50;

/**
 * The private side of one account, for one request. `paths` ([{ role, index }])
 * are where its keys are known to be (the discovered addresses); anything else
 * is searched for within SIGNING_WINDOW. Call wipe() when done.
 */
export async function openSigner(entropy, accountIndex, { paths = [] } = {}) {
  let account = await accountPrivateKey(entropy, accountIndex);
  const roleKeys = new Map();
  const keys = new Map(); // `${role}/${index}` -> { kL, kR, publicKey, hash }
  const byHash = new Map();

  async function key(role, index) {
    if (!account) throw fail('INVALID', 'this signer was wiped');
    const id = `${role}/${index}`;
    if (!keys.has(id)) {
      if (!roleKeys.has(role)) roleKeys.set(role, await derivePrivateChild(account, role));
      const k = await derivePrivateChild(roleKeys.get(role), index);
      const publicKey = publicKeyOfExtended(k.kL);
      const entry = { kL: k.kL, kR: k.kR, publicKey, hash: toHex(keyHash(publicKey)) };
      keys.set(id, entry);
      byHash.set(entry.hash, entry);
    }
    return keys.get(id);
  }

  async function keyFor(hashHex) {
    const wanted = String(hashHex).toLowerCase();
    if (byHash.has(wanted)) return byHash.get(wanted);
    await key(ROLE.stake, 0);
    for (const { role, index } of paths) {
      if ((await key(role, index)).hash === wanted) return byHash.get(wanted);
    }
    if (byHash.has(wanted)) return byHash.get(wanted);
    for (let index = 0; index < SIGNING_WINDOW; index += 1) {
      for (const role of [ROLE.external, ROLE.internal]) {
        if ((await key(role, index)).hash === wanted) return byHash.get(wanted);
      }
    }
    return undefined;
  }

  return {
    keyFor: async (hashHex) => ((await keyFor(hashHex)) ? true : false),
    stakeHash: async () => (await key(ROLE.stake, 0)).hash,

    /**
     * vkey witnesses over a body hash, one per key hash this account holds.
     * Returns { witnesses: [{ vkey, signature }] (hex), missing: [keyHash] }.
     */
    async witness(bodyHashHex, keyHashes) {
      const message = fromHex(bodyHashHex);
      const witnesses = [];
      const missing = [];
      for (const hash of new Set(keyHashes.map((h) => String(h).toLowerCase()))) {
        const k = await keyFor(hash);
        if (!k) {
          missing.push(hash);
          continue;
        }
        witnesses.push({ vkey: toHex(k.publicKey), signature: toHex(await signExtended(k.kL, k.kR, message)) });
      }
      return { witnesses, missing };
    },

    /**
     * CIP-8 / CIP-30 signData: `payloadHex` signed as it is under a protected
     * header naming the address. `address` is bytes of an address this account
     * holds the key for (its reward address, or a payment address).
     * Returns { signature: COSE_Sign1 hex, key: COSE_Key hex }, or undefined
     * when the account holds no key for that address.
     */
    async signData(address, payloadHex) {
      const type = address[0] >> 4;
      let hash;
      if ((type === 0x0e && address.length === 29) || (type === 0x06 && address.length === 29) || (type === 0x00 && address.length === 57)) {
        hash = toHex(address.subarray(1, 29));
      } else {
        return undefined;
      }
      if (type === 0x00 && toHex(address.subarray(29)) !== (await key(ROLE.stake, 0)).hash) return undefined;
      const k = await keyFor(hash);
      if (!k) return undefined;
      const payload = fromHex(payloadHex);
      const protectedBytes = encodeCbor(new Map([[1, -8], ['address', Uint8Array.from(address)]]));
      const sigStructure = encodeCbor(['Signature1', protectedBytes, new Uint8Array(0), payload]);
      const signature = await signExtended(k.kL, k.kR, sigStructure);
      const coseSign1 = encodeCbor([protectedBytes, new Map([['hashed', false]]), payload, signature]);
      const coseKey = encodeCbor(new Map([[1, 1], [3, -8], [-1, 6], [-2, k.publicKey]]));
      return { signature: toHex(coseSign1), key: toHex(coseKey) };
    },

    /** Zero every private byte this signer derived. */
    wipe() {
      for (const k of keys.values()) {
        k.kL.fill(0);
        k.kR.fill(0);
      }
      for (const k of roleKeys.values()) wipeKey(k);
      wipeKey(account);
      keys.clear();
      byHash.clear();
      roleKeys.clear();
      account = undefined;
    },
  };
}
