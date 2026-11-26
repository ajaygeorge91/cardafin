// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/bip32.ts by scripts/vendor-core.mjs — do not edit

// BIP32-Ed25519 public derivation (Khovratovich & Law, Cardano's "V2"):
// from an account's public key, every soft child — so a service can list
// all of an account's addresses without ever seeing a private key.
//
//   child i (soft only, i < 2^31):
//     Z  = HMAC-SHA512(chainCode, 0x02 ‖ A ‖ le32(i))
//     c' = HMAC-SHA512(chainCode, 0x03 ‖ A ‖ le32(i))[32..64]
//     A' = A + (8 · Z[0..28]) · G
//
// Hardened children need the private key and are refused. The curve
// arithmetic is here (BigInt, extended coordinates, a precomputed table for
// the base point) because node:crypto has no point addition. It is public
// data only, so constant time is not a concern.
//
// Checked against vectors from CML (`bip32.test.ts`) and live against CML
// for random keys (`npm run test:interop`).

import { createHmac } from "node:crypto";

                                          
import { ok } from "./result.js";
import { fail } from "./errors.js";

const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;
const GX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const GY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;

export const HARDENED = 0x80000000;

                                                            

const mod = (a        )         => {
  const r = a % P;
  return r >= 0n ? r : r + P;
};

function pow(base        , exp        )         {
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

const ZERO        = { X: 0n, Y: 1n, Z: 1n, T: 0n };
const BASE        = { X: GX, Y: GY, Z: 1n, T: mod(GX * GY) };

// add-2008-hwcd-3: unified, so it also doubles.
function add(p       , q       )        {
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

// Fixed-base table: TABLE[w][j] = j · 16^w · G, for 64 four-bit windows.
let TABLE                       ;
function table()            {
  if (!TABLE) {
    TABLE = [];
    let start = BASE;
    for (let w = 0; w < 64; w++) {
      const row          = [ZERO];
      for (let j = 1; j < 16; j++) row.push(add(row[j - 1] , start));
      TABLE.push(row);
      start = add(row[15] , start); // 16^(w+1) · G
    }
  }
  return TABLE;
}

/** k · G for 0 ≤ k < 2^256, by the table: 64 additions, no doublings. */
function multiplyBase(k        )        {
  const t = table();
  let result = ZERO;
  let rest = k;
  for (let w = 0; w < 64 && rest > 0n; w++) {
    const nibble = Number(rest & 15n);
    if (nibble !== 0) result = add(result, t[w] [nibble] );
    rest >>= 4n;
  }
  return result;
}

function bytesToNumberLE(bytes            )         {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) n = (n << 8n) | BigInt(bytes[i] ?? 0);
  return n;
}

function numberToBytesLE(n        , length        )             {
  const out = new Uint8Array(length);
  let v = n;
  for (let i = 0; i < length; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** RFC 8032 §5.1.3 point decoding, or undefined for bytes that are not a point. */
function decodePoint(bytes            )                    {
  if (bytes.length !== 32) return undefined;
  const last = bytes[31] ?? 0;
  const sign = last >> 7;
  const yBytes = Uint8Array.from(bytes);
  yBytes[31] = last & 0x7f;
  const y = bytesToNumberLE(yBytes);
  if (y >= P) return undefined;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  // x = u v^3 (u v^7)^((p-5)/8)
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

function encodePoint(p       )             {
  const zInv = pow(p.Z, P - 2n);
  const x = mod(p.X * zInv);
  const y = mod(p.Y * zInv);
  const out = numberToBytesLE(y, 32);
  if (x & 1n) out[31] = (out[31] ?? 0) | 0x80;
  return out;
}

/** A BIP32-Ed25519 extended public key: the key and its chain code. */
                                                                                                

/** 64 bytes as 128 hex characters: public key ‖ chain code (CML's `to_raw_bytes`, CIP-104's account key). */
export function parseBip32PublicKey(hex         )                         {
  if (typeof hex !== "string" || !/^[0-9a-fA-F]{128}$/.test(hex)) {
    return fail("INVALID_REQUEST", "an extended public key is 64 bytes: 128 hex characters (public key ‖ chain code)");
  }
  const bytes = Uint8Array.from(Buffer.from(hex, "hex"));
  const publicKey = bytes.slice(0, 32);
  if (!decodePoint(publicKey)) {
    return fail("INVALID_REQUEST", "the first 32 bytes are not an Ed25519 public key");
  }
  return ok({ publicKey, chainCode: bytes.slice(32, 64) });
}

export function bip32PublicKeyHex(key                )         {
  return Buffer.from(key.publicKey).toString("hex") + Buffer.from(key.chainCode).toString("hex");
}

function le32(i        )             {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, i >>> 0, true);
  return out;
}

/** The soft child `index` (0 ≤ index < 2^31). Throws on a hardened index: that needs the private key. */
export function derivePublicChild(parent                , index        )                 {
  if (!Number.isInteger(index) || index < 0 || index >= HARDENED) {
    throw new RangeError(`public derivation is for soft indices 0 … 2^31-1, got ${index}`);
  }
  const a = decodePoint(parent.publicKey);
  if (!a) throw new RangeError("the parent public key is not a curve point");
  const data = (tag        ) => Buffer.concat([Uint8Array.of(tag), parent.publicKey, le32(index)]);
  const z = createHmac("sha512", parent.chainCode).update(data(0x02)).digest();
  const c = createHmac("sha512", parent.chainCode).update(data(0x03)).digest();
  const zL = bytesToNumberLE(z.subarray(0, 28));
  const child = add(a, multiplyBase(8n * zL));
  return { publicKey: encodePoint(child), chainCode: Uint8Array.from(c.subarray(32, 64)) };
}

export function derivePublicPath(key                , path                   )                 {
  return path.reduce(derivePublicChild, key);
}
