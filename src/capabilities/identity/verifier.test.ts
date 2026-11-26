// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Login, end to end inside the module: issue → sign → verify, and every way
// it must fail. Each negative case starts from a well-formed signature with
// exactly one thing wrong, so a failure here names one check.

import test from "node:test";
import assert from "node:assert/strict";

import { bytesToHex, hexToBytes } from "../../core/assets.ts";
import { encodeRewardAddress, parseAddress } from "../../core/address.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import type { Clock } from "../../ports/clock.ts";
import type { VerifiedIdentity } from "../../ports/identity.ts";
import { MemoryChallengeStore } from "./memory.ts";
import { CHALLENGE_TTL_MS } from "./message.ts";
import type { IssuedChallenge } from "./service.ts";
import { IdentityService } from "./service.ts";
import type { SignOptions, TestSigner } from "./testkit.ts";
import { createTestSigner } from "./testkit.ts";

const DOMAIN = "cardafin.example.com";
const T0 = Date.parse("2026-11-20T12:00:00Z");

function fixedClock(start = T0): Clock & { advance(ms: number): void } {
  let now = start;
  return { now: () => now, advance: (ms) => { now += ms; } };
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
const netIdOf = (n: Network): 0 | 1 => (n === "Mainnet" ? 1 : 0);

function setup(network: Network = "Preview", store = new MemoryChallengeStore(), clock = fixedClock()) {
  const service = new IdentityService({ store, clock, network });
  return { service, store, clock, network };
}

async function signIn(
  service: IdentityService,
  signer: TestSigner,
  network: Network,
  options: SignOptions = {},
  domain = DOMAIN,
): Promise<{ challenge: IssuedChallenge; result: Result<VerifiedIdentity> }> {
  const challenge = await service.issue({ domain, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), netIdOf(network), options);
  const result = await service.verify({ nonce: challenge.nonce, domain, signature });
  return { challenge, result };
}

function errCode(result: Result<unknown>): string {
  assert.equal(result.ok, false, "expected a refusal");
  return result.ok ? "" : result.error.code;
}

test("a good signature logs in as the wallet's stake address", async () => {
  const { service, store } = setup();
  const signer = createTestSigner();
  const { challenge, result } = await signIn(service, signer, "Preview");

  assert.ok(result.ok, result.ok ? "" : result.error.message);
  const identity = result.value;
  const expected = encodeRewardAddress(0, bytesToHex(signer.keyHash));
  assert.ok(expected.ok);
  assert.equal(identity.rewardAddress, expected.value);
  assert.ok(identity.rewardAddress.startsWith("stake_test1"));
  assert.equal(parseAddress(identity.rewardAddress).ok, true);
  assert.equal(identity.publicKeyHex, bytesToHex(signer.publicKey));
  assert.equal(identity.network, "Preview");
  assert.equal(identity.nonce, challenge.nonce);
  assert.equal(identity.purpose, "login");
  assert.equal(identity.verifiedAt, T0);
  assert.equal(store.size, 0, "the nonce is gone once used");
});

test("the challenge names its domain, network, purpose and nonce, in readable text", async () => {
  const { service } = setup("Preprod");
  const challenge = await service.issue({ domain: DOMAIN, purpose: "link" });
  assert.match(challenge.nonce, /^[0-9a-f]{64}$/);
  assert.equal(challenge.expiresAt - challenge.issuedAt, CHALLENGE_TTL_MS);
  assert.match(challenge.message, /^cardafin\.example\.com wants you to link your Cardano wallet/);
  for (const line of [
    `Domain: ${DOMAIN}`,
    "Network: Preprod",
    "Purpose: link",
    `Nonce: ${challenge.nonce}`,
    "Issued At: 2026-11-20T12:00:00.000Z",
    "Expires At: 2026-11-20T12:05:00.000Z",
  ]) {
    assert.ok(challenge.message.split("\n").includes(line), `missing line "${line}"`);
  }
  assert.match(challenge.message, /moves no funds/);
});

test("two challenges never share a nonce", async () => {
  const { service } = setup();
  const nonces = new Set<string>();
  for (let i = 0; i < 50; i++) {
    nonces.add((await service.issue({ domain: DOMAIN, purpose: "login" })).nonce);
  }
  assert.equal(nonces.size, 50);
});

test("replay: the same signature presented twice succeeds once", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  const body = { nonce: challenge.nonce, domain: DOMAIN, signature };

  assert.ok((await service.verify(body)).ok);
  assert.equal(errCode(await service.verify(body)), "UNKNOWN_CHALLENGE");
});

