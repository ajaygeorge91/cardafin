// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Request shapes for the sign-in routes. Closed: unknown fields are refused.
//
// The wallet request carries a CIP-30 DataSignature; its format is checked
// properly by the identity verifier behind ports/identity.ts. Here only
// enough to refuse obvious junk before it gets that far.

import { parseEmail } from "../../core/email.ts";
import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { DataSignature } from "../../ports/identity.ts";
import type { CredentialRef, SessionClient } from "../../ports/sessions.ts";

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function closed(body: Record<string, unknown>, allowed: readonly string[]): Result<true> {
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  return unknown.length === 0 ? ok(true) : fail("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
}

function object(body: unknown, allowed: readonly string[]): Result<Record<string, unknown>> {
  if (!record(body)) return fail("INVALID_REQUEST", "body must be a JSON object");
  const shape = closed(body, allowed);
  return shape.ok ? ok(body) : shape;
}

function parseClient(v: unknown): Result<SessionClient> {
  if (v === undefined || v === "web") return ok("web");
  if (v === "app") return ok("app");
  return fail("INVALID_REQUEST", 'client must be "web" or "app"', { field: "client" });
}

function parseLabel(v: unknown): Result<string | undefined> {
  if (v === undefined) return ok(undefined);
  if (typeof v !== "string" || v.length > 40 || !/^[\p{L}\p{N} ._()-]*$/u.test(v)) {
    return fail("INVALID_REQUEST", "label must be a short wallet name", { field: "label" });
  }
  return ok(v.trim() === "" ? undefined : v.trim());
}

const hex = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 8192 && /^([0-9a-fA-F]{2})+$/.test(v);

function parseProof(body: Record<string, unknown>): Result<{ nonce: string; domain: string; signature: DataSignature }> {
  const { nonce, domain, signature } = body;
  if (typeof nonce !== "string" || !/^[0-9a-f]{64}$/.test(nonce)) {
    return fail("INVALID_REQUEST", "nonce must be the challenge's 64-hex nonce", { field: "nonce" });
  }
  if (typeof domain !== "string" || domain.length === 0 || domain.length > 260) {
    return fail("INVALID_REQUEST", "domain must be the host the challenge was issued for", { field: "domain" });
  }
  if (!record(signature) || !closed(signature, ["signature", "key"]).ok || !hex(signature["signature"]) || !hex(signature["key"])) {
    return fail("INVALID_REQUEST", "signature must be the CIP-30 DataSignature { signature, key } as the wallet returned it", { field: "signature" });
  }
  return ok({ nonce, domain, signature: { signature: signature["signature"].toLowerCase(), key: signature["key"].toLowerCase() } });
}

export function parseEmailStart(body: unknown): Result<{ email: string }> {
  const b = object(body, ["email"]);
  if (!b.ok) return b;
  const email = parseEmail(b.value["email"]);
  return email.ok ? ok({ email: email.value }) : email;
}

export function parseEmailVerify(body: unknown): Result<{ email: string; code: string; client: SessionClient }> {
  const b = object(body, ["email", "code", "client"]);
  if (!b.ok) return b;
  const email = parseEmail(b.value["email"]);
  if (!email.ok) return email;
  const code = typeof b.value["code"] === "string" ? b.value["code"].replace(/[\s-]/g, "") : "";
  if (!/^\d{6}$/.test(code)) {
    return fail("INVALID_REQUEST", "the code is the 6 digits from the email", { field: "code" });
  }
  const client = parseClient(b.value["client"]);
  if (!client.ok) return client;
  return ok({ email: email.value, code, client: client.value });
}

export type WalletProof = { nonce: string; domain: string; signature: DataSignature; label?: string };

export function parseWalletSignIn(body: unknown): Result<WalletProof & { client: SessionClient }> {
  const b = object(body, ["nonce", "domain", "signature", "label", "client"]);
  if (!b.ok) return b;
  const proof = parseProof(b.value);
  if (!proof.ok) return proof;
  const label = parseLabel(b.value["label"]);
  if (!label.ok) return label;
  const client = parseClient(b.value["client"]);
  if (!client.ok) return client;
  return ok({ ...proof.value, ...(label.value ? { label: label.value } : {}), client: client.value });
}

export function parseWalletLink(body: unknown): Result<WalletProof> {
  const b = object(body, ["nonce", "domain", "signature", "label"]);
  if (!b.ok) return b;
  const proof = parseProof(b.value);
  if (!proof.ok) return proof;
  const label = parseLabel(b.value["label"]);
  if (!label.ok) return label;
  return ok({ ...proof.value, ...(label.value ? { label: label.value } : {}) });
}

/** What `/sessions/unlink` takes off: a wallet, an email, or Google. */
export function parseUnlink(body: unknown): Result<CredentialRef | { kind: "google" }> {
  if (!record(body)) return fail("INVALID_REQUEST", "body must be a JSON object");
  const kind = body["kind"];
  if (kind === "wallet") {
    const b = object(body, ["kind", "rewardAddress"]);
    if (!b.ok) return b;
    const address = b.value["rewardAddress"];
    if (typeof address !== "string" || !/^stake(_test)?1[0-9a-z]{20,120}$/.test(address)) {
      return fail("INVALID_REQUEST", "rewardAddress must be a stake address", { field: "rewardAddress" });
    }
    return ok({ kind: "wallet", rewardAddress: address });
  }
  if (kind === "email") {
    const b = object(body, ["kind", "email"]);
    if (!b.ok) return b;
    const email = parseEmail(b.value["email"]);
    return email.ok ? ok({ kind: "email", email: email.value }) : email;
  }
  if (kind === "google") {
    const b = object(body, ["kind"]);
    return b.ok ? ok({ kind: "google" }) : b;
  }
  return fail("INVALID_REQUEST", 'kind must be "wallet", "email" or "google"', { field: "kind" });
}

export function parseEmpty(body: unknown): Result<true> {
  const b = object(body, []);
  return b.ok ? ok(true) : b;
}

function text(v: unknown, field: string, max = 500): Result<string> {
  if (typeof v !== "string" || v.length === 0 || v.length > max) {
    return fail("INVALID_REQUEST", `${field} is required`, { field });
  }
  return ok(v);
}

export function parsePasswordSignIn(body: unknown): Result<{ email: string; password: string; client: SessionClient }> {
  const b = object(body, ["email", "password", "client"]);
  if (!b.ok) return b;
  const email = parseEmail(b.value["email"]);
  if (!email.ok) return email;
  const password = text(b.value["password"], "password");
  if (!password.ok) return password;
  const client = parseClient(b.value["client"]);
  if (!client.ok) return client;
  return ok({ email: email.value, password: password.value, client: client.value });
}

export function parsePasswordSet(body: unknown): Result<{ password: string; currentPassword?: string }> {
  const b = object(body, ["password", "currentPassword"]);
  if (!b.ok) return b;
  if (typeof b.value["password"] !== "string") return fail("INVALID_REQUEST", "password must be text", { field: "password" });
  const current = b.value["currentPassword"];
  if (current !== undefined && typeof current !== "string") {
    return fail("INVALID_REQUEST", "currentPassword must be text", { field: "currentPassword" });
  }
  return ok({ password: b.value["password"], ...(current !== undefined && current !== "" ? { currentPassword: current } : {}) });
}

/** A code from the authenticator app (6 digits) or a recovery code. */
function parseSecondFactor(v: unknown): Result<string> {
  const code = typeof v === "string" ? v.trim() : "";
  if (!/^\d{3}\s?\d{3}$/.test(code) && !/^[A-Za-z0-9]{5}[-\s]?[A-Za-z0-9]{5}$/.test(code)) {
    return fail("INVALID_REQUEST", "the code is the 6 digits from your authenticator app, or a recovery code", { field: "code" });
  }
  return ok(code.replace(/\s/g, ""));
}

export function parseTotpCode(body: unknown): Result<{ code: string }> {
  const b = object(body, ["code"]);
  if (!b.ok) return b;
  const code = parseSecondFactor(b.value["code"]);
  return code.ok ? ok({ code: code.value }) : code;
}

export function parseTotpFinish(body: unknown): Result<{ ticket: string; code: string }> {
  const b = object(body, ["ticket", "code"]);
  if (!b.ok) return b;
  const ticket = b.value["ticket"];
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{20,100}$/.test(ticket)) {
    return fail("INVALID_REQUEST", "ticket must be the one from the first step", { field: "ticket" });
  }
  const code = parseSecondFactor(b.value["code"]);
  return code.ok ? ok({ ticket, code: code.value }) : code;
}

export function parseEmailLinkVerify(body: unknown): Result<{ email: string; code: string; replace?: string }> {
  const b = object(body, ["email", "code", "replace"]);
  if (!b.ok) return b;
  const verified = parseEmailVerify({ email: b.value["email"], code: b.value["code"] });
  if (!verified.ok) return verified;
  if (b.value["replace"] === undefined) return ok({ email: verified.value.email, code: verified.value.code });
  const replace = parseEmail(b.value["replace"]);
  if (!replace.ok) return replace;
  return ok({ email: verified.value.email, code: verified.value.code, replace: replace.value });
}

export function parseSessionId(body: unknown): Result<{ id: string }> {
  const b = object(body, ["id"]);
  if (!b.ok) return b;
  const id = b.value["id"];
  if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) return fail("INVALID_REQUEST", "id must be a session id from the list", { field: "id" });
  return ok({ id });
}
