// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Account public keys as people paste them.

import test from "node:test";
import assert from "node:assert/strict";

import { accountKeyBech32, accountKeyFingerprint, parseAccountKey } from "./account-key.ts";
import { decodeBech32, encodeBech32 } from "./address.ts";
import { bip32PublicKeyHex } from "./bip32.ts";

// Alice's accounts 0 and 1 (public keys of throwaway test wallets).
const HEX = "39eb0e8c95dbbde25069dc6cd51918cd088e5d99d5de81ad1c9d36f1bfebc2e56b8f3a40c932063e8662b777eb2807b323000cc6377c1bc10baf6cc1af5a125a";
const HEX_1 = "eeb0942abc852bc3f345fa09835d98dec582fa3062705a56022f57c763d3f5ccc43db79d39cfc6e29d08f2ce4237b52b3eea83e33ad8f4391a32a46392047a54";

test("acct_xvk1…, xpub1… and 128 hex are the same key", () => {
  const fromHex = parseAccountKey(HEX);
  assert.ok(fromHex.ok);
  const bech32 = accountKeyBech32(fromHex.value.key);
  assert.match(bech32, /^acct_xvk1[02-9ac-hj-np-z]+$/);
  const decoded = decodeBech32(bech32);
  assert.ok(decoded.ok);
  assert.equal(Buffer.from(decoded.value.data).toString("hex"), HEX);
  const xpub = encodeBech32("xpub", decoded.value.data);
  assert.ok(xpub.ok);
  for (const text of [bech32, `  ${bech32.toUpperCase()}\n`, xpub.value, HEX.toUpperCase()]) {
    const r = parseAccountKey(text);
    assert.ok(r.ok, text);
    assert.equal(bip32PublicKeyHex(r.value.key), HEX);
  }
  const formatOf = (text: string) => {
    const r = parseAccountKey(text);
    return r.ok ? r.value.format : r.error.message;
  };
  assert.deepEqual([formatOf(bech32), formatOf(xpub.value), formatOf(HEX)], ["acct_xvk", "xpub", "hex"]);
});

test("a fingerprint is twelve hex in threes of four, the same for the same key, different for another", () => {
  const a = parseAccountKey(HEX);
  const b = parseAccountKey(HEX_1);
  assert.ok(a.ok && b.ok);
  assert.match(accountKeyFingerprint(a.value.key), /^[0-9a-f]{4}·[0-9a-f]{4}·[0-9a-f]{4}$/);
  const again = parseAccountKey(accountKeyBech32(a.value.key));
  assert.ok(again.ok);
  assert.equal(accountKeyFingerprint(again.value.key), accountKeyFingerprint(a.value.key));
  assert.notEqual(accountKeyFingerprint(a.value.key), accountKeyFingerprint(b.value.key));
});

test("a key without its chain code cannot derive addresses, and says so", () => {
  const vk = encodeBech32("acct_vk", Uint8Array.from(Buffer.from(HEX.slice(0, 64), "hex")));
  assert.ok(vk.ok);
  const r = parseAccountKey(vk.value);
  assert.equal(r.ok ? "" : (r.error.details as { reason: string }).reason, "no-chain-code");
});

test("a recovery phrase or a private key is refused before anything reads it", () => {
  for (const [text, reason] of [
    ["legal winner thank year wave sausage worth useful legal winner thank yellow", "phrase"],
    ["root_xsk1hqzfzrgskgnpwskxxrv5khs7ess82ecy8za9l5ef7e0afd2849p3zryje8chk39nxtva0sww5me3pzkej4rvd5cae3q3v8eu7556n6pdrp4fdu8nsglynpmcppxxvfdyzdz5gfq3fefjepxhvqspmuyvmvqg8983", "private"],
    ["acct_xsk1" + "q".repeat(160), "private"],
  ] as const) {
    const r = parseAccountKey(text);
    assert.equal(r.ok ? "" : (r.error.details as { reason: string }).reason, reason, text.slice(0, 20));
    assert.doesNotMatch(r.ok ? "" : r.error.message, /legal|hqzfz/, "the message never echoes what was pasted");
  }
});