test("replay: two concurrent verifications of one signature cannot both succeed", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  const body = { nonce: challenge.nonce, domain: DOMAIN, signature };

  const results = await Promise.all([service.verify(body), service.verify(body), service.verify(body)]);
  assert.equal(results.filter((r) => r.ok).length, 1);
});

test("cross-network replay: a Preprod signature does not verify on Mainnet", async () => {
  // One store shared by both services: the worst case, where the nonce IS
  // found. The network in the challenge is what stops it.
  const store = new MemoryChallengeStore();
  const preprod = setup("Preprod", store).service;
  const mainnet = setup("Mainnet", store).service;
  const signer = createTestSigner();

  const challenge = await preprod.issue({ domain: DOMAIN, purpose: "login" });
  // Signed with a Mainnet stake address, so the address check passes and
  // only the challenge's network is left to catch it.
  const signature = signer.signData(utf8(challenge.message), 1);
  const result = await mainnet.verify({ nonce: challenge.nonce, domain: DOMAIN, signature });
  assert.equal(errCode(result), "WRONG_NETWORK");
  assert.match(result.ok ? "" : result.error.message, /issued for Preprod, but it was presented on Mainnet/);
});

test("cross-network replay between two testnets: Preprod → Preview is refused too", async () => {
  // Both testnets use network id 0, so the address cannot tell them apart;
  // only the challenge can.
  const store = new MemoryChallengeStore();
  const preprod = setup("Preprod", store).service;
  const preview = setup("Preview", store).service;
  const signer = createTestSigner();

  const challenge = await preprod.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  assert.equal(errCode(await preview.verify({ nonce: challenge.nonce, domain: DOMAIN, signature })), "WRONG_NETWORK");
});

test("a testnet stake address is refused on Mainnet before the nonce is touched", async () => {
  const { service, store } = setup("Mainnet");
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  assert.equal(errCode(await service.verify({ nonce: challenge.nonce, domain: DOMAIN, signature })), "WRONG_NETWORK");
  assert.equal(store.size, 1, "a stateless refusal leaves the challenge for a proper attempt");
});

test("wrong domain: a challenge issued for one site does not log in to another", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: "evil.example.net", purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  assert.equal(errCode(await service.verify({ nonce: challenge.nonce, domain: DOMAIN, signature })), "WRONG_DOMAIN");
});

test("expired: a signature that arrives after the deadline is refused, and uses the nonce up", async () => {
  const { service, clock, store } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  clock.advance(CHALLENGE_TTL_MS);
  const body = { nonce: challenge.nonce, domain: DOMAIN, signature };
  assert.equal(errCode(await service.verify(body)), "CHALLENGE_EXPIRED");
  assert.equal(store.size, 0);
  assert.equal(errCode(await service.verify(body)), "UNKNOWN_CHALLENGE");
});

test("one millisecond before the deadline still logs in", async () => {
  const { service, clock } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  clock.advance(CHALLENGE_TTL_MS - 1);
  assert.ok((await service.verify({ nonce: challenge.nonce, domain: DOMAIN, signature })).ok);
});

test("issuing sweeps expired challenges, so the store does not grow without bound", async () => {
  const { service, clock, store } = setup();
  for (let i = 0; i < 5; i++) {
    await service.issue({ domain: DOMAIN, purpose: "login" });
  }
  clock.advance(CHALLENGE_TTL_MS);
  await service.issue({ domain: DOMAIN, purpose: "login" });
  assert.equal(store.size, 1);
});

test("unknown nonce: a well-signed message for a challenge never issued", async () => {
  const { service } = setup();
  const other = setup().service; // a different store
  const signer = createTestSigner();
  const challenge = await other.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  assert.equal(errCode(await service.verify({ nonce: challenge.nonce, domain: DOMAIN, signature })), "UNKNOWN_CHALLENGE");
});

test("tampered payload: changing the signed message breaks the signature", async () => {
  const { service, store } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  // Flip one character of the message inside the COSE_Sign1 ("wants" → "wantz").
  const tampered = signature.signature.replace(bytesToHex(utf8("wants")), bytesToHex(utf8("wantz")));
  assert.notEqual(tampered, signature.signature);
  const result = await service.verify({ nonce: challenge.nonce, domain: DOMAIN, signature: { ...signature, signature: tampered } });
  assert.equal(errCode(result), "INVALID_SIGNATURE");
  assert.match(result.ok ? "" : result.error.message, /does not match/);
  assert.equal(store.size, 1, "garbage never consumes a nonce");
});

