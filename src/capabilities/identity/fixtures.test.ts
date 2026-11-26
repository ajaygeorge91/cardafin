// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The verifier against a signature it did not make: one login signed by
// Emurgo's cardano-message-signing, the library browser wallets use. This is
// the offline half of interop/cip8.interop.mjs — it needs no node_modules.

import test from "node:test";
import assert from "node:assert/strict";

import type { Network } from "../../core/network.ts";
import { EMURGO_REFERENCE_LOGIN as REF } from "./fixtures.ts";
import { MemoryChallengeStore } from "./memory.ts";
import { composeMessage } from "./message.ts";
import { CoseIdentityVerifier } from "./verifier.ts";

async function verifyReference(opts: { network?: Network; domain?: string; now?: number } = {}) {
  const store = new MemoryChallengeStore();
  await store.issue(REF.challenge);
  return new CoseIdentityVerifier({ store }).verify({
    signature: REF.signature,
    expectedDomain: opts.domain ?? REF.challenge.domain,
    network: opts.network ?? REF.challenge.network,
    now: opts.now ?? REF.challenge.issuedAt + 60_000,
  });
}

test("a login signed by Emurgo's library verifies, as the address it was signed for", async () => {
  const result = await verifyReference();
  assert.ok(result.ok, result.ok ? "" : `${result.error.code}: ${result.error.message}`);
  assert.equal(result.value.rewardAddress, REF.expectedRewardAddress);
  assert.equal(result.value.publicKeyHex, REF.publicKeyHex);
  assert.equal(result.value.purpose, "login");
});

test("the reference signature's message is exactly today's composeMessage", () => {
  // If this fails, the challenge text changed: rerun
  // `node --experimental-strip-types interop/make-reference-vector.mjs`.
  const payloadHex = Buffer.from(composeMessage(REF.challenge), "utf8").toString("hex");
  assert.ok(REF.signature.signature.includes(payloadHex));
});

test("the same real-wallet bytes are refused on the wrong network, domain, or time", async () => {
  assert.equal((await verifyReference({ network: "Preprod" })).ok, false);
  assert.equal((await verifyReference({ network: "Mainnet" })).ok, false);
  const domain = await verifyReference({ domain: "other.example.com" });
  assert.equal(domain.ok ? "" : domain.error.code, "WRONG_DOMAIN");
  const late = await verifyReference({ now: REF.challenge.expiresAt });
  assert.equal(late.ok ? "" : late.error.code, "CHALLENGE_EXPIRED");
});

test("one flipped bit in any signed part of the real-wallet signature is refused", async () => {
  const hex = REF.signature.signature;
  // The unprotected header — here `{ "hashed": false }`, bytes 45..53 — is
  // not covered by a COSE signature, by design (RFC 9052 §3). Renaming its
  // key changes nothing that was signed, so it is skipped; the one value in
  // it that matters, `hashed: true`, is refused by its own test.
  const unprotected = hex.indexOf("a166686173686564f4") / 2;
  assert.equal(unprotected, 45);
  const store = new MemoryChallengeStore();
  const verifier = new CoseIdentityVerifier({ store });
  // Every third byte, so header, address, payload and signature are all hit.
  for (let i = 0; i < hex.length; i += 6) {
    if (i / 2 >= unprotected && i / 2 < unprotected + 9) {
      continue;
    }
    const flipped = (Number.parseInt(hex.slice(i, i + 2), 16) ^ 0x01).toString(16).padStart(2, "0");
    await store.issue({ ...REF.challenge }).catch(() => {});
    const result = await verifier.verify({
      signature: { ...REF.signature, signature: hex.slice(0, i) + flipped + hex.slice(i + 2) },
      expectedDomain: REF.challenge.domain,
      network: REF.challenge.network,
      now: REF.challenge.issuedAt + 60_000,
    });
    assert.equal(result.ok, false, `byte ${i / 2}`);
  }
});
