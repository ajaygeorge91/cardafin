// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The text a person reads in their wallet before signing.
//
// Composed here, on the server, from the stored `Challenge` — and composed
// again, by this same function, to check what came back. The browser never
// builds it (see web/login.mjs), so there is exactly one implementation and
// nothing to drift.
//
// It names the domain, network, purpose and nonce, because those are what a
// signature is being bound to, and a person should be able to see that
// before they approve it.

import type { Challenge, ChallengePurpose } from "../../ports/challenges.ts";

/** How long a challenge may wait for its signature. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const HEADLINES: Record<ChallengePurpose, string> = {
  login: "wants you to sign in with your Cardano wallet.",
  link: "wants you to link your Cardano wallet to your account.",
  "proof-of-holding": "wants you to prove that you hold this Cardano wallet.",
};

export function composeMessage(challenge: Challenge): string {
  return [
    `${challenge.domain} ${HEADLINES[challenge.purpose]}`,
    "",
    "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.",
    "",
    `Domain: ${challenge.domain}`,
    `Network: ${challenge.network}`,
    `Purpose: ${challenge.purpose}`,
    `Nonce: ${challenge.nonce}`,
    `Issued At: ${new Date(challenge.issuedAt).toISOString()}`,
    `Expires At: ${new Date(challenge.expiresAt).toISOString()}`,
  ].join("\n");
}

const NONCE_LINE = /^Nonce: ([0-9a-f]{64})$/gm;

/**
 * The nonce a signed message answers, if it carries exactly one. Only a
 * lookup key: the whole message is compared byte-for-byte against
 * `composeMessage` of the stored challenge afterwards.
 */
export function readNonce(message: string): string | undefined {
  const found = [...message.matchAll(NONCE_LINE)];
  return found.length === 1 ? found[0]?.[1] : undefined;
}

// host, or host:port. Lowercase letters, digits, dots and hyphens — which
// also keeps a newline, and so a forged "Nonce:" line, out of the message.
const DOMAIN = /^(?=.{1,253}(:|$))[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/;

export function isValidDomain(domain: string): boolean {
  if (!DOMAIN.test(domain)) {
    return false;
  }
  const port = domain.split(":")[1];
  return port === undefined || (Number(port) >= 1 && Number(port) <= 65535);
}
