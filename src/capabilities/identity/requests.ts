// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Request parsing for the two identity routes. Pure, and closed: an unknown
// field is an error, not something to ignore, so a client typo
// ("nounce") fails loudly instead of logging in without the check it meant.

import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import { fail } from "../../core/errors.ts";
import type { ChallengePurpose } from "../../ports/challenges.ts";
import { CHALLENGE_PURPOSES } from "../../ports/challenges.ts";
import type { DataSignature } from "../../ports/identity.ts";
import { isValidDomain } from "./message.ts";

export type ChallengeRequest = { domain: string; purpose: ChallengePurpose };

export type VerifyBody = { nonce: string; domain: string; signature: DataSignature };

/** A DataSignature is two small CBOR blobs; anything near this is not one. */
const MAX_SIGNATURE_HEX = 8192;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function closed(body: Record<string, unknown>, allowed: readonly string[]): Result<true> {
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  return unknown.length === 0
    ? ok(true)
    : fail("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
}

function parseDomain(value: unknown): Result<string> {
  if (typeof value !== "string" || !isValidDomain(value)) {
    return fail(
      "INVALID_REQUEST",
      "domain must be the host the person sees in their address bar, e.g. \"cardafin.example.com\" or \"localhost:8787\"",
      { field: "domain" },
    );
  }
  return ok(value);
}

function isHexBlob(v: unknown): v is string {
  return (
    typeof v === "string" &&
    v.length > 0 &&
    v.length <= MAX_SIGNATURE_HEX &&
    v.length % 2 === 0 &&
    /^[0-9a-fA-F]+$/.test(v)
  );
}

export function parseChallengeRequest(body: unknown): Result<ChallengeRequest> {
  if (!isRecord(body)) {
    return fail("INVALID_REQUEST", "body must be a JSON object");
  }
  const shape = closed(body, ["domain", "purpose"]);
  if (!shape.ok) {
    return shape;
  }
  const domain = parseDomain(body["domain"]);
  if (!domain.ok) {
    return domain;
  }
  const purpose = body["purpose"] ?? "login";
  if (!CHALLENGE_PURPOSES.includes(purpose as ChallengePurpose)) {
    return fail("INVALID_REQUEST", `purpose must be one of ${CHALLENGE_PURPOSES.join(", ")}`, {
      field: "purpose",
    });
  }
  return ok({ domain: domain.value, purpose: purpose as ChallengePurpose });
}

export function parseVerifyRequest(body: unknown): Result<VerifyBody> {
  if (!isRecord(body)) {
    return fail("INVALID_REQUEST", "body must be a JSON object");
  }
  const shape = closed(body, ["nonce", "domain", "signature"]);
  if (!shape.ok) {
    return shape;
  }
  const nonce = body["nonce"];
  if (typeof nonce !== "string" || !/^[0-9a-f]{64}$/.test(nonce)) {
    return fail("INVALID_REQUEST", "nonce must be the 64-hex nonce the challenge carried", {
      field: "nonce",
    });
  }
  const domain = parseDomain(body["domain"]);
  if (!domain.ok) {
    return domain;
  }
  const signature = body["signature"];
  if (!isRecord(signature)) {
    return fail(
      "INVALID_REQUEST",
      "signature must be the CIP-30 DataSignature { signature, key } exactly as the wallet returned it",
      { field: "signature" },
    );
  }
  const inner = closed(signature, ["signature", "key"]);
  if (!inner.ok) {
    return inner;
  }
  if (!isHexBlob(signature["signature"]) || !isHexBlob(signature["key"])) {
    return fail("INVALID_REQUEST", "signature.signature and signature.key must be hex CBOR", {
      field: "signature",
    });
  }
  return ok({
    nonce,
    domain: domain.value,
    signature: {
      signature: signature["signature"].toLowerCase(),
      key: signature["key"].toLowerCase(),
    },
  });
}