test("a validly signed message that differs from the challenge is refused", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  // Same nonce line, different everything else — signed for real.
  const forged = `Please sign.\nNonce: ${challenge.nonce}`;
  const signature = signer.signData(utf8(forged), 0);
  const result = await service.verify({ nonce: challenge.nonce, domain: DOMAIN, signature });
  assert.equal(errCode(result), "INVALID_SIGNATURE");
  assert.match(result.ok ? "" : result.error.message, /not the message this challenge issued/);
});

test("wrong address in the header: another wallet's stake address", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const victim = createTestSigner();
  const { result } = await signIn(service, signer, "Preview", { address: victim.rewardAddress(0) });
  assert.equal(errCode(result), "INVALID_SIGNATURE");
  assert.match(result.ok ? "" : result.error.message, /does not belong to the address/);
});

test("a payment address in the header is a failure, not a fallback", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const { result } = await signIn(service, signer, "Preview", { address: signer.paymentAddress(0) });
  assert.equal(errCode(result), "INVALID_SIGNATURE");
  assert.match(result.ok ? "" : result.error.message, /not a stake \(reward\) address/);
});

test("a script stake address cannot be signed for", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const script = signer.rewardAddress(0);
  script[0] = 0xf0;
  const { result } = await signIn(service, signer, "Preview", { address: script });
  assert.match(result.ok ? "" : result.error.message, /script stake address/);
});

test("a COSE_Key on the wrong curve is refused", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  for (const crv of [4 /* X25519 */, 1 /* P-256 */, 7 /* Ed448 */]) {
    const { result } = await signIn(service, signer, "Preview", { crv });
    assert.match(result.ok ? "" : result.error.message, /curve is not Ed25519/, `crv ${crv}`);
  }
  const { result } = await signIn(service, signer, "Preview", { kty: 2 });
  assert.match(result.ok ? "" : result.error.message, /not an OKP key/);
});

test("an algorithm other than EdDSA is refused", async () => {
  const { service } = setup();
  const { result } = await signIn(service, createTestSigner(), "Preview", { alg: -7 });
  assert.match(result.ok ? "" : result.error.message, /algorithm is not EdDSA/);
});

test("a hashed payload is refused: CIP-30 signs the message itself", async () => {
  const { service } = setup();
  const { result } = await signIn(service, createTestSigner(), "Preview", { hashed: true });
  assert.match(result.ok ? "" : result.error.message, /payload was hashed/);
});

test("a detached payload is refused", async () => {
  const { service } = setup();
  const { result } = await signIn(service, createTestSigner(), "Preview", { detached: true });
  assert.match(result.ok ? "" : result.error.message, /detached/);
});

test("tag 18 around the COSE_Sign1, and no `hashed` header at all, are both fine", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  assert.ok((await signIn(service, signer, "Preview", { tagged: true })).result.ok);
  assert.ok((await signIn(service, signer, "Preview", { omitHashedHeader: true })).result.ok);
});

test("malformed CBOR is an error, not a throw", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const good = signer.signData(utf8(challenge.message), 0);
  const cases = [
    { signature: "ff", key: good.key },
    { signature: good.signature.slice(0, -2), key: good.key },
    { signature: `${good.signature}00`, key: good.key },
    { signature: good.signature, key: "a0" },
    { signature: "8400", key: good.key },
    { signature: "zz", key: good.key },
  ];
  for (const signature of cases) {
    const result = await service.verify({ nonce: challenge.nonce, domain: DOMAIN, signature });
    assert.equal(errCode(result), "INVALID_SIGNATURE", JSON.stringify(signature).slice(0, 60));
  }
});

test("random bytes never throw out of verify", async () => {
  const { service } = setup();
  for (let i = 0; i < 200; i++) {
    const length = 1 + Math.floor(Math.random() * 120);
    const random = Array.from({ length }, () => Math.floor(Math.random() * 256));
    const hex = bytesToHex(Uint8Array.from(random));
    const result = await service.verify({ nonce: "0".repeat(64), domain: DOMAIN, signature: { signature: hex, key: hex } });
    assert.equal(result.ok, false);
  }
});

test("the nonce in the request must be the one that was signed", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const challenge = await service.issue({ domain: DOMAIN, purpose: "login" });
  const signature = signer.signData(utf8(challenge.message), 0);
  const result = await service.verify({ nonce: "f".repeat(64), domain: DOMAIN, signature });
  assert.equal(errCode(result), "INVALID_REQUEST");
});

test("the message is what was signed: a non-UTF-8 payload is refused", async () => {
  const { service } = setup();
  const signer = createTestSigner();
  const signature = signer.signData(hexToBytes("c328"), 0);
  const result = await service.verify({ nonce: "0".repeat(64), domain: DOMAIN, signature });
  assert.match(result.ok ? "" : result.error.message, /not text/);
});
