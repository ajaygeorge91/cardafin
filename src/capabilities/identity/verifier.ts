// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// IdentityVerifier: a CIP-30 DataSignature in, a VerifiedIdentity or a
// specific error out. Implements `ports/identity.ts`.
//
// Order matters, and is deliberate:
//   1. everything that needs no state — decode, signature, key ↔ address —
//      so garbage never touches the challenge store;
//   2. consume the nonce, in one step, so a replay finds nothing;
//   3. judge the challenge: network, domain, expiry, and finally the signed
//      message against a fresh `composeMessage` of it, byte for byte.
// A signature that fails in step 3 has still used its nonce up. That is the
// point: one challenge, one attempt.

import { bytesToHex } from "../../core/assets.ts";
import { encodeRewardAddress } from "../../core/address.ts";
import { blake2b224 } from "../../core/blake2b.ts";
import { fail } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { ChallengeStore } from "../../ports/challenges.ts";
import type { IdentityVerifier, VerifiedIdentity, VerifyRequest } from "../../ports/identity.ts";
import { decodeDataSignature } from "./cose.ts";
import { verifyEd25519 } from "./ed25519.ts";
import { composeMessage, readNonce } from "./message.ts";

/** Header byte of a reward address whose stake credential is a key hash (CIP-19 type 14). */
const REWARD_KEY_HEADER = 0xe0;
/** Type 15: a script stake credential. No key can sign for it. */
const REWARD_SCRIPT_HEADER = 0xf0;

function refuse(reason: string, details: Record<string, unknown> = {}): Result<never> {
  return fail("INVALID_SIGNATURE", reason, { reason, ...details });
}

/** The reward address the signing key owns, or why it owns none. */
function rewardAddressFor(address: Uint8Array, publicKey: Uint8Array, network: Network): Result<string> {
  const header = address[0] ?? 0;
  const type = header & 0xf0;
  if (type === REWARD_SCRIPT_HEADER) {
    return refuse("the signing address is a script stake address, which no key can sign for");
  }
  if (type !== REWARD_KEY_HEADER || address.length !== 29) {
    return refuse(
      "the wallet signed with an address that is not a stake (reward) address; login binds to the stake key",
      { addressHeader: header },
    );
  }
  const addressNetwork = header & 0x0f;
  if (addressNetwork !== networkId(network)) {
    return fail(
      "WRONG_NETWORK",
      `the wallet signed with a ${addressNetwork === 1 ? "Mainnet" : "testnet"} address, but this service is on ${network}`,
      { addressNetworkId: addressNetwork, network },
    );
  }
  const credential = bytesToHex(address.subarray(1));
  if (bytesToHex(blake2b224(publicKey)) !== credential) {
    return refuse("the signing key does not belong to the address in the signature");
  }
  const bech32 = encodeRewardAddress(addressNetwork === 1 ? 1 : 0, credential);
  return bech32.ok ? bech32 : refuse("the signing address could not be encoded");
}

export class CoseIdentityVerifier implements IdentityVerifier {
  readonly #store: ChallengeStore;

  constructor(deps: { store: ChallengeStore }) {
    this.#store = deps.store;
  }

  async verify(req: VerifyRequest): Promise<Result<VerifiedIdentity>> {
    const decoded = decodeDataSignature(req.signature);
    if (!decoded.ok) {
      return decoded;
    }
    const sig = decoded.value;

    if (!verifyEd25519(sig.publicKey, sig.signedBytes, sig.signature)) {
      return refuse("the signature does not match the signed message and key");
    }

    const rewardAddress = rewardAddressFor(sig.address, sig.publicKey, req.network);
    if (!rewardAddress.ok) {
      return rewardAddress;
    }

    let message: string;
    try {
      message = new TextDecoder("utf-8", { fatal: true }).decode(sig.payload);
    } catch {
      return refuse("the signed message is not text, so it is not a cardafin challenge");
    }
    const nonce = readNonce(message);
    if (nonce === undefined) {
      return refuse("the signed message is not a cardafin challenge (it carries no single nonce)");
    }

    const challenge = await this.#store.consume(nonce);
    if (challenge === undefined) {
      return fail(
        "UNKNOWN_CHALLENGE",
        "this challenge is unknown or has already been used; request a new one and sign again",
        { nonce },
      );
    }

    if (challenge.network !== req.network) {
      return fail(
        "WRONG_NETWORK",
        `this challenge was issued for ${challenge.network}, but it was presented on ${req.network}`,
        { challengeNetwork: challenge.network, network: req.network },
      );
    }
    if (challenge.domain !== req.expectedDomain) {
      return fail(
        "WRONG_DOMAIN",
        `this challenge was issued for ${challenge.domain}, not ${req.expectedDomain}`,
        { challengeDomain: challenge.domain, expectedDomain: req.expectedDomain },
      );
    }
    if (req.now >= challenge.expiresAt) {
      return fail("CHALLENGE_EXPIRED", "this challenge has expired; request a new one and sign again", {
        expiresAt: challenge.expiresAt,
      });
    }
    if (message !== composeMessage(challenge)) {
      return refuse("the signed message is not the message this challenge issued");
    }

    return ok({
      rewardAddress: rewardAddress.value,
      publicKeyHex: bytesToHex(sig.publicKey),
      network: req.network,
      nonce,
      purpose: challenge.purpose,
      verifiedAt: req.now,
    });
  }
}
