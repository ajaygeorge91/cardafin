// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George
// generated from src/core/blake2b.ts by scripts/vendor-core.mjs — do not edit

// BLAKE2b (RFC 7693), unkeyed, any digest size from 1 to 64 bytes.
//
// `node:crypto` only offers `blake2b512`, and Cardano needs other sizes:
// 224 bits for key hashes and policy ids, 160 bits for CIP-14 fingerprints.
// The digest size is part of the parameter block, so a 224-bit digest is NOT
// the first 28 bytes of the 512-bit one — truncating would give a different
// (wrong) answer. Hence this file.
//
// Written for clarity over speed: 64-bit words as BigInt. Cardano hashes
// are of small inputs (a 32-byte key, a short script), so that is plenty.
// Checked against RFC 7693's reference vector, the vectors in
// `src/fixtures/vectors.ts`, and `node:crypto`'s blake2b512 on random input.

const MASK_64 = (1n << 64n) - 1n;

const IV                    = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];

const SIGMA                                 = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
  [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
  [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
  [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
  [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
  [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
  [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
  [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
  [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];

const BLOCK_BYTES = 128;
const ROUNDS = 12;

function rotr(x        , n        )         {
  return ((x >> n) | (x << (64n - n))) & MASK_64;
}

function word(v                   , i        )         {
  return v[i] ?? 0n;
}

function g(v          , a        , b        , c        , d        , x        , y        )       {
  v[a] = (word(v, a) + word(v, b) + x) & MASK_64;
  v[d] = rotr(word(v, d) ^ word(v, a), 32n);
  v[c] = (word(v, c) + word(v, d)) & MASK_64;
  v[b] = rotr(word(v, b) ^ word(v, c), 24n);
  v[a] = (word(v, a) + word(v, b) + y) & MASK_64;
  v[d] = rotr(word(v, d) ^ word(v, a), 16n);
  v[c] = (word(v, c) + word(v, d)) & MASK_64;
  v[b] = rotr(word(v, b) ^ word(v, c), 63n);
}

function compress(h          , block            , counter        , last         )       {
  const m           = [];
  for (let i = 0; i < 16; i++) {
    let w = 0n;
    for (let j = 7; j >= 0; j--) {
      w = (w << 8n) | BigInt(block[i * 8 + j] ?? 0);
    }
    m.push(w);
  }

  const v = [...h, ...IV];
  v[12] = word(v, 12) ^ (counter & MASK_64);
  v[13] = word(v, 13) ^ (counter >> 64n);
  if (last) {
    v[14] = word(v, 14) ^ MASK_64;
  }

  for (let round = 0; round < ROUNDS; round++) {
    const s = SIGMA[round % 10] ?? [];
    const x = (i        )         => word(m, s[i] ?? 0);
    g(v, 0, 4, 8, 12, x(0), x(1));
    g(v, 1, 5, 9, 13, x(2), x(3));
    g(v, 2, 6, 10, 14, x(4), x(5));
    g(v, 3, 7, 11, 15, x(6), x(7));
    g(v, 0, 5, 10, 15, x(8), x(9));
    g(v, 1, 6, 11, 12, x(10), x(11));
    g(v, 2, 7, 8, 13, x(12), x(13));
    g(v, 3, 4, 9, 14, x(14), x(15));
  }

  for (let i = 0; i < 8; i++) {
    h[i] = word(h, i) ^ word(v, i) ^ word(v, i + 8);
  }
}

/**
 * BLAKE2b of `input` with a `digestBytes`-byte output (1–64). Throws on a
 * digest size outside that range: that is a programming error, not input.
 */
export function blake2b(input            , digestBytes        )             {
  if (!Number.isInteger(digestBytes) || digestBytes < 1 || digestBytes > 64) {
    throw new RangeError(`blake2b digest size must be 1..64 bytes, got ${digestBytes}`);
  }

  const h = [...IV];
  // Parameter block word 0: digest length, key length 0, fanout 1, depth 1.
  h[0] = word(h, 0) ^ 0x01010000n ^ BigInt(digestBytes);

  // Every block but the last is compressed as it is. The last one — which
  // for an empty input is a single all-zero block — carries the final flag,
  // and a message that fills its last block exactly gets no extra block.
  const blocks = Math.max(1, Math.ceil(input.length / BLOCK_BYTES));
  for (let i = 0; i < blocks; i++) {
    const start = i * BLOCK_BYTES;
    const chunk = input.subarray(start, start + BLOCK_BYTES);
    const block = new Uint8Array(BLOCK_BYTES);
    block.set(chunk);
    const last = i === blocks - 1;
    compress(h, block, BigInt(start + chunk.length), last);
  }

  const out = new Uint8Array(digestBytes);
  for (let i = 0; i < digestBytes; i++) {
    out[i] = Number((word(h, i >> 3) >> BigInt(8 * (i & 7))) & 0xffn);
  }
  return out;
}

/** The 28-byte hash Cardano uses for key hashes, script hashes and policy ids. */
export function blake2b224(input            )             {
  return blake2b(input, 28);
}

/** The 20-byte hash CIP-14 asset fingerprints are built from. */
export function blake2b160(input            )             {
  return blake2b(input, 20);
}
