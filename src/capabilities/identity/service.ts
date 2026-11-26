// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The identity use-cases: issue a challenge, verify its signature.
// Everything with state or time comes in through a port.

import { randomBytes } from "node:crypto";

import { bytesToHex } from "../../core/assets.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import type { Challenge, ChallengeStore } from "../../ports/challenges.ts";
import type { Clock } from "../../ports/clock.ts";
import type { IdentityVerifier, VerifiedIdentity } from "../../ports/identity.ts";
import type { ChallengeRequest, VerifyBody } from "./requests.ts";
import { fail } from "../../core/errors.ts";
import { CHALLENGE_TTL_MS, composeMessage } from "./message.ts";
import { CoseIdentityVerifier } from "./verifier.ts";

/** A challenge plus the exact text the wallet is to sign. */
export type IssuedChallenge = Challenge & { message: string };

export type IdentityServiceDeps = {
  store: ChallengeStore;
  clock: Clock;
  network: Network;
  /** Source of the 32 nonce bytes. Injected so tests can pin a nonce. */
  random?: (bytes: number) => Uint8Array;
  ttlMs?: number;
  verifier?: IdentityVerifier;
};

export class IdentityService {
  readonly #store: ChallengeStore;
  readonly #clock: Clock;
  readonly #network: Network;
  readonly #random: (bytes: number) => Uint8Array;
  readonly #ttlMs: number;
  readonly #verifier: IdentityVerifier;

  constructor(deps: IdentityServiceDeps) {
    this.#store = deps.store;
    this.#clock = deps.clock;
    this.#network = deps.network;
    this.#random = deps.random ?? ((n) => new Uint8Array(randomBytes(n)));
    this.#ttlMs = deps.ttlMs ?? CHALLENGE_TTL_MS;
    this.#verifier = deps.verifier ?? new CoseIdentityVerifier({ store: deps.store });
  }

  async issue(req: ChallengeRequest): Promise<IssuedChallenge> {
    const now = this.#clock.now();
    // Expired challenges are dropped on the way in, so the store stays the
    // size of the logins actually in flight.
    await this.#store.sweep(now);
    const challenge: Challenge = {
      nonce: bytesToHex(this.#random(32)),
      domain: req.domain,
      network: this.#network,
      purpose: req.purpose,
      issuedAt: now,
      expiresAt: now + this.#ttlMs,
    };
    await this.#store.issue(challenge);
    return { ...challenge, message: composeMessage(challenge) };
  }

  async verify(body: VerifyBody): Promise<Result<VerifiedIdentity>> {
    const result = await this.#verifier.verify({
      signature: body.signature,
      expectedDomain: body.domain,
      network: this.#network,
      now: this.#clock.now(),
    });
    if (result.ok && result.value.nonce !== body.nonce) {
      return fail("INVALID_REQUEST", "the nonce sent does not match the challenge that was signed", {
        field: "nonce",
      });
    }
    return result;
  }
}
