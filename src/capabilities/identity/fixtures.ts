// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A login signed by Emurgo's cardano-message-signing (via
// @lucid-evolution/sign_data 0.2.2), the library browser wallets use.
// Written by interop/make-reference-vector.mjs; do not edit by hand.
//
// The private key that made it was generated for this one signature and
// discarded, so the stake address below is a testnet address nobody can
// sign for again and that has never held anything. Only public material is here.

import type { Challenge } from "../../ports/challenges.ts";
import type { DataSignature } from "../../ports/identity.ts";

export type ReferenceLogin = {
  challenge: Challenge;
  signature: DataSignature;
  publicKeyHex: string;
  expectedRewardAddress: string;
};

export const EMURGO_REFERENCE_LOGIN: ReferenceLogin = {
  challenge: {
    nonce: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    domain: "cardafin.example.com",
    network: "Preview",
    purpose: "login",
    issuedAt: 1795176000000,
    expiresAt: 1795176300000
  },
  signature: {
    signature: "84582aa201276761646472657373581de0c0b0f4dd0f32867edabba608d994b58a0005044dcbda77d9a593dba7a166686173686564f459017b636172646166696e2e6578616d706c652e636f6d2077616e747320796f7520746f207369676e20696e207769746820796f75722043617264616e6f2077616c6c65742e0a0a5369676e696e672070726f76657320796f7520686f6c6420746869732077616c6c65742773206b65792e204974206973206e6f742061207472616e73616374696f6e3a206974206d6f766573206e6f2066756e647320616e6420636f737473206e6f206665652e0a0a446f6d61696e3a20636172646166696e2e6578616d706c652e636f6d0a4e6574776f726b3a20507265766965770a507572706f73653a206c6f67696e0a4e6f6e63653a20303132333435363738396162636465663031323334353637383961626364656630313233343536373839616263646566303132333435363738396162636465660a4973737565642041743a20323032362d31312d32305431323a30303a30302e3030305a0a457870697265732041743a20323032362d31312d32305431323a30353a30302e3030305a58409ef889b86af9ea175b53d1319d420d33795a064711c9d45b4300c283e177e21d2c103f4a77f7fe8e59c7d76dea39688995a05d24e5a097639265f01dc727d601",
    key: "a4010103272006215820f7c9e89da352d13eb313bed763876442569d08d9c53cd891ff90c0b77738166c"
  },
  publicKeyHex: "f7c9e89da352d13eb313bed763876442569d08d9c53cd891ff90c0b77738166c",
  expectedRewardAddress: "stake_test1urqtpaxapuegvlk6hwnq3kv5kk9qqpgyfh9a5a7e5kfahfcju6anx"
};
