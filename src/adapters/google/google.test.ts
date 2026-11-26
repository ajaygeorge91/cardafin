// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The real Google adapter, offline: `fetch` is a stand-in that plays Google's
// token endpoint and key list, with an RSA key made here. Every ID-token
// check has a case that fails without it.

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";

import { GOOGLE_JWKS_URL, GOOGLE_TOKEN_URL, GoogleOAuthProvider } from "./google.ts";

const CLIENT_ID = "0000000000-example.apps.googleusercontent.com";
const NOW = Date.parse("2026-11-20T12:00:00Z");
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256", use: "sig" };

function idToken(claims: Record<string, unknown>, opts: { kid?: string; key?: typeof privateKey; alg?: string } = {}): string {
  const head = Buffer.from(JSON.stringify({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "key-1", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(
    JSON.stringify({
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      sub: "109876543210",
      email: "Ajay@Example.com",
      email_verified: true,
      iat: NOW / 1000 - 10,
      exp: NOW / 1000 + 3600,
      ...claims,
    }),
  ).toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), opts.key ?? privateKey).toString("base64url");
  return `${head}.${body}.${signature}`;
}

function provider(token: string, seen: { body?: URLSearchParams } = {}) {
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) === GOOGLE_TOKEN_URL) {
      seen.body = new URLSearchParams(String(init?.body));
      return new Response(JSON.stringify({ id_token: token, access_token: "unused" }), { status: 200 });
    }
    if (String(url) === GOOGLE_JWKS_URL) {
      return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "cache-control": "public, max-age=3600" } });
    }
    throw new Error(`no network in tests: ${String(url)}`);
  }) as typeof fetch;
  return new GoogleOAuthProvider({ clientId: CLIENT_ID, clientSecret: "not-a-real-secret", fetch: fakeFetch, now: () => NOW });
}

test("google: the authorize URL carries state, PKCE S256 and the redirect URI", () => {
  const url = new URL(provider("").authorizeUrl({ state: "st", redirectUri: "https://cardafin.example.com/v1/sessions/google/callback", codeChallenge: "ch" }));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("state"), "st");
  assert.equal(url.searchParams.get("code_challenge"), "ch");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
});

test("google: the code is traded with the PKCE verifier, and a good ID token gives the subject", async () => {
  const seen: { body?: URLSearchParams } = {};
  const r = await provider(idToken({}), seen).exchangeCode("the-code", "https://cardafin.example.com/v1/sessions/google/callback", "the-verifier");
  assert.ok(r.ok, r.ok ? "" : r.error.message);
  assert.deepEqual(r.value, { providerId: "google", subject: "109876543210", email: "ajay@example.com", emailVerified: true });
  assert.equal(seen.body?.get("code_verifier"), "the-verifier");
  assert.equal(seen.body?.get("grant_type"), "authorization_code");
});

test("google: every ID-token check refuses what it should", async () => {
  const cases: [string, string][] = [
    ["bad-signature", idToken({}, { key: other.privateKey })],
    ["unknown-key", idToken({}, { kid: "key-2" })],
    ["malformed-token", idToken({}, { alg: "none" })],
    ["wrong-issuer", idToken({ iss: "https://evil.example.com" })],
    ["wrong-audience", idToken({ aud: "someone-else.apps.googleusercontent.com" })],
    ["expired", idToken({ exp: NOW / 1000 - 3600 })],
    ["malformed-token", "not.a-token"],
  ];
  for (const [reason, token] of cases) {
    const r = await provider(token).verifyIdToken(token);
    assert.equal(r.ok ? "accepted" : (r.error.details as { reason: string }).reason, reason, reason);
  }
});

test("google: an email Google does not vouch for comes back unverified", async () => {
  const r = await provider("").verifyIdToken(idToken({ email_verified: false }));
  assert.ok(r.ok);
  assert.equal(r.value.emailVerified, false);
  const asString = await provider("").verifyIdToken(idToken({ email_verified: "true" }));
  assert.equal(asString.ok && asString.value.emailVerified, true);
});
