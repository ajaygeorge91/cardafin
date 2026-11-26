// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import { BLAKE2B_VECTORS } from "../fixtures/vectors.ts";
import { bytesToHex } from "./assets.ts";
import { blake2b, blake2b160, blake2b224 } from "./blake2b.ts";

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

test("every published BLAKE2b vector, at every digest size it is given for", () => {
  for (const vector of BLAKE2B_VECTORS) {
    assert.equal(
      bytesToHex(blake2b(utf8(vector.input), vector.digestBytes)),
      vector.hex,
      `blake2b-${vector.digestBytes * 8}("${vector.input}")`,
    );
  }
});

test("the 224- and 160-bit helpers are the right sizes, not truncations of 512", () => {
  const abc = utf8("abc");
  assert.equal(blake2b224(abc).length, 28);
  assert.equal(blake2b160(abc).length, 20);
  // The digest size is in the parameter block, so a shorter digest is a
  // different hash, not a prefix. A truncating implementation fails here.
  const full = bytesToHex(blake2b(abc, 64));
  assert.notEqual(bytesToHex(blake2b224(abc)), full.slice(0, 56));
});

test("matches node:crypto's blake2b512 across block boundaries", () => {
  // 0, 1, a block less one, exactly one block, one more, and several blocks:
  // the final-block and counter handling is where BLAKE2b implementations break.
  const lengths = [0, 1, 55, 127, 128, 129, 255, 256, 257, 1000];
  for (const length of lengths) {
    const input = randomBytes(length);
    const expected = createHash("blake2b512").update(input).digest("hex");
    assert.equal(bytesToHex(blake2b(input, 64)), expected, `length ${length}`);
  }
});

test("a digest size outside 1..64 is a programming error", () => {
  assert.throws(() => blake2b(new Uint8Array(0), 0), RangeError);
  assert.throws(() => blake2b(new Uint8Array(0), 65), RangeError);
  assert.throws(() => blake2b(new Uint8Array(0), 28.5), RangeError);
});
