// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// ChallengeStore in process memory.
//
// Enough for one process: a challenge lives for minutes, and losing the
// outstanding ones on a restart costs a person one retry. Several processes
// behind a load balancer need a shared store behind the same port instead.

import { CardafinError } from "../../core/errors.ts";
import type { Challenge, ChallengeStore } from "../../ports/challenges.ts";

export class MemoryChallengeStore implements ChallengeStore {
  readonly #challenges = new Map<string, Challenge>();

  async issue(challenge: Challenge): Promise<void> {
    if (this.#challenges.has(challenge.nonce)) {
      throw new CardafinError("INVALID_REQUEST", "a challenge with this nonce already exists");
    }
    this.#challenges.set(challenge.nonce, { ...challenge });
  }

  async consume(nonce: string): Promise<Challenge | undefined> {
    // Read and delete with no await between them: two verifications of the
    // same signature cannot both get the challenge back.
    const found = this.#challenges.get(nonce);
    this.#challenges.delete(nonce);
    return found;
  }

  async sweep(now: number): Promise<number> {
    let removed = 0;
    for (const [nonce, challenge] of this.#challenges) {
      if (challenge.expiresAt <= now) {
        this.#challenges.delete(nonce);
        removed += 1;
      }
    }
    return removed;
  }

  /** Outstanding challenges. For tests and the console, not for logic. */
  get size(): number {
    return this.#challenges.size;
  }
}
