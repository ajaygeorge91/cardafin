// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The decoder reads whatever a browser sent, so most of this file is about
// what it refuses. The positive cases are RFC 8949 Appendix A's own table.

import test from "node:test";
import assert from "node:assert/strict";

import { bytesToHex, hexToBytes } from "./assets.ts";
import type { CborValue } from "./cbor.ts";
import { COSE_SIGN1_TAG, decodeCbor, encodeCbor, isCborMap, isCborTagged } from "./cbor.ts";

function decodeHex(hex: string): CborValue {
  const r = decodeCbor(hexToBytes(hex));
  if (!r.ok) {
    throw new Error(`${hex}: ${r.error.message}`);
  }
  return r.value;
}

function refused(hex: string): string {
  const r = decodeCbor(hexToBytes(hex));
  assert.equal(r.ok, false, `${hex} should be refused`);
  return r.ok ? "" : r.error.message;
}

// RFC 8949 Appendix A, the rows inside the supported subset.
const APPENDIX_A: [CborValue, string][] = [
  [0, "00"],
  [1, "01"],
  [10, "0a"],
  [23, "17"],
  [24, "1818"],
  [25, "1819"],
  [100, "1864"],
  [1000, "1903e8"],
  [1000000, "1a000f4240"],
  [1000000000000, "1b000000e8d4a51000"],
  [-1, "20"],
  [-10, "29"],
  [-100, "3863"],
  [-1000, "3903e7"],
  [false, "f4"],
  [true, "f5"],
  [null, "f6"],
  [new Uint8Array(0), "40"],
  [hexToBytes("01020304"), "4401020304"],
  ["", "60"],
  ["a", "6161"],
  ["IETF", "6449455446"],
  ["\u00fc", "62c3bc"],
  ["\u6c34", "63e6b0b4"],
  [[], "80"],
  [[1, 2, 3], "83010203"],
  [[1, [2, 3], [4, 5]], "8301820203820405"],
  [new Map(), "a0"],
  [new Map([[1, 2], [3, 4]]), "a201020304"],
  [new Map<string, CborValue>([["a", 1], ["b", [2, 3]]]), "a26161016162820203"],
  [["a", new Map([["b", "c"]])], "826161a161626163"],
];

test("RFC 8949 Appendix A: every in-subset row decodes and re-encodes byte-identically", () => {
  for (const [value, hex] of APPENDIX_A) {
    assert.deepEqual(decodeHex(hex), value, `decode ${hex}`);
    assert.equal(bytesToHex(encodeCbor(value)), hex, `encode ${hex}`);
  }
});

test("a 25-item array uses the one-byte length form", () => {
  const items = Array.from({ length: 25 }, (_, i) => i + 1);
  const hex = bytesToHex(encodeCbor(items));
  assert.ok(hex.startsWith("9819"));
  assert.deepEqual(decodeHex(hex), items);
});

test("a long byte string round-trips through the two-byte length form", () => {
  const bytes = Uint8Array.from({ length: 300 }, (_, i) => i & 0xff);
  const encoded = encodeCbor(bytes);
  assert.equal(bytesToHex(encoded.slice(0, 3)), "59012c");
  assert.deepEqual(decodeHex(bytesToHex(encoded)), bytes);
});

test("tag 18 (COSE_Sign1) is accepted around the top-level item only", () => {
  const tagged = decodeHex("d28440a0f640");
  assert.ok(isCborTagged(tagged));
  assert.equal(tagged.tag, COSE_SIGN1_TAG);
  assert.deepEqual(tagged.value, [new Uint8Array(0), new Map(), null, new Uint8Array(0)]);
  assert.equal(bytesToHex(encodeCbor(tagged)), "d28440a0f640");

  assert.match(refused("81d240"), /tag 18 is outside/);
});

test("COSE-style maps keep integer and text keys apart", () => {
  // { 1: -8, "address": h'e0' } — the shape of a CIP-30 protected header.
  const map = decodeHex("a20127676164647265737341e0");
  assert.ok(isCborMap(map));
  assert.equal(map.get(1), -8);
  assert.deepEqual(map.get("address"), hexToBytes("e0"));
  assert.equal(map.has("1"), false);
});

test("outside the subset is refused, never approximated", () => {
  assert.match(refused("f93c00"), /floating-point/); // 1.0 as a half float
  assert.match(refused("fb3ff199999999999a"), /floating-point/); // 1.1
  assert.match(refused("f7"), /simple value 23/); // undefined
  assert.match(refused("c074323031332d30332d32315432303a30343a30305a"), /tag 0/);
  assert.match(refused("5f42010243030405ff"), /indefinite/);
  assert.match(refused("9fff"), /indefinite/);
  assert.match(refused("bfff"), /indefinite/);
  assert.match(refused("1bffffffffffffffff"), /beyond 2\^53/);
  assert.match(refused("1c"), /reserved/);
});

test("malformed input is refused with a reason", () => {
  assert.match(refused(""), /end of input/);
  assert.match(refused("0000"), /1 trailing byte/);
  assert.match(refused("4401"), /runs past the end/);
  assert.match(refused("62c328"), /not valid UTF-8/);
  assert.match(refused("a2010201 03".replace(" ", "")), /duplicate map key 1/);
  assert.match(refused("a14101 02".replace(" ", "")), /keys must be integers or text/);
  assert.match(refused("9a7fffffff"), /array claims/);
  assert.match(refused("ba7fffffff"), /map claims/);
});

test("nesting is bounded, so a hostile blob cannot recurse without limit", () => {
  assert.match(refused("81".repeat(40) + "00"), /nested deeper/);
  assert.ok(decodeCbor(hexToBytes("81".repeat(10) + "00")).ok);
});

test("decoded byte strings are copies, not views into the caller's buffer", () => {
  const input = hexToBytes("43010203");
  const value = decodeHex(bytesToHex(input));
  input[1] = 0xff;
  assert.deepEqual(value, hexToBytes("010203"));
});

test("the encoder refuses values it could not round-trip", () => {
  assert.throws(() => encodeCbor(1.5), RangeError);
  assert.throws(() => encodeCbor(2 ** 60), RangeError);
});
