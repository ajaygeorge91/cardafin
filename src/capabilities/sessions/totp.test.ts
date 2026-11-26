// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { hashPassword, passwordProblem, verifyPassword } from "./password.ts";
import {
  base32Decode,
  base32Encode,
  hashRecoveryCode,
  hotp,
  looksLikeRecoveryCode,
  matchTotp,
  newRecoveryCode,
  newTotpSecret,
  otpauthUri,
  totpAt,
} from "./totp.ts";

// RFC 6238 Appendix B, the SHA-1 rows: seed "12345678901234567890", 8 digits.
const SEED = Buffer.from("12345678901234567890", "ascii");
const RFC6238_SHA1: [number, string][] = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];

test("TOTP: the RFC 6238 Appendix B SHA-1 test vectors", () => {
  const secret = base32Encode(SEED);
  for (const [seconds, expected] of RFC6238_SHA1) {
    assert.equal(hotp(SEED, Math.floor(seconds / 30), 8), expected, `T=${seconds}`);
    assert.equal(totpAt(secret, seconds * 1000, 8), expected, `T=${seconds}, via base32`);
    assert.equal(totpAt(secret, seconds * 1000), expected.slice(2), "6 digits are the last 6");
  }
});

test("TOTP: RFC 4226 Appendix D HOTP values", () => {
  const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
  expected.forEach((code, counter) => assert.equal(hotp(SEED, counter), code));
});

test("TOTP: base32 round-trips, and secrets are 160 bits", () => {
  assert.equal(base32Encode(SEED), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.deepEqual(base32Decode("gezd gnbv-gy3tqojq gezdgnbvgy3tqojq"), SEED, "any case, spaces and dashes");
  const secret = newTotpSecret();
  assert.match(secret, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(secret).length, 20);
});

test("TOTP: a code matches its own step and one either side, no further", () => {
  const secret = newTotpSecret();
  const now = Date.parse("2026-11-20T12:00:15Z");
  const step = Math.floor(now / 30_000);
  assert.equal(matchTotp(secret, totpAt(secret, now), now), step);
  assert.equal(matchTotp(secret, totpAt(secret, now - 30_000), now), step - 1);
  assert.equal(matchTotp(secret, totpAt(secret, now + 30_000), now), step + 1);
  const twoBack = totpAt(secret, now - 60_000);
  if (![-1, 0, 1].some((d) => totpAt(secret, now + d * 30_000) === twoBack)) {
    assert.equal(matchTotp(secret, twoBack, now), undefined, "two steps out is refused");
  }
  assert.equal(matchTotp(secret, "12345", now), undefined);
  assert.equal(matchTotp(secret, "abcdef", now), undefined);
});

test("TOTP: the otpauth link an authenticator app reads", () => {
  assert.equal(
    otpauthUri("JBSWY3DPEHPK3PXP", "ajay_george"),
    "otpauth://totp/cardafin:ajay_george?secret=JBSWY3DPEHPK3PXP&issuer=cardafin",
  );
  assert.match(otpauthUri("JBSWY3DPEHPK3PXP", "a b@example.com"), /cardafin:a%20b%40example\.com\?/);
});

test("recovery codes: readable, typed back loosely, hashed per account", () => {
  const code = newRecoveryCode();
  assert.match(code, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.ok(looksLikeRecoveryCode(code.toUpperCase().replace("-", " ")));
  assert.equal(hashRecoveryCode("acct_1", code), hashRecoveryCode("acct_1", code.toUpperCase().replace("-", "")));
  assert.notEqual(hashRecoveryCode("acct_1", code), hashRecoveryCode("acct_2", code), "the same code on two accounts hashes apart");
});

test("passwords: scrypt with a random salt and its parameters, checked in constant time", async () => {
  const hash = await hashPassword("correct horse");
  assert.match(hash, /^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
  assert.notEqual(await hashPassword("correct horse"), hash, "salted: the same password hashes differently");
  assert.equal(await verifyPassword("correct horse", hash), true);
  assert.equal(await verifyPassword("correct horsf", hash), false);
  assert.equal(await verifyPassword("correct horse", "md5$nope"), false);
  assert.equal(passwordProblem("seven77"), "a password needs at least 8 characters");
  assert.equal(passwordProblem("eight888"), null);
});
