// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { assetFingerprint, unitFingerprint } from "./fingerprint.ts";

// The test vectors published with CIP-14.
test("CIP-14 fingerprints match the published vectors", () => {
  assert.equal(assetFingerprint("7eae28af2208be856f7a119668ae52a49b73725e326dc16579dcc373", ""), "asset1rjklcrnsdzqp65wjgrg55sy9723kw09mlgvlc3");
  assert.equal(assetFingerprint("7eae28af2208be856f7a119668ae52a49b73725e326dc16579dcc37e", ""), "asset1nl0puwxmhas8fawxp8nx4e2q3wekg969n2auw3");
  assert.equal(assetFingerprint("1e349c9bdea19fd6c147626a5260bc44b71635f398b67c59881df209", ""), "asset1uyuxku60yqe57nusqzjx38aan3f2wq6s93f6ea");
  assert.equal(assetFingerprint("7eae28af2208be856f7a119668ae52a49b73725e326dc16579dcc373", "504154415445"), "asset13n25uv0yaf5kus35fm2k86cqy60z58d9xmde92");
  assert.equal(unitFingerprint("7eae28af2208be856f7a119668ae52a49b73725e326dc16579dcc373504154415445"), "asset13n25uv0yaf5kus35fm2k86cqy60z58d9xmde92");
});
