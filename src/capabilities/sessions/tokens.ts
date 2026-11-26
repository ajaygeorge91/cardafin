// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Random things and their hashes. A session token is shown to its holder
// once (in a cookie, or to an app) and stored only as a SHA-256 hash, so a
// copy of the database holds no usable session.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

import { SESSION_TOKEN_PREFIX } from "../types.ts";

export function newSessionToken(): string {
  return `${SESSION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** A session's id is the hash of its token. */
export function sessionIdOf(token: string): string {
  return sha256Hex(`session:${token}`);
}

export function newAccountId(): string {
  return `acct_${randomBytes(12).toString("base64url")}`;
}

export function newCodeId(): string {
  return `code_${randomBytes(12).toString("base64url")}`;
}

/** Six digits, uniformly random, leading zeros kept. */
export function newEmailCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** The code's id salts its hash, so equal codes do not hash equal. */
export function hashEmailCode(codeId: string, code: string): string {
  return sha256Hex(`email-code:${codeId}:${code}`);
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A random, URL-safe one-off: tickets, OAuth state, PKCE verifiers, binding cookies. */
export function newOpaque(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** PKCE S256: base64url(SHA-256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}
